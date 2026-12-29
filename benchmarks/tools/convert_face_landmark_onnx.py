#!/usr/bin/env python3
"""Convert @vladmandic/face-api FaceLandmark68Net (TFJS quantized weights) to ONNX.

Source architecture (node_modules/@vladmandic/face-api/src):
  - faceLandmarkNet/FaceLandmark68Net.ts / FaceLandmark68NetBase.ts
  - faceFeatureExtractor/FaceFeatureExtractor.ts
  - faceFeatureExtractor/denseBlock.ts
  - dom/NetInput.ts (toBatchTensor: 112x112 center pad + bilinear resize)
  - ops/normalize.ts (channel mean subtraction / 255)

Model input  : "input"     float32 [1, 3, 112, 112] NCHW, RGB, raw 0..255.
               Normalization ((RGB - [122.782, 117.001, 104.298]) / 255) is baked
               into the ONNX graph.
Model output : "landmarks" float32 [1, 136], interleaved (x0,y0,...,x67,y67)
               normalized to [0, 1] relative to the 112x112 padded square crop.

The script dequantizes the uint8 TFJS shard (w = q * scale + min), builds the
ONNX graph with standard ops (Conv, Add, Relu, AveragePool, MatMul), validates
with onnx.checker, and compares ONNX Runtime against an independent NumPy
implementation of the exact TFJS forward pass.

Requires: numpy, onnx, onnxruntime. Run from any directory:
  python3 benchmarks/tools/convert_face_landmark_onnx.py
"""
import json
import math
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper
import onnxruntime as ort

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
MODEL_DIR = ROOT / "public" / "models"
MANIFEST = MODEL_DIR / "face_landmark_68_model-weights_manifest.json"
OUT_PATH = ROOT / "android" / "app" / "src" / "main" / "assets" / "native" / "face_landmark68.onnx"
INPUT_NAME = "input"
OUTPUT_NAME = "landmarks"
INPUT_SIZE = 112
MEAN_RGB = [122.782, 117.001, 104.298]


# ---------------------------------------------------------------------------
# Weight loading / dequantization
# ---------------------------------------------------------------------------
def resolve_shard_path(group):
    """Resolve the weight shard path from the manifest (local .bin or -shard1)."""
    candidates = []
    for rel in group.get("paths", []):
        name = Path(rel).name
        candidates.append(MODEL_DIR / name)
        if name.endswith(".bin"):
            candidates.append(MODEL_DIR / (name[: -len(".bin")] + "-shard1"))
    candidates.append(MODEL_DIR / "face_landmark_68_model-shard1")
    for c in candidates:
        if c.is_file():
            return c
    raise FileNotFoundError(f"weight shard not found; tried: {[str(c) for c in candidates]}")


def load_weights():
    manifest = json.loads(MANIFEST.read_text())
    group = manifest[0]
    raw = np.frombuffer(resolve_shard_path(group).read_bytes(), dtype=np.uint8)
    weights = {}
    offset = 0
    for spec in group["weights"]:
        shape = tuple(spec["shape"])
        count = math.prod(shape)
        dtype = spec["dtype"]
        if dtype != "float32":
            raise ValueError(f"unsupported weight dtype {dtype} for {spec['name']}")
        quant = spec.get("quantization")
        if quant:
            if quant["dtype"] != "uint8":
                raise ValueError(f"unsupported quantization {quant['dtype']} for {spec['name']}")
            q = raw[offset : offset + count].astype(np.float32)
            values = q * np.float32(quant["scale"]) + np.float32(quant["min"])
        else:
            values = raw[offset : offset + count * 4].view(np.float32).astype(np.float32)
            count *= 4
        offset += count
        weights[spec["name"]] = values.reshape(shape)
    if offset != raw.size:
        raise ValueError(f"shard size mismatch: consumed {offset} of {raw.size} bytes")
    return weights


# ---------------------------------------------------------------------------
# ONNX graph builder
# ---------------------------------------------------------------------------
class OnnxBuilder:
    def __init__(self):
        self.nodes = []
        self.initializers = []
        self._counter = 0

    def _name(self, prefix):
        self._counter += 1
        return f"{prefix}_{self._counter}"

    def const(self, array, name=None):
        name = name or self._name("const")
        self.initializers.append(numpy_helper.from_array(np.asarray(array), name=name))
        return name

    def op(self, op_type, inputs, name=None, **attrs):
        out = name or self._name(op_type.lower())
        self.nodes.append(helper.make_node(op_type, list(inputs), [out], **attrs))
        return out


