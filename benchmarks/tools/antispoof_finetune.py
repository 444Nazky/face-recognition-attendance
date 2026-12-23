"""Fine-tune MiniFASNetV2SE (arsitektur & bobot awal hairymax/Face-AntiSpoofing)
pada data absensi produksi + augmentasi serangan replay/print sintetis."""
import json, math, os, random, sys, time
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from PIL import Image, ImageFilter

sys.path.insert(0, str(Path(__file__).resolve().parent))
from hairymax_nn import MultiFTNet

ALL_JSON = os.environ.get('PAD_DATA_JSON', '/tmp/all-attendance.json')
BOXES_JSON = os.environ.get('PAD_BOXES_JSON', '/tmp/all-boxes.json')
PHOTOS = Path(os.environ.get('PAD_PHOTOS_DIR', '/tmp/all-photos'))
BASE_PTH = os.environ.get('PAD_BASE_PTH', '/tmp/hairymax/AntiSpoofing_bin_1.5_128.pth')
OUT_PTH = os.environ.get('PAD_OUT_PTH', '/tmp/hairymax/retrained_wide_latest.pth')
OUT_ONNX = os.environ.get('PAD_OUT_ONNX', '/tmp/hairymax/retrained_wide.onnx')
SPOOF_IDS = {74, 76, 84, 87, 272, 292, 293, 301, 334, 335, 342, 357, 358}
HARD_HOLDOUT = {334, 335, 342, 357, 358}
IMG_SIZE = 128
SEED = 20261223

random.seed(SEED)
np.random.seed(SEED)
torch.manual_seed(SEED)

rows = json.loads(Path(ALL_JSON).read_text())['rows']
boxes = json.loads(Path(BOXES_JSON).read_text())
records = []
for r in rows:
    rid = int(r['id'])
    b = boxes.get(str(rid))
    if not b or not b.get('dets'):
        continue
    box = max(b['dets'], key=lambda d: d['box']['width'] * d['box']['height'])['box']
    records.append({'id': rid, 'label': 1 if rid in SPOOF_IDS else 0, 'box': box})

print('records with face box:', len(records), 'spoof:', sum(r['label'] for r in records))

_cache = {}
def load_photo(rid):
    if rid not in _cache:
        _cache[rid] = Image.open(PHOTOS / f'{rid}.jpg').convert('RGB')
    return _cache[rid]

def crop_face_square(img, box, inc):
    """Samakan dengan renderPadTensor server: crop persegi, edge-replicate, resize 128."""
    W, H = img.size
    w = max(1.0, float(box['width']))
    h = max(1.0, float(box['height']))
    size = max(1.0, max(w, h) * inc)
    cx = float(box['x']) + w / 2.0
    cy = float(box['y']) + h / 2.0
    x0 = int(round(cx - size / 2.0))
    y0 = int(round(cy - size / 2.0))
    x1 = x0 + int(round(size))
    y1 = y0 + int(round(size))
    arr = np.asarray(img, dtype=np.uint8)
    pad_l = max(0, -x0); pad_t = max(0, -y0)
    pad_r = max(0, x1 - W); pad_b = max(0, y1 - H)
    if pad_l or pad_t or pad_r or pad_b:
        arr = np.pad(arr, ((pad_t, pad_b), (pad_l, pad_r), (0, 0)), mode='edge')
        x0 += pad_l; x1 += pad_l; y0 += pad_t; y1 += pad_t
    crop = Image.fromarray(arr[y0:y1, x0:x1])
    return crop.resize((IMG_SIZE, IMG_SIZE), Image.BILINEAR)

def to_tensor(img):
    arr = np.asarray(img, dtype=np.float32) / 255.0
    return torch.from_numpy(arr.transpose(2, 0, 1))

def jitter(img, rng, strong=False):
    if rng.random() < 0.5:
        img = img.transpose(Image.FLIP_LEFT_RIGHT)
    if rng.random() < (0.7 if strong else 0.5):
        img = img.rotate(rng.uniform(-10, 10) if not strong else rng.uniform(-16, 16), resample=Image.BILINEAR, fillcolor=(0, 0, 0))
    if rng.random() < 0.7:
        arr = np.asarray(img, dtype=np.float32)
        arr = (arr - 128.0) * rng.uniform(0.85, 1.15) + 128.0 + rng.uniform(-25, 25)
        if rng.random() < 0.5:
            arr[..., 0] *= rng.uniform(0.93, 1.08)
            arr[..., 2] *= rng.uniform(0.93, 1.08)
        img = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))
    return img

