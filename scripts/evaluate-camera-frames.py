#!/usr/bin/env python3
"""Evaluasi lapangan PAD memakai frame/video kamera Android asli.

Skrip ini menjalankan preprocessing dan kebijakan PAD yang sama dengan aplikasi
native (ONNX Runtime) untuk mengukur apakah wajah asli (bona fide) dan
serangan spoof (foto cetak, layar HP, video replay) dari kamera yang benar-benar
dipakai lolos/ditolak dengan benar.

Contoh:
  python3 scripts/evaluate-camera-frames.py \
    --genuine samples/genuine \
    --spoof samples/spoof \
    --json /tmp/hasil-evaluasi.json

Struktur folder yang didukung:
  samples/genuine/
    hadap_depan.mp4
    biasa_cahaya_redup.mp4
    kacamata/frame_0001.jpg ... (satu folder = satu klip berurutan)
  samples/spoof/
    foto_dicetak.mp4
    layar_hp.mp4
    video_replay.mp4

Dependensi Python: opencv-python, numpy, onnxruntime.
Model default memakai aset proyek:
  - YuNet : android/app/src/main/assets/native/yunet_2023mar.onnx
  - PAD   : public/models/antispoof/AntiSpoofing_bin_1.5_128.onnx
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_YUNET = ROOT / 'android/app/src/main/assets/native/yunet_2023mar.onnx'
DEFAULT_PAD = ROOT / 'public/models/antispoof/AntiSpoofing_bin_1.5_128.onnx'

CROP_SCALES = (1.3, 1.7, 1.9)
PAD_INPUT_SIZE = 128
PAD_WINDOW_MS = 2000
PAD_MAX_WAIT_MS = 6000
REAL_MEAN_MIN = 0.46
REAL_FLOOR_MEAN = 0.40
REAL_MEDIAN_MIN = 0.28
SPOOF_MEAN_MAX = 0.35
SPOOF_MEDIAN_MAX = 0.28
WIDE_REAL_MEDIAN_MIN = 0.35
WIDE_SPOOF_MEDIAN_MAX = 0.25
MIN_OBSERVATIONS = 2
FACE_LOST_RESET_MS = 700

IMAGE_EXTS = {'.jpg', '.jpeg', '.png', '.webp', '.bmp'}
VIDEO_EXTS = {'.mp4', '.mov', '.mkv', '.avi', '.3gp', '.m4v'}


@dataclass
class ClipResult:
    name: str
    kind: str
    source: str
    verdict: str
    decision_ms: int | None
    observations: int
    mean: float | None
    median: float | None
    wide_median: float | None
    frame_scores: list[float]


def js_round(value: float) -> int:
    return int(math.floor(value + 0.5))


def preprocess_scale(frame_rgb: np.ndarray, box: tuple[float, float, float, float], inc: float) -> np.ndarray:
    """Crop persegi + edge-replicate + resize bilinear 128x128 RGB CHW (0..1)."""
    h_img, w_img = frame_rgb.shape[:2]
    x, y, w, h = box
    size = max(1, js_round(max(w, h) * inc))
    cx = x + w / 2.0
    cy = y + h / 2.0
    rx = js_round(cx - size / 2.0)
    ry = js_round(cy - size / 2.0)

    scale = size / PAD_INPUT_SIZE
    max_coord = float(size - 1)
    xs = np.clip((np.arange(PAD_INPUT_SIZE, dtype=np.float64) + 0.5) * scale - 0.5, 0.0, max_coord)
    ys = np.clip((np.arange(PAD_INPUT_SIZE, dtype=np.float64) + 0.5) * scale - 0.5, 0.0, max_coord)
    x0 = xs.astype(np.int64)
    y0 = ys.astype(np.int64)
    x1 = np.minimum(x0 + 1, size - 1)
    y1 = np.minimum(y0 + 1, size - 1)
    fx = (xs - x0).astype(np.float32)[None, :, None]
    fy = (ys - y0).astype(np.float32)[:, None, None]

    px0 = np.clip(rx + x0, 0, w_img - 1)
    px1 = np.clip(rx + x1, 0, w_img - 1)
    py0 = np.clip(ry + y0, 0, h_img - 1)
    py1 = np.clip(ry + y1, 0, h_img - 1)

    src = frame_rgb.astype(np.float32) / 255.0
    top = src[np.ix_(py0, px0)] * (1.0 - fx) + src[np.ix_(py0, px1)] * fx
    bottom = src[np.ix_(py1, px0)] * (1.0 - fx) + src[np.ix_(py1, px1)] * fx
    crop = top * (1.0 - fy) + bottom * fy
    return np.transpose(crop, (2, 0, 1))


def softmax_real(logits: np.ndarray) -> float:
    values = np.asarray(logits, dtype=np.float64).reshape(-1)
    if values.size < 2 or not np.all(np.isfinite(values[:2])):
        return float('nan')
    m = np.max(values[:2])
    e = np.exp(values[:2] - m)
    return float(e[0] / np.sum(e))


class PadEvaluator:
    def __init__(self, pad_model: Path, yunet_model: Path, score_threshold: float = 0.6):
        self.pad_session = ort.InferenceSession(str(pad_model), providers=['CPUExecutionProvider'])
        self.pad_input = self.pad_session.get_inputs()[0].name
        self.yunet = cv2.FaceDetectorYN.create(str(yunet_model), '', (640, 640), score_threshold, 0.3, 5000)

    def detect_largest_face(self, frame_bgr: np.ndarray):
        h, w = frame_bgr.shape[:2]
        self.yunet.setInputSize((w, h))
        _, faces = self.yunet.detect(frame_bgr)
        if faces is None or len(faces) == 0:
            return None
        best = max(faces, key=lambda f: float(f[2]) * float(f[3]))
        return tuple(float(v) for v in best[:4])

    def frame_score(self, frame_bgr: np.ndarray, box: tuple[float, float, float, float]) -> tuple[float, float]:
        """Return (geometric mean across 3 scales, wide scale 1.9 probability)."""
        frame_rgb = frame_bgr[:, :, ::-1]
        probs: list[float] = []
        for inc in CROP_SCALES:
            tensor = preprocess_scale(frame_rgb, box, inc)[None, ...].astype(np.float32)
            out = self.pad_session.run(None, {self.pad_input: tensor})[0]
            probs.append(softmax_real(out[0]))
        if any((not math.isfinite(p)) or p < 0 or p > 1 for p in probs):
            return float('nan'), float('nan')
        wide = probs[-1]
        if any(p <= 0 for p in probs):
            return 0.0, wide
        combined = float(math.exp(sum(math.log(p) for p in probs) / len(probs)))
        return combined, wide


def decide(observations: list[float], wide_observations: list[float] | None = None, errors: int = 0) -> str:
    valid = sorted(v for v in observations if math.isfinite(v) and 0.0 <= v <= 1.0)
    if len(valid) < MIN_OBSERVATIONS:
        return 'ERROR' if errors > 0 else 'INCONCLUSIVE'
    n = len(valid)
    mean = sum(valid) / n
    median = valid[n // 2] if n % 2 == 1 else (valid[n // 2 - 1] + valid[n // 2]) / 2.0
    real_score = (mean if valid[0] >= 0.5 else 0.0) if n < 3 else max(sum(valid[1:]) / (n - 1), median)
    wide_valid = sorted(w for w in (wide_observations or []) if math.isfinite(w) and 0.0 <= w <= 1.0)
    wide_median = None
    if wide_valid:
        wn = len(wide_valid)
        wide_median = wide_valid[wn // 2] if wn % 2 == 1 else (wide_valid[wn // 2 - 1] + wide_valid[wn // 2]) / 2.0
    if wide_median is not None and wide_median <= WIDE_SPOOF_MEDIAN_MAX:
        return 'SPOOF'
    if (
        real_score >= REAL_MEAN_MIN
        and mean >= REAL_FLOOR_MEAN
        and median >= REAL_MEDIAN_MIN
        and (wide_median is None or wide_median >= WIDE_REAL_MEDIAN_MIN)
    ):
        return 'REAL'
    if mean <= SPOOF_MEAN_MAX and median <= SPOOF_MEDIAN_MAX:
        return 'SPOOF'
    return 'INCONCLUSIVE'


def collect_clips(path: Path) -> list[tuple[str, str, list[Path]]]:
    """Return (name, kind, frames_or_video_paths)."""
    if path.is_file():
        ext = path.suffix.lower()
        if ext in VIDEO_EXTS:
            return [(path.stem, 'video', [path])]
        if ext in IMAGE_EXTS:
            return [(path.stem, 'image', [path])]
        return []
    if not path.is_dir():
        return []
    clips: list[tuple[str, str, list[Path]]] = []
    subdirs = [p for p in sorted(path.iterdir()) if p.is_dir()]
    for sub in subdirs:
        images = sorted(p for p in sub.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_EXTS)
        if images:
            clips.append((sub.name, 'frames', images))
    files = sorted(p for p in path.iterdir() if p.is_file())
    for file in files:
        ext = file.suffix.lower()
        if ext in VIDEO_EXTS:
            clips.append((file.stem, 'video', [file]))
        elif ext in IMAGE_EXTS and not subdirs:
            clips.append((file.stem, 'image', [file]))
    return clips


def iter_frames(kind: str, files: list[Path], fps: float):
    if kind == 'video':
        cap = cv2.VideoCapture(str(files[0]))
        if not cap.isOpened():
            return
        src_fps = cap.get(cv2.CAP_PROP_FPS) or fps
        step = max(1, int(round(src_fps / fps)))
        idx = 0
        try:
            while True:
                ok, frame = cap.read()
                if not ok:
                    break
                if idx % step == 0:
                    yield int(round(idx / src_fps * 1000)), frame
                idx += 1
        finally:
            cap.release()
        return
    # image / frames: synthetic timeline at requested fps
    step_ms = int(round(1000.0 / max(fps, 0.1)))
    for i, path in enumerate(files):
        img = cv2.imread(str(path))
        if img is None:
            continue
        yield i * step_ms, img


def evaluate_clip(ev: PadEvaluator, name: str, kind: str, files: list[Path], fps: float, source: str) -> ClipResult:
    frame_scores: list[float] = []
    observations: list[tuple[int, float, float]] = []
    errors = 0
    first_ms: int | None = None
    last_face_ms: int | None = None
    verdict = 'NO_DECISION'
    decision_ms: int | None = None

    for t_ms, frame in iter_frames(kind, files, fps):
        box = ev.detect_largest_face(frame)
        if box is None:
            frame_scores.append(float('nan'))
            if last_face_ms is not None and t_ms - last_face_ms > FACE_LOST_RESET_MS:
                observations.clear()
                errors = 0
                first_ms = None
            continue
        score, wide = ev.frame_score(frame, box)
        frame_scores.append(score)
        if not math.isfinite(score):
            errors += 1
            continue
        if first_ms is None:
            first_ms = t_ms
        last_face_ms = t_ms
        observations.append((t_ms, score, wide))
        cutoff = t_ms - PAD_WINDOW_MS
        observations = [(ts, s, w) for ts, s, w in observations if ts >= cutoff]
        elapsed = t_ms - first_ms
        if elapsed >= PAD_WINDOW_MS:
            current = decide(
                [s for _, s, _ in observations],
                [w for _, _, w in observations],
                errors,
            )
            if current == 'REAL':
                verdict = 'REAL'
                decision_ms = elapsed
                break
            if elapsed >= PAD_MAX_WAIT_MS:
                verdict = current if current in ('SPOOF', 'INCONCLUSIVE', 'ERROR') else 'INCONCLUSIVE'
                decision_ms = elapsed
                break

    finite = [s for s in frame_scores if math.isfinite(s)]
    wide_finite = [w for _, _, w in observations if math.isfinite(w)]
    mean = sum(finite) / len(finite) if finite else None
    median = float(np.median(finite)) if finite else None
    wide_median = float(np.median(wide_finite)) if wide_finite else None
    if verdict == 'NO_DECISION' and finite:
        # Klip gambar tunggal (tanpa jendela waktu): klasifikasi per-frame saja.
        s = median
        if wide_median is not None and wide_median <= WIDE_SPOOF_MEDIAN_MAX:
            verdict = 'SPOOF'
        else:
            verdict = 'REAL' if (s is not None and s >= REAL_MEAN_MIN) else 'SPOOF'
    return ClipResult(
        name=name,
        kind=kind,
        source=source,
        verdict=verdict,
        decision_ms=decision_ms,
        observations=len(finite),
        mean=mean,
        median=median,
        wide_median=wide_median,
        frame_scores=frame_scores,
    )


def fmt(value: float | None, digits: int = 3) -> str:
    return '-' if value is None else f'{value:.{digits}f}'


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description='Evaluasi PAD dari video/frame kamera Android asli.')
    parser.add_argument('--genuine', action='append', default=[], help='Path klip/folder wajah asli (bisa berulang)')
    parser.add_argument('--spoof', action='append', default=[], help='Path klip/folder serangan spoof (bisa berulang)')
    parser.add_argument('--fps', type=float, default=8.0, help='Sampling FPS video default 8 (mendekati perangkat)')
    parser.add_argument('--pad-model', type=Path, default=DEFAULT_PAD)
    parser.add_argument('--yunet-model', type=Path, default=DEFAULT_YUNET)
    parser.add_argument('--json', type=Path, default=None, help='Simpan hasil detail ke file JSON')
    args = parser.parse_args(argv)

    if not args.genuine and not args.spoof:
        parser.print_help()
        return 2
    for model in (args.pad_model, args.yunet_model):
        if not model.exists():
            print(f'Model tidak ditemukan: {model}', file=sys.stderr)
            return 2

    evaluator = PadEvaluator(args.pad_model, args.yunet_model)
    all_results: dict[str, list[ClipResult]] = {'genuine': [], 'spoof': []}
    for label, paths in (('genuine', args.genuine), ('spoof', args.spoof)):
        for raw in paths:
            path = Path(raw)
            clips = collect_clips(path)
            if not clips:
                print(f'[!] Tidak ada media didukung di {path}', file=sys.stderr)
            for name, kind, files in clips:
                result = evaluate_clip(evaluator, name, kind, files, args.fps, str(path))
                all_results[label].append(result)
                print(
                    f'[{label:7}] {result.name:28} {result.verdict:10} '
                    f'obs={result.observations:3d} mean={fmt(result.mean)} median={fmt(result.median)} '
                    f'wide={fmt(result.wide_median)} ms={result.decision_ms if result.decision_ms is not None else "-"}'
                )

    genuine = all_results['genuine']
    spoof = all_results['spoof']
    print('\n=== Ringkasan Evaluasi Lapangan PAD ===')
    if genuine:
        accepted = sum(1 for r in genuine if r.verdict == 'REAL')
        rejected = len(genuine) - accepted
        print(f'Genuine: {len(genuine)} klip | diterima(REAL)={accepted} | salah tolak={rejected} ({rejected / len(genuine) * 100:.1f}% FRR)')
    if spoof:
        wrongly_accepted = sum(1 for r in spoof if r.verdict == 'REAL')
        blocked = len(spoof) - wrongly_accepted
        print(f'Spoof  : {len(spoof)} klip | ditolak={blocked} | lolos(REAL)={wrongly_accepted} ({wrongly_accepted / len(spoof) * 100:.1f}% FAR)')
    if genuine and spoof:
        print('Target lapangan: FRR <= 2% pada wajah asli, FAR <= 5% pada foto/layar/video replay.')

    if args.json:
        payload = {
            label: [
                {
                    'name': r.name,
                    'kind': r.kind,
                    'source': r.source,
                    'verdict': r.verdict,
                    'decisionMs': r.decision_ms,
                    'observations': r.observations,
                    'mean': r.mean,
                    'median': r.median,
                    'wideMedian': r.wide_median,
                    'frameScores': [None if not math.isfinite(s) else round(s, 4) for s in r.frame_scores],
                }
                for r in results
            ]
            for label, results in all_results.items()
        }
        args.json.write_text(json.dumps(payload, indent=2), encoding='utf-8')
        print(f'JSON detail: {args.json}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main(sys.argv[1:]))