def conv_same_pads(in_h, in_w, kernel, stride):
    out_h = math.ceil(in_h / stride)
    out_w = math.ceil(in_w / stride)
    pad_h = max((out_h - 1) * stride + kernel - in_h, 0)
    pad_w = max((out_w - 1) * stride + kernel - in_w, 0)
    top = pad_h // 2
    left = pad_w // 2
    return [top, left, pad_h - top, pad_w - left], out_h, out_w


class Graph:
    """Small wrapper that tracks shapes and emits ONNX nodes."""

    def __init__(self, builder):
        self.b = builder
        self.shapes = {}

    def mark(self, name, shape):
        self.shapes[name] = tuple(shape)
        return name

    def const(self, arr, name=None):
        return self.b.const(arr, name)

    def conv(self, x, w_khkwci_co, bias, stride=1):
        n, c, h, w = self.shapes[x]
        kh, kw = w_khkwci_co.shape[0], w_khkwci_co.shape[1]
        pads, oh, ow = conv_same_pads(h, w, kh, stride)
        w_onnx = np.transpose(w_khkwci_co, (3, 2, 0, 1)).astype(np.float32)
        w_name = self.const(w_onnx)
        b_name = self.const(bias.astype(np.float32))
        out = self.node(
            "Conv",
            [x, w_name, b_name],
            strides=[stride, stride],
            pads=pads,
            group=1,
            kernel_shape=[kh, kw],
        )
        return self.mark(out, (n, w_khkwci_co.shape[3], oh, ow))

    def node(self, op_type, inputs, name=None, **attrs):
        out = self.b.op(op_type, inputs, name=name, **attrs)
        return out

    def separable_conv(self, x, weights, prefix, stride):
        dw = weights[f"{prefix}/depthwise_filter"]  # [kh, kw, cin, 1]
        pw = weights[f"{prefix}/pointwise_filter"]  # [1, 1, cin, cout]
        bias = weights[f"{prefix}/bias"]
        cin = dw.shape[2]
        # Depthwise conv: ONNX group=C with weight [C, 1, kh, kw].
        n, _, h, w = self.shapes[x]
        pads, oh, ow = conv_same_pads(h, w, dw.shape[0], stride)
        dw_w = np.transpose(dw[:, :, :, 0], (2, 0, 1))[:, None, :, :].astype(np.float32)
        dw_name = self.const(dw_w)
        zero_bias = self.const(np.zeros(cin, dtype=np.float32))
        out = self.node(
            "Conv",
            [x, dw_name, zero_bias],
            strides=[stride, stride],
            pads=pads,
            group=cin,
            kernel_shape=[dw.shape[0], dw.shape[1]],
        )
        out = self.mark(out, (n, cin, oh, ow))
        # Pointwise 1x1 conv (stride 1, no padding) + bias.
        pw_w = np.transpose(pw, (3, 2, 0, 1)).astype(np.float32)  # [cout, cin, 1, 1]
        cout = pw.shape[3]
        pw_name = self.const(pw_w)
        bias_name = self.const(bias.astype(np.float32))
        out = self.node(
            "Conv",
            [out, pw_name, bias_name],
            strides=[1, 1],
            pads=[0, 0, 0, 0],
            group=1,
            kernel_shape=[1, 1],
        )
        return self.mark(out, (n, cout, oh, ow))

    def relu(self, x):
        return self.mark(self.node("Relu", [x]), self.shapes[x])

    def add(self, a, b):
        return self.mark(self.node("Add", [a, b]), self.shapes[a])