def synth_replay(real_rec, rng):
    img = load_photo(real_rec['id'])
    W, H = img.size
    box = real_rec['box']
    CW, CH = 480, 640
    # latar ruangan: foto asli di-blur & digelapkan
    bg = img.resize((CW, CH), Image.BILINEAR).filter(ImageFilter.GaussianBlur(6))
    arr_bg = np.asarray(bg, dtype=np.float32) * rng.uniform(0.5, 0.85)
    canvas = Image.fromarray(np.clip(arr_bg, 0, 255).astype(np.uint8)).convert('RGBA')
    # konten layar: wajah + sedikit konteks (1.55-2.2x), sehingga wajah besar di layar
    inc_content = rng.uniform(1.55, 2.2)
    content = crop_face_square(img, box, inc_content)
    # ukuran layar HP bervariasi (HP kecil di kejauhan s/d menuhin frame)
    s_w = CW * rng.uniform(0.42, 0.86)
    s_h = s_w * rng.uniform(1.25, 1.6)
    if s_h > CH * 0.92:
        s_h = CH * 0.92
    s_x = (CW - s_w) / 2 + rng.uniform(-0.06, 0.06) * CW
    s_y = (CH - s_h) / 2 + rng.uniform(-0.06, 0.06) * CH
    bezel = max(4.0, rng.uniform(0.018, 0.04) * CW)
    from PIL import ImageDraw
    phone = Image.new('RGBA', (CW, CH), (0, 0, 0, 0))
    draw = ImageDraw.Draw(phone)
    draw.rounded_rectangle([s_x - bezel, s_y - bezel, s_x + s_w + bezel, s_y + s_h + bezel], radius=bezel * 2.2, fill=(rng.randint(6, 22), rng.randint(6, 20), rng.randint(8, 24), 255))
    screen = content.resize((int(s_w), int(s_h)), Image.BILINEAR).convert('RGBA')
    phone.paste(screen, (int(s_x), int(s_y)))
    # pantulan/glare pada layar
    glare = Image.new('RGBA', (CW, CH), (0, 0, 0, 0))
    gdraw = ImageDraw.Draw(glare)
    for _ in range(rng.randint(1, 3)):
        gy = s_y + s_h * rng.uniform(0.15, 0.8)
        gh = s_h * rng.uniform(0.05, 0.16)
        alpha = int(rng.uniform(40, 130))
        gdraw.rectangle([s_x, gy, s_x + s_w, gy + gh], fill=(255, 255, 255, alpha))
    gx = s_x + s_w * rng.uniform(0.4, 0.95)
    gdraw.ellipse([gx - s_w * 0.35, s_y - s_h * 0.1, gx + s_w * 0.4, s_y + s_h * 0.45], fill=(255, 255, 255, int(rng.uniform(30, 85))))
    phone = Image.alpha_composite(phone, glare)
    # moire halus / garis periodik layar
    arr = np.asarray(phone, dtype=np.float32)
    yy, xx = np.mgrid[0:CH, 0:CW]
    freq = rng.uniform(0.35, 0.85)
    angle = rng.uniform(0, math.pi)
    pattern = np.sin((xx * math.cos(angle) + yy * math.sin(angle)) * freq)
    mask_screen = ((xx >= s_x) & (xx <= s_x + s_w) & (yy >= s_y) & (yy <= s_y + s_h)).astype(np.float32)
    arr[..., :3] = np.clip(arr[..., :3] + (pattern * rng.uniform(2.0, 8.0) * mask_screen)[..., None], 0, 255)
    phone = Image.fromarray(arr.astype(np.uint8), 'RGBA')
    # jari tangan di sisi HP (opsional) agar mirip foto HP dipegang
    if rng.random() < 0.7:
        fingers = Image.new('RGBA', (CW, CH), (0, 0, 0, 0))
        fdraw = ImageDraw.Draw(fingers)
        skin = (rng.randint(120, 200), rng.randint(85, 150), rng.randint(65, 120), 255)
        for side in (0, 1):
            if rng.random() < 0.7:
                fx = s_x - 0.02 * CW if side == 0 else s_x + s_w + 0.02 * CW
                fy = s_y + rng.uniform(0.35, 0.72) * s_h
                fdraw.ellipse([fx - 0.06 * CW, fy - 0.05 * CW, fx + 0.06 * CW, fy + 0.05 * CW], fill=skin)
        phone = Image.alpha_composite(phone, fingers)
    # rotasi kecil seluruh HP
    angle_ph = rng.uniform(-14, 14)
    phone = phone.rotate(angle_ph, resample=Image.BILINEAR, center=(s_x + s_w / 2, s_y + s_h / 2))
    out = Image.alpha_composite(canvas, phone).convert('RGB')
    # box wajah baru di kanvas
    fw = s_w / inc_content
    fh = fw * (box['height'] / max(1.0, box['width'])) * rng.uniform(0.9, 1.1)
    fcx = s_x + s_w / 2 + rng.uniform(-0.03, 0.03) * s_w
    fcy = s_y + s_h * rng.uniform(0.40, 0.55)
    new_box = {'x': fcx - fw / 2, 'y': fcy - fh / 2, 'width': fw, 'height': fh}
    if rng.random() < 0.6:
        out = out.filter(ImageFilter.GaussianBlur(rng.uniform(0.4, 1.1)))
    arr2 = np.asarray(out, dtype=np.float32) + np.random.normal(0, rng.uniform(1.5, 5.0), (CH, CW, 3))
    out = Image.fromarray(np.clip(arr2, 0, 255).astype(np.uint8))
    return crop_face_square(out, new_box, rng.uniform(2.9, 3.5))

