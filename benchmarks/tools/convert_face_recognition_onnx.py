#!/usr/bin/env python3
"""Convert face-api FaceRecognitionNet (TFJS uint8-quantized weights) to ONNX (fp32).

Reads:
  public/models/face_recognition_model-weights_manifest.json
  + shard files listed in the manifest (this repo uses face_recognition_model.bin;
    manifests with face_recognition_model-shard1/shard2 are handled as a
    concatenated byte stream as well).

Writes:
  android/app/src/main/assets/native/face_recognition_128.onnx

Model contract (fixed, NCHW):
  input  : "input"     float32 [1, 3, 150, 150]
           Already preprocessed exactly like face-api:
             pixel_uint8/float (0..255, RGB) -> (pixel - mean_rgb) / 255.0
           where mean_rgb = [122.782, 117.001, 104.298] on R,G,B channels.
           Layout is NCHW (channel-first) after the TFJS NHWC -> NCHW change.
  output : "embedding" float32 [1, 128]
           Raw FaceRecognitionNet descriptor, identical to
           faceapi.FaceRecognitionNet.computeFaceDescriptor()
           (fc output, NOT L2-normalized).

Weight dequantization follows the TFJS manifest:
  value = uint8 * scale + min   (float32)
Unquantized tensors (dtype float32, e.g. conv64 filters) are read as raw
little-endian float32 from the shard stream.

Validation (built in):
  - ONNX checker
  - ONNX Runtime CPU vs a NumPy reference implementing the TFJS graph
    (conv2d NHWC semantics translated to NCHW, maxPool, avgPool, residual,
    channel/spatial zero padding in residualDown, global mean, fc)
  - deterministic pseudo-random normalized inputs, cosine similarity and max
    abs diff. Target cosine > 0.9999.

Usage:
  python benchmarks/tools/convert_face_recognition_onnx.py
Requires: numpy, onnx, onnxruntime.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper
import onnxruntime as ort

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
MANIFEST = ROOT / "public" / "models" / "face_recognition_model-weights_manifest.json"
OUT_ONNX = ROOT / "android" / "app" / "src" / "main" / "assets" / "native" / "face_recognition_128.onnx"

MEAN_RGB = np.array([122.782, 117.001, 104.298], dtype=np.float32)
INPUT_SIZE = 150
OPSET = 13
IR_VERSION = 8


# ---------------------------------------------------------------------------
# Manifest / shard loading
# ---------------------------------------------------------------------------
def load_weights(manifest_path: Path) -> dict[str, np.ndarray]:
    manifest = json.loads(manifest_path.read_text())
    if isinstance(manifest, dict):
        manifest = [manifest]

    weights: dict[str, np.ndarray] = {}
    for group in manifest:
        paths = group.get("paths") or []
        shard_paths = []
        for rel in paths:
            p = manifest_path.parent / rel
            if not p.exists():
                # Fallback for older manifests that reference combined .bin while
                # shards are present (or vice versa).
                stem = Path(rel).stem
                candidates = [
                    manifest_path.parent / f"{stem}-shard1",
                    manifest_path.parent / f"{stem}-shard2",
                ]
                if all(c.exists() for c in candidates):
                    shard_paths.extend(candidates)
                    continue
                raise FileNotFoundError(f"Missing weight shard: {p}")
            shard_paths.append(p)

        raw = b"".join(p.read_bytes() for p in shard_paths)
        offset = 0
        for entry in group["weights"]:
            name = entry["name"]
            shape = tuple(int(x) for x in entry["shape"])
            count = math.prod(shape)
            dtype = entry.get("dtype", "float32")
            quant = entry.get("quantization")
            if quant and quant.get("dtype") == "uint8":
                nbytes = count
                chunk = np.frombuffer(raw, dtype=np.uint8, count=nbytes, offset=offset)
                offset += nbytes
                scale = np.float32(quant["scale"])
                mn = np.float32(quant["min"])
                arr = (chunk.astype(np.float32) * scale + mn).astype(np.float32)
            else:
                assert dtype == "float32", f"Unsupported dtype {dtype} for {name}"
                nbytes = count * 4
                arr = np.frombuffer(raw, dtype="<f4", count=count, offset=offset).astype(np.float32)
                offset += nbytes
            weights[name] = arr.reshape(shape)

        if offset != len(raw):
            raise ValueError(
                f"Shard byte mismatch after parsing {len(group['weights'])} weights: "
                f"consumed {offset}, total {len(raw)}"
            )
    return weights


# ---------------------------------------------------------------------------
# ONNX builder (NCHW)
# ---------------------------------------------------------------------------
class OnnxGraphBuilder:
    def __init__(self) -> None:
        self.nodes: list[onnx.NodeProto] = []
        self.initializers: list[onnx.TensorProto] = []
        self._idx = 0

    def _name(self, prefix: str) -> str:
        self._idx += 1
        return f"{prefix}_{self._idx}"

    def init(self, name: str, array: np.ndarray) -> str:
        self.initializers.append(numpy_helper.from_array(np.ascontiguousarray(array), name=name))
        return name

    def node(self, op_type: str, inputs: list[str], prefix: str, **attrs) -> str:
        out = self._name(prefix)
        self.nodes.append(helper.make_node(op_type, inputs, [out], name=self._name(prefix + "_node"), **attrs))
        return out

    def conv_bias_scale_relu(
        self,
        x: str,
        weights: dict[str, np.ndarray],
        prefix: str,
        strides: tuple[int, int],
        valid: bool,
        with_relu: bool,
    ) -> str:
        # TFJS named scope e.g. "conv32_1/conv1"
        filters = weights[f"{prefix}/conv/filters"]  # [kh, kw, inC, outC]
        bias = weights[f"{prefix}/conv/bias"]  # [outC]
        scale_w = weights[f"{prefix}/scale/weights"]  # [outC]
        scale_b = weights[f"{prefix}/scale/biases"]  # [outC]

        kh, kw, in_c, out_c = filters.shape
        assert in_c == filters.shape[2] and out_c == filters.shape[3]
        # ONNX OIHW from TFJS HWIO
        w_oihw = np.transpose(filters, (3, 2, 0, 1))
        tag = prefix.replace("/", "_")
        w_name = self.init(f"{tag}__filters_oihw", w_oihw)
        b_name = self.init(f"{tag}__bias_nchw", bias.reshape(1, out_c, 1, 1))
        sw_name = self.init(f"{tag}__scale_w_nchw", scale_w.reshape(1, out_c, 1, 1))
        sb_name = self.init(f"{tag}__scale_b_nchw", scale_b.reshape(1, out_c, 1, 1))

        if valid:
            pads = [0, 0, 0, 0]
        else:
            # All 'same' convs in FaceRecognitionNet use 3x3 stride 1.
            assert strides == (1, 1), f"Unsupported 'same' stride {strides} for {prefix}"
            assert kh == kw and kh % 2 == 1
            p = kh // 2
            pads = [p, p, p, p]

        y = self.node(
            "Conv",
            [x, w_name],
            prefix.replace("/", "_") + "_conv",
            kernel_shape=[kh, kw],
            strides=list(strides),
            pads=pads,
            dilations=[1, 1],
            group=1,
        )
        y = self.node("Add", [y, b_name], "conv_bias")
        y = self.node("Mul", [y, sw_name], "scale_mul")
        y = self.node("Add", [y, sb_name], "scale_add")
        if with_relu:
            y = self.node("Relu", [y], "relu")
        return y

    def conv(self, x: str, weights: dict[str, np.ndarray], prefix: str) -> str:
        return self.conv_bias_scale_relu(x, weights, prefix, (1, 1), valid=False, with_relu=True)

    def conv_no_relu(self, x: str, weights: dict[str, np.ndarray], prefix: str) -> str:
        return self.conv_bias_scale_relu(x, weights, prefix, (1, 1), valid=False, with_relu=False)

    def conv_down(self, x: str, weights: dict[str, np.ndarray], prefix: str) -> str:
        return self.conv_bias_scale_relu(x, weights, prefix, (2, 2), valid=True, with_relu=True)

    def residual(self, x: str, weights: dict[str, np.ndarray], prefix: str) -> str:
        y = self.conv(x, weights, f"{prefix}/conv1")
        y = self.conv_no_relu(y, weights, f"{prefix}/conv2")
        y = self.node("Add", [y, x], "residual_add")
        return self.node("Relu", [y], "residual_relu")

    def residual_down(
        self,
        x: str,
        weights: dict[str, np.ndarray],
        prefix: str,
        in_shape: tuple[int, int, int],  # (C, H, W)
    ) -> tuple[str, tuple[int, int, int]]:
        in_c, in_h, in_w = in_shape
        y = self.conv_down(x, weights, f"{prefix}/conv1")
        y = self.conv_no_relu(y, weights, f"{prefix}/conv2")

        out_c = weights[f"{prefix}/conv2/conv/filters"].shape[3]
        out_h = (in_h - 3) // 2 + 1
        out_w = (in_w - 3) // 2 + 1
        pool_h = (in_h - 2) // 2 + 1
        pool_w = (in_w - 2) // 2 + 1

        pooled = self.node(
            "AveragePool",
            [x],
            "avgpool",
            kernel_shape=[2, 2],
            strides=[2, 2],
            pads=[0, 0, 0, 0],
            count_include_pad=0,
        )
        pooled_c = in_c

        # TFJS residualDown:
        #   if pooled.shape[1] != out.shape[1] or pooled.shape[2] != out.shape[2]:
        #     out = concat([out, zeros(out.shape with H=1)], axis=1)  # pad H bottom by 1
        #     out = concat([out, zeros(out.shape with W=1)], axis=2)  # pad W right by 1
        #   if pooled.shape[3] != out.shape[3]:
        #     pooled = concat([pooled, zeros(pooled.shape)], axis=3)
        if pool_h != out_h or pool_w != out_w:
            assert pool_h == out_h + 1 and pool_w == out_w + 1, (
                f"{prefix}: unexpected residualDown spatial mismatch "
                f"out=({out_h},{out_w}) pool=({pool_h},{pool_w})"
            )
            pads = self.init(f"{prefix.replace('/', '_')}__pad_pads", np.array([0, 0, 0, 0, 0, 0, 1, 1], dtype=np.int64))
            y = self.node("Pad", [y, pads], "respad", mode="constant")
            out_h, out_w = out_h + 1, out_w + 1

        if pooled_c != out_c:
            # TFJS appends zeros with the same channel count as pooled (out_c == 2*in_c here).
            assert out_c == pooled_c * 2, (
                f"{prefix}: unexpected channel mismatch pooled={pooled_c}, out={out_c}"
            )
            zero_shape = self.init(
                f"{prefix.replace('/', '_')}__pool_zeros_shape",
                np.array([1, out_c - pooled_c, pool_h, pool_w], dtype=np.int64),
            )
            zeros = self.node("ConstantOfShape", [zero_shape], "pool_zeros", value=helper.make_tensor("v", TensorProto.FLOAT, [1], [0.0]))
            pooled = self.node("Concat", [pooled, zeros], "pool_concat", axis=1)

        y = self.node("Add", [pooled, y], "resdown_add")
        y = self.node("Relu", [y], "resdown_relu")
        return y, (out_c, out_h, out_w)


def _build_graph(weights: dict[str, np.ndarray]) -> onnx.ModelProto:
    b = OnnxGraphBuilder()
    x = "input"
    c, h, w = 3, INPUT_SIZE, INPUT_SIZE

    y = b.conv_down(x, weights, "conv32_down")
    c, h, w = 32, (h - 7) // 2 + 1, (w - 7) // 2 + 1
    y = b.node("MaxPool", [y], "maxpool", kernel_shape=[3, 3], strides=[2, 2], pads=[0, 0, 0, 0], ceil_mode=0)
    h, w = (h - 3) // 2 + 1, (w - 3) // 2 + 1

    for name in ("conv32_1", "conv32_2", "conv32_3"):
        y = b.residual(y, weights, name)
    y, (c, h, w) = b.residual_down(y, weights, "conv64_down", (c, h, w))
    for name in ("conv64_1", "conv64_2", "conv64_3"):
        y = b.residual(y, weights, name)
    y, (c, h, w) = b.residual_down(y, weights, "conv128_down", (c, h, w))
    for name in ("conv128_1", "conv128_2"):
        y = b.residual(y, weights, name)
    y, (c, h, w) = b.residual_down(y, weights, "conv256_down", (c, h, w))
    for name in ("conv256_1", "conv256_2"):
        y = b.residual(y, weights, name)
    y, (c, h, w) = b.residual_down(y, weights, "conv256_down_out", (c, h, w))
    assert (c, h, w) == (256, 2, 2), f"Unexpected final feature map shape {(c, h, w)}"

    avg = b.node("GlobalAveragePool", [y], "global_avg")
    flat = b.node("Flatten", [avg], "flatten", axis=1)
    fc = weights["fc"]
    assert fc.shape == (256, 128)
    fc_name = b.init("fc", fc)
    embedding = "embedding"
    b.nodes.append(helper.make_node("MatMul", [flat, fc_name], [embedding], name="fc_matmul"))

    graph = helper.make_graph(
        b.nodes,
        "face_recognition_128",
        inputs=[helper.make_tensor_value_info("input", TensorProto.FLOAT, [1, 3, INPUT_SIZE, INPUT_SIZE])],
        outputs=[helper.make_tensor_value_info("embedding", TensorProto.FLOAT, [1, 128])],
        initializer=b.initializers,
    )
    model = helper.make_model(
        graph,
        producer_name="face_recognition_128_onnx_converter",
        opset_imports=[helper.make_opsetid("", OPSET)],
    )
    model.ir_version = IR_VERSION
    onnx.checker.check_model(model)
    return model


# ---------------------------------------------------------------------------
# NumPy reference (TFJS semantics, NCHW internal)
# ---------------------------------------------------------------------------
def _conv2d(x: np.ndarray, filters_hwio: np.ndarray, bias: np.ndarray, stride: int, same: bool) -> np.ndarray:
    """x: [1,C,H,W], filters HWIO (TFJS layout). Returns [1,O,Hout,Wout]."""
    kh, kw, in_c, out_c = filters_hwio.shape
    _, c, h, w = x.shape
    assert c == in_c
    if same:
        assert stride == 1 and kh == kw and kh % 2 == 1
        p = kh // 2
        xpad = np.pad(x, ((0, 0), (0, 0), (p, p), (p, p)), mode="constant")
    else:
        xpad = x
    windows = np.lib.stride_tricks.sliding_window_view(xpad, (kh, kw), axis=(2, 3))
    windows = windows[:, :, ::stride, ::stride, :, :]
    out_h, out_w = windows.shape[2], windows.shape[3]
    # [1,C,outH,outW,kh,kw] -> [C,kh,kw,outH,outW] -> [C*kh*kw, outH*outW]
    col = np.transpose(windows, (0, 1, 4, 5, 2, 3)).reshape(in_c * kh * kw, out_h * out_w)
    wmat = np.transpose(filters_hwio, (2, 0, 1, 3)).reshape(in_c * kh * kw, out_c)
    out = wmat.T @ col  # [out_c, outH*outW]
    out = out.reshape(1, out_c, out_h, out_w) + bias.astype(np.float32).reshape(1, -1, 1, 1)
    return out.astype(np.float32)


def _scale(x: np.ndarray, weights: np.ndarray, biases: np.ndarray) -> np.ndarray:
    return x * weights.astype(np.float32).reshape(1, -1, 1, 1) + biases.astype(np.float32).reshape(1, -1, 1, 1)


def _conv_layer_np(x, w, prefix, stride, valid, with_relu):
    filters = w[f"{prefix}/conv/filters"]
    bias = w[f"{prefix}/conv/bias"]
    out = _conv2d(x, filters, bias, stride=stride, same=not valid)
    out = _scale(out, w[f"{prefix}/scale/weights"], w[f"{prefix}/scale/biases"])
    if with_relu:
        out = np.maximum(out, 0)
    return out.astype(np.float32)


def _residual_np(x, w, prefix):
    y = _conv_layer_np(x, w, f"{prefix}/conv1", 1, False, True)
    y = _conv_layer_np(y, w, f"{prefix}/conv2", 1, False, False)
    return np.maximum(y + x, 0).astype(np.float32)


def _residual_down_np(x, w, prefix, trace=None):
    y = _conv_layer_np(x, w, f"{prefix}/conv1", 2, True, True)
    y = _conv_layer_np(y, w, f"{prefix}/conv2", 1, False, False)
    _, ch, hh, ww = x.shape
    pooled = np.lib.stride_tricks.sliding_window_view(x, (2, 2), axis=(2, 3))[:, :, ::2, ::2, :, :]
    pooled = pooled.mean(axis=(4, 5)).astype(np.float32)
    if pooled.shape[2] != y.shape[2] or pooled.shape[3] != y.shape[3]:
        # Pad out (y) bottom/right by 1 with zeros.
        y = np.pad(y, ((0, 0), (0, 0), (0, 1), (0, 1)), mode="constant")
    if pooled.shape[1] != y.shape[1]:
        zeros = np.zeros_like(pooled)
        pooled = np.concatenate([pooled, zeros], axis=1)
    out = np.maximum(pooled + y, 0).astype(np.float32)
    if trace is not None:
        trace.append((prefix, x.shape, y.shape, pooled.shape, out.shape))
    return out


def numpy_reference(normalized_nchw: np.ndarray, w: dict[str, np.ndarray]) -> np.ndarray:
    x = normalized_nchw.astype(np.float32)
    y = _conv_layer_np(x, w, "conv32_down", 2, True, True)
    # maxPool 3x3 stride 2 valid
    win = np.lib.stride_tricks.sliding_window_view(y, (3, 3), axis=(2, 3))[:, :, ::2, ::2, :, :]
    y = win.max(axis=(4, 5)).astype(np.float32)
    for name in ("conv32_1", "conv32_2", "conv32_3"):
        y = _residual_np(y, w, name)
    y = _residual_down_np(y, w, "conv64_down")
    for name in ("conv64_1", "conv64_2", "conv64_3"):
        y = _residual_np(y, w, name)
    y = _residual_down_np(y, w, "conv128_down")
    for name in ("conv128_1", "conv128_2"):
        y = _residual_np(y, w, name)
    y = _residual_down_np(y, w, "conv256_down")
    for name in ("conv256_1", "conv256_2"):
        y = _residual_np(y, w, name)
    y = _residual_down_np(y, w, "conv256_down_out")
    assert y.shape == (1, 256, 2, 2), y.shape
    global_avg = y.mean(axis=(2, 3), keepdims=False)  # [1,256]
    out = global_avg @ w["fc"]  # [1,128]
    return out.astype(np.float32)


def normalize_pixel_nchw(rgb_hwc_uint8_or_float: np.ndarray) -> np.ndarray:
    """RGB HWC [150,150,3] values 0..255 -> normalized NCHW [1,3,150,150]."""
    assert rgb_hwc_uint8_or_float.shape[-1] == 3
    x = rgb_hwc_uint8_or_float.astype(np.float32) - MEAN_RGB.reshape(1, 1, 3)
    x = x / np.float32(255.0)
    return np.transpose(x, (2, 0, 1))[None, ...].astype(np.float32)


def cosine(a: np.ndarray, b: np.ndarray) -> float:
    a = a.astype(np.float64).ravel()
    b = b.astype(np.float64).ravel()
    return float(np.dot(a, b) / (np.linalg.norm(a) * np.linalg.norm(b)))


def validate(onnx_path: Path, weights: dict[str, np.ndarray]) -> None:
    sess = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])
    in_meta = sess.get_inputs()[0]
    out_meta = sess.get_outputs()[0]
    print(f"ONNX input : name={in_meta.name!r} shape={in_meta.shape} type={in_meta.type}")
    print(f"ONNX output: name={out_meta.name!r} shape={out_meta.shape} type={out_meta.type}")

    rng = np.random.default_rng(12345)
    for case in range(3):
        if case == 0:
            rgb = rng.integers(0, 256, size=(INPUT_SIZE, INPUT_SIZE, 3), dtype=np.uint8).astype(np.float32)
        elif case == 1:
            rgb = np.full((INPUT_SIZE, INPUT_SIZE, 3), 127.0, dtype=np.float32)
        else:
            # Smooth gradient, closer to real image statistics.
            yy, xx = np.mgrid[0:INPUT_SIZE, 0:INPUT_SIZE].astype(np.float32)
            rgb = np.stack([xx * 1.7, yy * 1.7, (xx + yy) * 0.85], axis=-1)
            rgb = np.clip(rgb, 0, 255)
        x = normalize_pixel_nchw(rgb)
        ref = numpy_reference(x, weights)
        got = sess.run(["embedding"], {"input": x})[0]
        max_abs = float(np.max(np.abs(ref - got)))
        rel_l2 = float(np.linalg.norm(ref - got) / (np.linalg.norm(ref) + 1e-12))
        cos = cosine(ref, got)
        print(
            f"case {case}: max_abs_diff={max_abs:.8g} rel_l2={rel_l2:.8g} "
            f"cosine={cos:.10f} ref_norm={float(np.linalg.norm(ref)):.5f}"
        )
        assert cos > 0.9999, f"cosine too low: {cos}"
        assert max_abs < 1e-3, f"max_abs_diff too high: {max_abs}"


def main() -> None:
    if not MANIFEST.exists():
        raise SystemExit(f"Manifest not found: {MANIFEST}")
    weights = load_weights(MANIFEST)
    print(f"Loaded {len(weights)} weight tensors from {MANIFEST.name}")
    model = _build_graph(weights)
    OUT_ONNX.parent.mkdir(parents=True, exist_ok=True)
    onnx.save(model, str(OUT_ONNX))
    print(f"Wrote {OUT_ONNX} ({OUT_ONNX.stat().st_size} bytes)")
    validate(OUT_ONNX, weights)


if __name__ == "__main__":
    main()