def build_onnx(weights):
    b = OnnxBuilder()
    g = Graph(b)

    x = g.mark(INPUT_NAME, (1, 3, INPUT_SIZE, INPUT_SIZE))
    # Bake TFJS preprocessing: normalize(x, MEAN_RGB).div(255).
    mean = g.const(np.array(MEAN_RGB, dtype=np.float32).reshape(1, 3, 1, 1), "mean_rgb")
    sub = g.mark(g.node("Sub", [x, mean]), (1, 3, INPUT_SIZE, INPUT_SIZE))
    scale = g.const(np.array(255.0, dtype=np.float32), "div_255")
    norm = g.mark(g.node("Div", [sub, scale]), (1, 3, INPUT_SIZE, INPUT_SIZE))

    def dense_block(inp, name, is_first=False):
        if is_first:
            out1 = g.relu(
                g.conv(inp, weights[f"{name}/conv0/filters"], weights[f"{name}/conv0/bias"], stride=2)
            )
        else:
            out1 = g.relu(g.separable_conv(inp, weights, f"{name}/conv0", stride=2))
        out2 = g.separable_conv(out1, weights, f"{name}/conv1", stride=1)
        in3 = g.relu(g.add(out1, out2))
        out3 = g.separable_conv(in3, weights, f"{name}/conv2", stride=1)
        in4 = g.relu(g.add(out1, g.add(out2, out3)))
        out4 = g.separable_conv(in4, weights, f"{name}/conv3", stride=1)
        return g.relu(g.add(out1, g.add(out2, g.add(out3, out4))))

    feat = dense_block(norm, "dense0", is_first=True)
    feat = dense_block(feat, "dense1")
    feat = dense_block(feat, "dense2")
    feat = dense_block(feat, "dense3")  # [1, 256, 7, 7]
    pooled = g.mark(
        g.node("AveragePool", [feat], kernel_shape=[7, 7], strides=[1, 1], pads=[0, 0, 0, 0]),
        (1, 256, 1, 1),
    )
    flat_shape = g.const(np.array([1, 256], dtype=np.int64), "flat_shape")
    flat = g.mark(g.node("Reshape", [pooled, flat_shape]), (1, 256))
    fc_w = g.const(weights["fc/weights"].astype(np.float32), "fc_weights")
    fc_b = g.const(weights["fc/bias"].astype(np.float32), "fc_bias")
    mm = g.mark(g.node("MatMul", [flat, fc_w]), (1, 136))
    out = g.mark(g.node("Add", [mm, fc_b], name=OUTPUT_NAME), (1, 136))

    graph = helper.make_graph(
        b.nodes,
        "face_landmark_68",
        [helper.make_tensor_value_info(INPUT_NAME, TensorProto.FLOAT, [1, 3, INPUT_SIZE, INPUT_SIZE])],
        [helper.make_tensor_value_info(OUTPUT_NAME, TensorProto.FLOAT, [1, 136])],
        initializer=b.initializers,
    )
    model = helper.make_model(
        graph,
        opset_imports=[helper.make_opsetid("", 13)],
        producer_name="convert_face_landmark_onnx.py",
    )
    model.ir_version = 8
    model.doc_string = (
        "FaceLandmark68Net from @vladmandic/face-api (face_landmark_68_model). "
        "Input: NCHW float32 RGB 0..255, 112x112 (normalization baked in). "
        "Output: 136 interleaved landmark coords normalized to [0,1] in padded square."
    )
    onnx.checker.check_model(model)
    return model


# ---------------------------------------------------------------------------
# Independent NumPy reference implementing TFJS forward pass (NHWC)
# ---------------------------------------------------------------------------
def pad_same_nhwc(x, kernel, stride):
    n, h, w, c = x.shape
    out_h = math.ceil(h / stride)
    out_w = math.ceil(w / stride)
    pad_h = max((out_h - 1) * stride + kernel - h, 0)
    pad_w = max((out_w - 1) * stride + kernel - w, 0)
    top = pad_h // 2
    left = pad_w // 2
    bottom = pad_h - top
    right = pad_w - left
    xp = np.pad(x, ((0, 0), (top, bottom), (left, right), (0, 0)), mode="constant")
    return xp, out_h, out_w


def conv2d_nhwc(x, filters, bias, stride=1):
    kh, kw, cin, cout = filters.shape
    xp, out_h, out_w = pad_same_nhwc(x, kh, stride)
    win = np.lib.stride_tricks.sliding_window_view(xp, (kh, kw), axis=(1, 2))
    # win shape: N, H', W', C, kh, kw
    win = win[:, ::stride, ::stride][:, :out_h, :out_w]
    out = np.einsum("nhwckl,klco->nhwo", win, filters, optimize=True) + bias.reshape(1, 1, 1, cout)
    return out.astype(np.float32)


def separable_conv_nhwc(x, weights, prefix, stride):
    dw = weights[f"{prefix}/depthwise_filter"]
    pw = weights[f"{prefix}/pointwise_filter"]
    bias = weights[f"{prefix}/bias"]
    kh, kw, cin, _ = dw.shape
    xp, out_h, out_w = pad_same_nhwc(x, kh, stride)
    win = np.lib.stride_tricks.sliding_window_view(xp, (kh, kw), axis=(1, 2))
    win = win[:, ::stride, ::stride][:, :out_h, :out_w]
    out = np.einsum("nhwckl,klc->nhwc", win, dw[:, :, :, 0], optimize=True)
    out = np.einsum("nhwc,co->nhwo", out, pw.reshape(-1, pw.shape[3]), optimize=True)
    return (out + bias.reshape(1, 1, 1, -1)).astype(np.float32)