def synth_print(real_rec, rng):
    img = load_photo(real_rec['id'])
    box = real_rec['box']
    content = crop_face_square(img, box, rng.uniform(2.0, 3.0))
    bg = img.resize((480, 640), Image.BILINEAR).filter(ImageFilter.GaussianBlur(6))
    arr_bg = np.asarray(bg, dtype=np.float32) * rng.uniform(0.45, 0.8)
    canvas = Image.fromarray(np.clip(arr_bg, 0, 255).astype(np.uint8)).convert('RGBA')
    CW, CH = canvas.size
    pw = CW * rng.uniform(0.6, 0.85)
    ph = pw * rng.uniform(1.1, 1.35)
    px = (CW - pw) / 2 + rng.uniform(-0.05, 0.05) * CW
    py = (CH - ph) / 2 + rng.uniform(-0.05, 0.05) * CH
    paper = Image.new('RGBA', (int(pw), int(ph)), (rng.randint(225, 250), rng.randint(225, 250), rng.randint(215, 245), 255))
    inner = content.resize((int(pw * 0.82), int(ph * 0.82)), Image.BILINEAR).convert('RGBA')
    paper.paste(inner, (int(pw * 0.09), int(ph * 0.09)))
    layer = Image.new('RGBA', (CW, CH), (0, 0, 0, 0))
    # shadow
    from PIL import ImageDraw
    d = ImageDraw.Draw(layer)
    d.rectangle([px + 5, py + 6, px + pw + 5, py + ph + 6], fill=(0, 0, 0, 90))
    layer.paste(paper, (int(px), int(py)))
    layer = layer.rotate(rng.uniform(-10, 10), resample=Image.BILINEAR, center=(px + pw / 2, py + ph / 2))
    out = Image.alpha_composite(canvas, layer).convert('RGB')
    fcx = px + pw / 2
    fcy = py + ph * rng.uniform(0.4, 0.52)
    fw = pw * rng.uniform(0.45, 0.58)
    fh = fw * rng.uniform(0.95, 1.15)
    new_box = {'x': fcx - fw / 2, 'y': fcy - fh / 2, 'width': fw, 'height': fh}
    if rng.random() < 0.7:
        out = out.filter(ImageFilter.GaussianBlur(rng.uniform(0.3, 1.0)))
    arr = np.asarray(out, dtype=np.float32) + np.random.normal(0, rng.uniform(1.5, 5.0), (out.size[1], out.size[0], 3))
    out = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))
    return crop_face_square(out, new_box, rng.uniform(2.9, 3.5))

# Split
train_real = [r for r in records if r['label'] == 0 and int(r['id']) % 5 != 0]
val_real = [r for r in records if r['label'] == 0 and int(r['id']) % 5 == 0]
train_spoof_real = [r for r in records if r['label'] == 1 and r['id'] not in HARD_HOLDOUT]
val_spoof = [r for r in records if r['label'] == 1 and r['id'] in HARD_HOLDOUT]
print('train real', len(train_real), 'val real', len(val_real), 'train spoof', len(train_spoof_real), 'val spoof', [r['id'] for r in val_spoof])

