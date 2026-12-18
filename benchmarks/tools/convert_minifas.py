#!/usr/bin/env python3
"""Reproducible MiniFASNet .pth -> ONNX conversion (upstream code Apache-2.0).
Requires: torch, numpy, onnx, onnxruntime. Run from any directory:
  python benchmarks/tools/convert_minifas.py
Reads benchmarks/models/*.pth (fetch via fetch_models.mjs) and writes ONNX + checks equivalence.
"""
import os, sys
from pathlib import Path
import numpy as np
import torch, onnx, onnxruntime as ort

HERE = Path(__file__).resolve().parent
MODELS = HERE.parent / "models"
sys.path.insert(0, str(HERE))
from minifas_net import MiniFASNetV2, MiniFASNetV1SE

SPECS = [
    ("2.7_80x80_MiniFASNetV2.pth", MiniFASNetV2, 80, 80),
    ("4_0_0_80x80_MiniFASNetV1SE.pth", MiniFASNetV1SE, 80, 80),
]
torch.set_grad_enabled(False)
for pth_name, fn, h, w in SPECS:
    pth = MODELS / pth_name
    if not pth.exists():
        raise SystemExit(f"missing {pth}; run node benchmarks/tools/fetch_models.mjs first")
    kernel = ((h + 15) // 16, (w + 15) // 16)
    model = fn(conv6_kernel=kernel)
    state = torch.load(str(pth), map_location="cpu", weights_only=False)
    first = next(iter(state))
    if first.find("module.") >= 0:
        state = {k[7:]: v for k, v in state.items()}
    model.load_state_dict(state)
    model.eval()
    x = torch.randn(1, 3, h, w)
    with torch.no_grad():
        ref = model(x).numpy()
    out = MODELS / pth_name.replace(".pth", ".onnx")
    torch.onnx.export(model, x, str(out), input_names=["input"], output_names=["logits"],
                      opset_version=11, dynamo=False, do_constant_folding=True)
    m = onnx.load(str(out))
    onnx.checker.check_model(m)
    sess = ort.InferenceSession(str(out), providers=["CPUExecutionProvider"])
    got = sess.run(None, {"input": x.numpy()})[0]
    maxdiff = float(np.max(np.abs(ref - got)))
    print(f"{out.name} size={out.stat().st_size} max_abs_diff_torch_vs_ort={maxdiff:.9g}")