def relu(x):
    return np.maximum(x, 0.0, dtype=np.float32)


def numpy_reference(rgb_255_nhwc, weights):
    # TFJS: cast(float32) -> normalize(meanRgb) -> div(255)
    x = rgb_255_nhwc.astype(np.float32)
    x = (x - np.array(MEAN_RGB, dtype=np.float32).reshape(1, 1, 1, 3)) / np.float32(255.0)

    def block(inp, name, first=False):
        if first:
            out1 = relu(conv2d_nhwc(inp, weights[f"{name}/conv0/filters"], weights[f"{name}/conv0/bias"], 2))
        else:
            out1 = relu(separable_conv_nhwc(inp, weights, f"{name}/conv0", 2))
        out2 = separable_conv_nhwc(out1, weights, f"{name}/conv1", 1)
        in3 = relu(out1 + out2)
        out3 = separable_conv_nhwc(in3, weights, f"{name}/conv2", 1)
        in4 = relu(out1 + out2 + out3)
        out4 = separable_conv_nhwc(in4, weights, f"{name}/conv3", 1)
        return relu(out1 + out2 + out3 + out4)

    x = block(x, "dense0", True)
    x = block(x, "dense1")
    x = block(x, "dense2")
    x = block(x, "dense3")
    x = x.mean(axis=(1, 2), keepdims=True)  # avgPool 7x7 valid stride 2 -> 1x1
    x = x.reshape(1, -1)
    return (x @ weights["fc/weights"] + weights["fc/bias"].reshape(1, -1)).astype(np.float32)


def cosine(a, b):
    a = np.asarray(a, dtype=np.float64).ravel()
    b = np.asarray(b, dtype=np.float64).ravel()
    return float(np.dot(a, b) / (np.linalg.norm(a) * np.linalg.norm(b)))


def main():
    weights = load_weights()
    model = build_onnx(weights)
    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    onnx.save(model, str(OUT_PATH))

    sess = ort.InferenceSession(str(OUT_PATH), providers=["CPUExecutionProvider"])
    in_meta = sess.get_inputs()[0]
    out_meta = sess.get_outputs()[0]
    print(f"saved {OUT_PATH} ({OUT_PATH.stat().st_size} bytes)")
    print(f"input : name={in_meta.name} shape={in_meta.shape} type={in_meta.type}")
    print(f"output: name={out_meta.name} shape={out_meta.shape} type={out_meta.type}")

    # Validate on deterministic inputs against NumPy TFJS reference.
    rng = np.random.default_rng(20261229)
    cases = [
        ("random_uniform", rng.integers(0, 256, size=(1, INPUT_SIZE, INPUT_SIZE, 3)).astype(np.float32)),
        ("solid_gray", np.full((1, INPUT_SIZE, INPUT_SIZE, 3), 128.0, dtype=np.float32)),
        (
            "gradient",
            np.concatenate(
                [
                    np.stack(
                        np.meshgrid(np.linspace(0, 255, INPUT_SIZE), np.linspace(0, 255, INPUT_SIZE)),
                        axis=-1,
                    ),
                    np.full((INPUT_SIZE, INPUT_SIZE, 1), 200.0, dtype=np.float32),
                ],
                axis=-1,
            )[None].astype(np.float32),
        ),
    ]
    for label, nhwc in cases:
        ref = numpy_reference(nhwc, weights)
        nchw = np.transpose(nhwc, (0, 3, 1, 2))
        got = sess.run(None, {INPUT_NAME: np.ascontiguousarray(nchw)})[0]
        max_abs = float(np.max(np.abs(ref - got)))
        mean_abs = float(np.mean(np.abs(ref - got)))
        cos = cosine(ref, got)
        rel = max_abs / max(1e-8, float(np.max(np.abs(ref))))
        print(
            f"[{label}] shape={got.shape} max_abs_diff={max_abs:.3e} mean_abs_diff={mean_abs:.3e} "
            f"rel_max={rel:.3e} cosine={cos:.9f}"
        )
        assert got.shape == (1, 136)
        assert cos > 0.99999 and max_abs < 1e-4, f"validation failed for {label}"


if __name__ == "__main__":
    main()