class PadDataset(torch.utils.data.Dataset):
    def __init__(self, n, seed_offset=0):
        self.n = n
        self.rng = random.Random(SEED + seed_offset)
    def __len__(self):
        return self.n
    def __getitem__(self, idx):
        rng = self.rng
        # 45% real, 55% spoof
        if rng.random() < 0.45:
            rec = rng.choice(train_real)
            img = crop_face_square(load_photo(rec['id']), rec['box'], rng.uniform(2.9, 3.5))
            img = jitter(img, rng, strong=False)
            return to_tensor(img), 0
        # spoof: 35% real spoof photo, 45% synthetic replay, 20% synthetic print
        u = rng.random()
        if u < 0.35 and train_spoof_real:
            rec = rng.choice(train_spoof_real)
            img = crop_face_square(load_photo(rec['id']), rec['box'], rng.uniform(2.9, 3.5))
            img = jitter(img, rng, strong=True)
        elif u < 0.80:
            rec = rng.choice(train_real)
            img = synth_replay(rec, rng)
            img = jitter(img, rng, strong=False)
        else:
            rec = rng.choice(train_real)
            img = synth_print(rec, rng)
            img = jitter(img, rng, strong=False)
        return to_tensor(img), 1

def build_model():
    model = MultiFTNet(img_channel=3, num_classes=2, embedding_size=128, conv6_kernel=(8, 8))
    sd = torch.load(BASE_PTH, map_location='cpu', weights_only=False)
    clean = {k.replace('module.', '', 1): v for k, v in sd.items()}
    model.load_state_dict(clean, strict=True)
    return model.model  # MiniFASNetV2SE classifier

def eval_model(inner, records_eval, name=''):
    inner.eval()
    probs = []
    with torch.no_grad():
        for rec in records_eval:
            img = crop_face_square(load_photo(rec['id']), rec['box'], 3.2)
            x = to_tensor(img).unsqueeze(0)
            logits = inner(x)
            p = F.softmax(logits, dim=1)[0, 0].item()  # prob real
            probs.append((rec['id'], rec['label'], p))
    reals = [p for _, l, p in probs if l == 0]
    spoofs = [(i, p) for i, l, p in probs if l == 1]
    real_info = f'real n={len(reals)} min={min(reals):.3f} p05={np.percentile(reals, 5):.3f}' if reals else 'real n=0'
    print(f'[{name}] {real_info} | spoofs: ' + ', '.join(f'{i}:{p:.3f}' for i, p in spoofs))
    return probs

if __name__ == '__main__':
    inner = build_model()
    eval_model(inner, val_real, 'baseline val real')
    eval_model(inner, val_spoof, 'baseline val spoof')

    torch.set_num_threads(min(8, os.cpu_count() or 4))
    ds = PadDataset(2400)
    loader = torch.utils.data.DataLoader(ds, batch_size=32, shuffle=False, num_workers=0)
    opt = torch.optim.AdamW(inner.parameters(), lr=3e-4, weight_decay=1e-4)
    crit = nn.CrossEntropyLoss()
    epochs = int(os.environ.get('EPOCHS', '6'))
    step = 0
    for ep in range(epochs):
        inner.train()
        t0 = time.time()
        total_loss = 0.0; correct = 0; seen = 0
        for x, y in loader:
            opt.zero_grad()
            logits = inner(x)
            loss = crit(logits, y)
            loss.backward()
            opt.step()
            total_loss += loss.item() * x.size(0)
            correct += (logits.argmax(1) == y).sum().item()
            seen += x.size(0)
            step += 1
        print(f'epoch {ep+1}/{epochs} loss={total_loss/seen:.4f} acc={correct/seen:.4f} time={time.time()-t0:.1f}s', flush=True)
        eval_model(inner, val_real[:40], f'ep{ep+1} val real')
        eval_model(inner, val_spoof, f'ep{ep+1} val spoof')
        torch.save(inner.state_dict(), OUT_PTH)
    # export ONNX
    inner.eval()
    dummy = torch.randn(1, 3, IMG_SIZE, IMG_SIZE)
    torch.onnx.export(inner, dummy, OUT_ONNX, input_names=['input'], output_names=['logits'], opset_version=11, dynamo=False)
    print('exported', OUT_ONNX)
