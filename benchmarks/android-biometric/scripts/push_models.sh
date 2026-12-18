#!/usr/bin/env bash
# Push fetched/verified model artifacts into the benchmark app's private files dir.
# Prereq: adb device connected and benchmark app installed (debuggable debug build).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
PKG="com.karyamas.benchmark"
MODELS="$ROOT/benchmarks/models"
TMP="/data/local/tmp/benchmark-models"
for f in face_detection_yunet_2023mar.onnx glintr100.onnx 2.7_80x80_MiniFASNetV2.onnx 4_0_0_80x80_MiniFASNetV1SE.onnx; do
  if [ ! -f "$MODELS/$f" ]; then
    echo "missing $MODELS/$f (run node benchmarks/tools/fetch_models.mjs and python benchmarks/tools/convert_minifas.py)" >&2
    exit 1
  fi
done
adb shell mkdir -p "$TMP"
for f in face_detection_yunet_2023mar.onnx 2.7_80x80_MiniFASNetV2.onnx 4_0_0_80x80_MiniFASNetV1SE.onnx glintr100.onnx; do
  adb push "$MODELS/$f" "$TMP/"
done
adb shell "run-as $PKG mkdir -p files/models && run-as $PKG cp $TMP/*.onnx files/models/ && run-as $PKG ls -l files/models/"
echo "Models pushed to app internal files/models"
