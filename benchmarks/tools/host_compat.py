#!/usr/bin/env python3
"""Host-side ONNX Runtime compatibility & synthetic latency probe.
IMPORTANT: results are Linux x86_64 host CPU, NOT Android hardware. Android latency must be measured on device.
"""
import json, os, platform, statistics, sys, time
from datetime import datetime, timezone
from pathlib import Path
import numpy as np, onnx, onnxruntime as ort

ROOT = Path(__file__).resolve().parents[2]
MANIFEST = json.loads((ROOT / "benchmarks/models/manifest.json").read_text())
MODELS = ROOT / "benchmarks/models"

def host_cpu_model():
    try:
        for line in open("/proc/cpuinfo"):
            if line.lower().startswith("model name"):
                return line.split(":", 1)[1].strip()
    except OSError:
        pass
    return platform.processor()


def inp_shape(graph_input):
    dims = []
    for d in graph_input.type.tensor_type.shape.dim:
        if d.HasField("dim_value") and d.dim_value > 0:
            dims.append(d.dim_value)
        else:
            dims.append(1)
    return dims

out = {
    "generated_at": datetime.now(timezone.utc).isoformat(),
    "scope": "host_x86_64_cpu_compatibility_only_NOT_android_hardware",
    "host": {
        "system": platform.system(),
        "machine": platform.machine(),
        "processor": host_cpu_model(),
        "python": platform.python_version(),
        "onnxruntime": ort.__version__,
        "onnx": onnx.__version__,
        "providers": ort.get_available_providers(),
    },
    "models": [],
}
for art in MANIFEST["artifacts"]:
    f = MODELS / art["file"]
    if not f.exists():
        out["models"].append({"id": art["id"], "status": "missing_artifact"})
        continue
    rec = {"id": art["id"], "file": art["file"], "status": "ok"}
    try:
        m = onnx.load(str(f))
        onnx.checker.check_model(m)
        rec["opset"] = [(o.domain or "ai.onnx", o.version) for o in m.opset_import]
        rec["ir_version"] = m.ir_version
        rec["producer"] = f"{m.producer_name} {m.producer_version}".strip()
        so = ort.SessionOptions()
        so.log_severity_level = 3
        t0 = time.perf_counter()
        sess = ort.InferenceSession(str(f), so, providers=["CPUExecutionProvider"])
        rec["session_init_ms"] = round((time.perf_counter() - t0) * 1000, 2)
        i = sess.get_inputs()[0]
        shape = [d if isinstance(d, int) and d > 0 else 1 for d in inp_shape(m.graph.input[0])]
        rng = np.random.default_rng(42)
        x = rng.standard_normal(shape, dtype=np.float32)
        for _ in range(3):
            sess.run(None, {i.name: x})
        samples = []
        for _ in range(20):
            t = time.perf_counter()
            y = sess.run(None, {i.name: x})
            samples.append((time.perf_counter() - t) * 1000)
        samples.sort()
        rec["synthetic_latency_ms"] = {
            "p50": round(statistics.median(samples), 2),
            "p95": round(samples[int(len(samples) * 0.95) - 1], 2),
            "min": round(samples[0], 2),
            "max": round(samples[-1], 2),
        }
        rec["input"] = {"name": i.name, "shape": shape, "dtype": i.type}
        rec["output_shapes"] = [list(o.shape) for o in sess.get_outputs()]
        rec["output_dtypes"] = [o.type for o in sess.get_outputs()]
        rec["deterministic_shape_dummy_only"] = True
    except Exception as e:
        rec["status"] = "error"
        rec["error"] = str(e)
    out["models"].append(rec)

out_path = ROOT / "docs/attendance/evidence/phase1-host-ort-results.json"
out_path.write_text(json.dumps(out, indent=2) + "\n")
print(json.dumps(out, indent=2))
