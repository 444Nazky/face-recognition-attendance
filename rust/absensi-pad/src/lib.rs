//! Native passive anti-spoofing (PAD) preprocessing + ONNX inference.
//!
//! Model: `AntiSpoofing_bin_1.5_128.onnx` (input [1,3,128,128] RGB /255,
//! output [1,2] logits, index 0 = real). The retrained mobile model uses a
//! single wide crop scale 3.2. Preprocessing mirrors `src/lib/antiSpoof.js`:
//! centered square crop around the face box, edge-replicated outside the
//! camera frame, resized to 128x128 RGB CHW. The JNI tensor-preparation export
//! is used by Android's ONNX Runtime `PadDetector`; the legacy inference
//! exports remain for compatibility.

use std::cell::RefCell;
use std::collections::HashMap;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use jni::objects::{JByteArray, JByteBuffer, JFloatArray, JObject};
use jni::sys::{jboolean, jbyte, jfloat, jint, jlong, JNI_FALSE, JNI_TRUE};
use jni::JNIEnv;
use tract_onnx::prelude::*;

pub const INPUT_SIZE: usize = 128;
/// Single crop scale used by the retrained mobile PAD model.
pub const PAD_CROP_SCALE: f64 = 3.2;
/// Number of f32 values in a [1, 3, 128, 128] CHW input tensor.
pub const TENSOR_ELEMENTS: usize = 3 * INPUT_SIZE * INPUT_SIZE;
/// Number of bytes in the direct ByteBuffer holding the PAD tensor.
pub const TENSOR_BYTES: usize = TENSOR_ELEMENTS * std::mem::size_of::<f32>();
pub const CROP_SCALES: [f64; 3] = [1.3, 1.7, 1.9];

// ---------------------------------------------------------------------------
// Preprocessing (ported from src/lib/antiSpoof.js)
// ---------------------------------------------------------------------------

/// JavaScript `Math.round`: nearest integer, ties toward +Infinity.
pub fn js_round(value: f64) -> Result<f64, String> {
    if !value.is_finite() {
        return Err("invalid_face_box".to_string());
    }
    Ok((value + 0.5).floor())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CropRect {
    pub x: i64,
    pub y: i64,
    pub size: i64,
}

fn checked_i64(value: f64, err: &str) -> Result<i64, String> {
    if !value.is_finite() || value < -9.0e15 || value > 9.0e15 {
        return Err(err.to_string());
    }
    Ok(value as i64)
}

/// Mirrors `faceCropRect(box, inc)` from antiSpoof.js.
pub fn face_crop_rect(
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    inc: f64,
) -> Result<CropRect, String> {
    if ![width, height, x, y, inc]
        .into_iter()
        .all(|v| v.is_finite())
        || width <= 0.0
        || height <= 0.0
        || inc <= 0.0
    {
        return Err("invalid_face_box".to_string());
    }
    let size = js_round(width.max(height) * inc)?.max(1.0);
    let xc = x + width / 2.0;
    let yc = y + height / 2.0;
    let rx = js_round(xc - size / 2.0)?;
    let ry = js_round(yc - size / 2.0)?;
    Ok(CropRect {
        x: checked_i64(rx, "invalid_face_box")?,
        y: checked_i64(ry, "invalid_face_box")?,
        size: checked_i64(size, "invalid_face_box")?,
    })
}

/// Mirrors `chwFromRgba(data, width, height)` from antiSpoof.js.
pub fn chw_from_rgba(data: &[u8], width: usize, height: usize) -> Result<Vec<f32>, String> {
    if width == 0 || height == 0 {
        return Err("invalid_rgba_input".to_string());
    }
    let plane = width
        .checked_mul(height)
        .ok_or_else(|| "invalid_rgba_input".to_string())?;
    let needed = plane
        .checked_mul(4)
        .ok_or_else(|| "invalid_rgba_input".to_string())?;
    if data.len() < needed {
        return Err("rgba_buffer_too_small".to_string());
    }
    let mut chw = vec![0.0f32; plane * 3];
    for i in 0..plane {
        let base = i * 4;
        chw[i] = data[base] as f32 / 255.0;
        chw[plane + i] = data[base + 1] as f32 / 255.0;
        chw[2 * plane + i] = data[base + 2] as f32 / 255.0;
    }
    Ok(chw)
}

#[derive(Debug, Clone, Copy)]
struct CropWindow {
    x: i64,
    y: i64,
    size: i64,
    sx0: i64,
    sy0: i64,
    sx1: i64,
    sy1: i64,
}

impl CropWindow {
    fn new(rect: CropRect, frame_width: usize, frame_height: usize) -> Result<Self, String> {
        let vw = frame_width as i64;
        let vh = frame_height as i64;
        if rect.size <= 0 || vw <= 0 || vh <= 0 {
            return Err("invalid_crop_rect".to_string());
        }
        let vx1 = rect
            .x
            .checked_add(rect.size)
            .ok_or_else(|| "invalid_crop_rect".to_string())?;
        let vy1 = rect
            .y
            .checked_add(rect.size)
            .ok_or_else(|| "invalid_crop_rect".to_string())?;
        let sx0 = rect.x.max(0);
        let sy0 = rect.y.max(0);
        let sx1 = vx1.min(vw);
        let sy1 = vy1.min(vh);
        if sx1 <= sx0 || sy1 <= sy0 {
            return Err("crop_outside_video".to_string());
        }
        Ok(Self {
            x: rect.x,
            y: rect.y,
            size: rect.size,
            sx0,
            sy0,
            sx1,
            sy1,
        })
    }

    /// Edge-replicated source pixel for an integer pixel coordinate inside the
    /// virtual `size x size` crop canvas. Replicates `cropDrawOps` behavior.
    #[inline]
    fn source_coords(&self, cx: i64, cy: i64) -> (usize, usize) {
        let px = (self.x + cx).clamp(self.sx0, self.sx1 - 1);
        let py = (self.y + cy).clamp(self.sy0, self.sy1 - 1);
        (px as usize, py as usize)
    }
}

#[inline]
fn pixel_rgb(rgba: &[u8], vw: usize, sx: usize, sy: usize) -> [f64; 3] {
    let idx = (sy * vw + sx) * 4;
    [
        rgba[idx] as f64,
        rgba[idx + 1] as f64,
        rgba[idx + 2] as f64,
    ]
}

/// Crop + edge-replicate + bilinear resize to `dst_size x dst_size` RGB CHW,
/// writing directly into `chw` (which must hold `3 * dst_size * dst_size`).
/// Operates directly on the source buffer (no large intermediate crop).
fn fill_scale_tensor(
    rgba: &[u8],
    frame_width: usize,
    frame_height: usize,
    rect: CropRect,
    dst_size: usize,
    chw: &mut [f32],
) -> Result<(), String> {
    if dst_size == 0 {
        return Err("invalid_input_size".to_string());
    }
    let win = CropWindow::new(rect, frame_width, frame_height)?;
    let plane = dst_size
        .checked_mul(dst_size)
        .ok_or_else(|| "invalid_input_size".to_string())?;
    let expected = plane
        .checked_mul(3)
        .ok_or_else(|| "invalid_input_size".to_string())?;
    if chw.len() != expected {
        return Err("invalid_output_buffer".to_string());
    }
    let scale_x = win.size as f64 / dst_size as f64;
    let scale_y = win.size as f64 / dst_size as f64;
    let max_coord = (win.size - 1) as f64;

    for dy in 0..dst_size {
        // Canvas-like pixel-center mapping from destination to crop canvas.
        let sy_f = (((dy as f64) + 0.5) * scale_y - 0.5).clamp(0.0, max_coord);
        let cy0 = sy_f.floor() as i64;
        let cy1 = (cy0 + 1).min(win.size - 1);
        let fy = sy_f - cy0 as f64;

        for dx in 0..dst_size {
            let sx_f = (((dx as f64) + 0.5) * scale_x - 0.5).clamp(0.0, max_coord);
            let cx0 = sx_f.floor() as i64;
            let cx1 = (cx0 + 1).min(win.size - 1);
            let fx = sx_f - cx0 as f64;

            let (p_x0, p_y0) = win.source_coords(cx0, cy0);
            let (p_x1, p_y1) = win.source_coords(cx1, cy0);
            let (p_x2, p_y2) = win.source_coords(cx0, cy1);
            let (p_x3, p_y3) = win.source_coords(cx1, cy1);

            let c00 = pixel_rgb(rgba, frame_width, p_x0, p_y0);
            let c10 = pixel_rgb(rgba, frame_width, p_x1, p_y1);
            let c01 = pixel_rgb(rgba, frame_width, p_x2, p_y2);
            let c11 = pixel_rgb(rgba, frame_width, p_x3, p_y3);

            let w00 = (1.0 - fx) * (1.0 - fy);
            let w10 = fx * (1.0 - fy);
            let w01 = (1.0 - fx) * fy;
            let w11 = fx * fy;
            let idx = dy * dst_size + dx;
            for c in 0..3 {
                let value = (c00[c] * w00 + c10[c] * w10 + c01[c] * w01 + c11[c] * w11)
                    / 255.0;
                chw[c * plane + idx] = value as f32;
            }
        }
    }
    Ok(())
}

fn render_scale_tensor(
    rgba: &[u8],
    frame_width: usize,
    frame_height: usize,
    rect: CropRect,
    dst_size: usize,
) -> Result<Vec<f32>, String> {
    if dst_size == 0 {
        return Err("invalid_input_size".to_string());
    }
    let plane = dst_size
        .checked_mul(dst_size)
        .ok_or_else(|| "invalid_input_size".to_string())?;
    let mut chw = vec![0.0f32; plane * 3];
    fill_scale_tensor(
        rgba,
        frame_width,
        frame_height,
        rect,
        dst_size,
        &mut chw,
    )?;
    Ok(chw)
}

/// Builds one CHW tensor for the given face box and crop scale into `dst`.
/// Used by the JNI tensor-preparation path and reusable-buffer callers.
pub fn prepare_scale_tensor_into(
    rgba: &[u8],
    width: usize,
    height: usize,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    scale: f64,
    dst_size: usize,
    dst: &mut [f32],
) -> Result<(), String> {
    validate_frame(rgba, width, height)?;
    let rect = face_crop_rect(x, y, w, h, scale)?;
    fill_scale_tensor(rgba, width, height, rect, dst_size, dst)
}

fn validate_frame(rgba: &[u8], width: usize, height: usize) -> Result<(), String> {
    if width == 0 || height == 0 {
        return Err("invalid_rgba_input".to_string());
    }
    let plane = width
        .checked_mul(height)
        .ok_or_else(|| "invalid_rgba_input".to_string())?;
    let needed = plane
        .checked_mul(4)
        .ok_or_else(|| "invalid_rgba_input".to_string())?;
    if rgba.len() < needed {
        return Err("rgba_buffer_too_small".to_string());
    }
    Ok(())
}

/// Builds the three CHW tensors for the given face box and crop scales.
pub fn preprocess_frame(
    rgba: &[u8],
    width: usize,
    height: usize,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    scales: &[f64],
    dst_size: usize,
) -> Result<Vec<Vec<f32>>, String> {
    validate_frame(rgba, width, height)?;
    if scales.is_empty() {
        return Err("invalid_crop_scales".to_string());
    }
    let mut tensors = Vec::with_capacity(scales.len());
    for &inc in scales {
        let rect = face_crop_rect(x, y, w, h, inc)?;
        tensors.push(render_scale_tensor(rgba, width, height, rect, dst_size)?);
    }
    Ok(tensors)
}

// ---------------------------------------------------------------------------
// Probability aggregation (ported from antiSpoof.js / antiSpoofWorker.js)
// ---------------------------------------------------------------------------

/// Softmax probability for index 0 (real) from two logits.
pub fn softmax_real_probability(real_logit: f64, fake_logit: f64) -> Option<f64> {
    if !real_logit.is_finite() || !fake_logit.is_finite() {
        return None;
    }
    let max = real_logit.max(fake_logit);
    let e_real = (real_logit - max).exp();
    let e_fake = (fake_logit - max).exp();
    let sum = e_real + e_fake;
    if !sum.is_finite() || sum <= 0.0 {
        return None;
    }
    Some((e_real / sum).clamp(0.0, 1.0))
}

/// Geometric mean of valid probabilities in [0,1]; any zero yields zero.
/// Mirrors `geometricMeanProbability` in antiSpoof.js.
pub fn geometric_mean_probability(probabilities: &[f64]) -> Option<f64> {
    let valid: Vec<f64> = probabilities
        .iter()
        .copied()
        .filter(|p| p.is_finite() && *p >= 0.0 && *p <= 1.0)
        .collect();
    if valid.is_empty() {
        return None;
    }
    if valid.iter().any(|p| *p <= 0.0) {
        return Some(0.0);
    }
    let log_sum: f64 = valid.iter().map(|p| p.ln()).sum();
    Some((log_sum / valid.len() as f64).exp().clamp(0.0, 1.0))
}

// ---------------------------------------------------------------------------
// Model + registry
// ---------------------------------------------------------------------------

type InferFn = Box<dyn FnMut(&[f32]) -> Result<[f32; 2], String> + Send>;

pub struct PadModel {
    infer: InferFn,
}

impl PadModel {
    pub fn from_bytes(model_bytes: &[u8]) -> Result<Self, String> {
        if model_bytes.is_empty() {
            return Err("pad_model_empty".to_string());
        }
        let mut cursor = std::io::Cursor::new(model_bytes);
        let runnable = tract_onnx::onnx()
            .model_for_read(&mut cursor)
            .map_err(|e| format!("pad_model_parse_failed: {e:#}"))?
            .into_optimized()
            .map_err(|e| format!("pad_model_optimize_failed: {e:#}"))?
            .into_runnable()
            .map_err(|e| format!("pad_model_plan_failed: {e:#}"))?;

        let infer: InferFn = Box::new(move |data: &[f32]| {
            let expected = 3 * INPUT_SIZE * INPUT_SIZE;
            if data.len() != expected {
                return Err(format!(
                    "pad_tensor_shape_mismatch: expected {expected}, got {}",
                    data.len()
                ));
            }
            let input = Tensor::from_shape(&[1, 3, INPUT_SIZE, INPUT_SIZE], data)
                .map_err(|e| format!("pad_input_tensor_failed: {e:#}"))?;
            let outputs = runnable
                .run(tvec!(input.into_tvalue()))
                .map_err(|e| format!("pad_inference_failed: {e:#}"))?;
            let output = outputs
                .first()
                .ok_or_else(|| "pad_output_missing".to_string())?;
            let view = output
                .to_plain_array_view::<f32>()
                .map_err(|e| format!("pad_output_invalid: {e:#}"))?;
            let values: Vec<f32> = view.iter().copied().collect();
            if values.len() != 2 {
                return Err(format!(
                    "pad_output_invalid: expected 2 logits, got {}",
                    values.len()
                ));
            }
            Ok([values[0], values[1]])
        });
        Ok(Self { infer })
    }

    pub fn infer(&mut self, tensor: &[f32]) -> Result<[f32; 2], String> {
        (self.infer)(tensor)
    }
}

struct PadHandle {
    model: Mutex<PadModel>,
}

fn registry() -> &'static Mutex<HashMap<jlong, Arc<PadHandle>>> {
    static REGISTRY: OnceLock<Mutex<HashMap<jlong, Arc<PadHandle>>>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(HashMap::new()))
}

static NEXT_HANDLE: AtomicI64 = AtomicI64::new(1);

fn create_handle(model_bytes: &[u8]) -> Result<jlong, String> {
    let model = PadModel::from_bytes(model_bytes)?;
    let handle = NEXT_HANDLE.fetch_add(1, Ordering::Relaxed);
    if handle <= 0 {
        return Err("pad_handle_exhausted".to_string());
    }
    let mut map = registry()
        .lock()
        .map_err(|_| "pad_registry_poisoned".to_string())?;
    map.insert(
        handle,
        Arc::new(PadHandle {
            model: Mutex::new(model),
        }),
    );
    Ok(handle)
}

fn lookup_handle(handle: jlong) -> Result<Arc<PadHandle>, String> {
    if handle <= 0 {
        return Err("invalid_pad_handle".to_string());
    }
    let map = registry()
        .lock()
        .map_err(|_| "pad_registry_poisoned".to_string())?;
    map.get(&handle)
        .cloned()
        .ok_or_else(|| "invalid_pad_handle".to_string())
}

fn destroy_handle(handle: jlong) {
    if handle <= 0 {
        return;
    }
    if let Ok(mut map) = registry().lock() {
        map.remove(&handle);
    }
}

fn logits_to_probability(logits: [f32; 2]) -> Result<f64, String> {
    if !logits[0].is_finite() || !logits[1].is_finite() {
        return Err("pad_output_nonfinite".to_string());
    }
    softmax_real_probability(logits[0] as f64, logits[1] as f64)
        .ok_or_else(|| "pad_output_invalid".to_string())
}

/// Runs all scales on a preloaded model and returns the 4 output floats.
pub fn process_with_model(
    model: &mut PadModel,
    rgba: &[u8],
    width: usize,
    height: usize,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
) -> Result<[f32; 4], String> {
    if width == 0 || height == 0 {
        return Err("invalid_rgba_input".to_string());
    }
    if w <= 0 || h <= 0 {
        return Err("invalid_face_box".to_string());
    }
    let tensors = preprocess_frame(
        rgba,
        width,
        height,
        x as f64,
        y as f64,
        w as f64,
        h as f64,
        &CROP_SCALES,
        INPUT_SIZE,
    )?;
    let mut probabilities = Vec::with_capacity(CROP_SCALES.len());
    for tensor in &tensors {
        let logits = model.infer(tensor)?;
        probabilities.push(logits_to_probability(logits)?);
    }
    let combined = geometric_mean_probability(&probabilities).unwrap_or(0.0);
    let mut result = [0.0f32; 4];
    for (slot, value) in result.iter_mut().take(3).zip(probabilities.iter()) {
        *slot = *value as f32;
    }
    result[3] = combined as f32;
    if result.iter().any(|v| !v.is_finite()) {
        return Err("pad_output_nonfinite".to_string());
    }
    Ok(result)
}

fn process_handle(
    handle: jlong,
    rgba: &[u8],
    width: i32,
    height: i32,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
) -> Result<[f32; 4], String> {
    if width <= 0 || height <= 0 {
        return Err("invalid_rgba_input".to_string());
    }
    if w <= 0 || h <= 0 {
        return Err("invalid_face_box".to_string());
    }
    let width = width as usize;
    let height = height as usize;
    validate_frame(rgba, width, height)?;
    // Preprocess outside the per-handle lock so concurrent calls only serialize
    // model inference.
    let tensors = preprocess_frame(
        rgba,
        width,
        height,
        x as f64,
        y as f64,
        w as f64,
        h as f64,
        &CROP_SCALES,
        INPUT_SIZE,
    )?;
    let pad_handle = lookup_handle(handle)?;
    let mut model = pad_handle
        .model
        .lock()
        .map_err(|_| "pad_model_lock_poisoned".to_string())?;
    let mut probabilities = Vec::with_capacity(CROP_SCALES.len());
    for tensor in &tensors {
        let logits = model.infer(tensor)?;
        probabilities.push(logits_to_probability(logits)?);
    }
    let combined = geometric_mean_probability(&probabilities).unwrap_or(0.0);
    let mut result = [0.0f32; 4];
    for (slot, value) in result.iter_mut().take(3).zip(probabilities.iter()) {
        *slot = *value as f32;
    }
    result[3] = combined as f32;
    if result.iter().any(|v| !v.is_finite()) {
        return Err("pad_output_nonfinite".to_string());
    }
    Ok(result)
}

// ---------------------------------------------------------------------------
// JNI exports
// ---------------------------------------------------------------------------

fn exception_class_for(message: &str) -> &'static str {
    if message.starts_with("invalid_") || message.starts_with("crop_outside") {
        "java/lang/IllegalArgumentException"
    } else {
        "java/lang/RuntimeException"
    }
}

#[no_mangle]
pub extern "system" fn Java_com_karyamas_absensi_nativescan_NativePad_nativeInit<'local>(
    mut env: JNIEnv<'local>,
    _obj: JObject<'local>,
    model_bytes: JByteArray<'local>,
) -> jlong {
    let outcome = catch_unwind(AssertUnwindSafe(|| -> Result<jlong, String> {
        let bytes = env
            .convert_byte_array(&model_bytes)
            .map_err(|e| format!("pad_model_read_failed: {e}"))?;
        create_handle(&bytes)
    }));
    match outcome {
        Ok(Ok(handle)) => handle,
        Ok(Err(message)) => {
            let _ = env.throw_new(exception_class_for(&message), &message);
            0
        }
        Err(_) => {
            let _ = env.throw_new("java/lang/RuntimeException", "pad_native_panic");
            0
        }
    }
}

#[no_mangle]
pub extern "system" fn Java_com_karyamas_absensi_nativescan_NativePad_nativeProcess<'local>(
    mut env: JNIEnv<'local>,
    _obj: JObject<'local>,
    handle: jlong,
    rgba: JByteArray<'local>,
    width: jint,
    height: jint,
    x: jint,
    y: jint,
    w: jint,
    h: jint,
) -> JFloatArray<'local> {
    let outcome = catch_unwind(AssertUnwindSafe(|| -> Result<[f32; 4], String> {
        let bytes = env
            .convert_byte_array(&rgba)
            .map_err(|e| format!("pad_rgba_read_failed: {e}"))?;
        process_handle(handle, &bytes, width, height, x, y, w, h)
    }));
    match outcome {
        Ok(Ok(values)) => {
            let array = match env.new_float_array(4) {
                Ok(array) => array,
                Err(e) => {
                    let _ = env.throw_new(
                        "java/lang/RuntimeException",
                        format!("pad_result_alloc_failed: {e}"),
                    );
                    return JFloatArray::default();
                }
            };
            if let Err(e) = env.set_float_array_region(&array, 0, &values) {
                let _ = env.throw_new(
                    "java/lang/RuntimeException",
                    format!("pad_result_write_failed: {e}"),
                );
                return JFloatArray::default();
            }
            array
        }
        Ok(Err(message)) => {
            let _ = env.throw_new(exception_class_for(&message), &message);
            JFloatArray::default()
        }
        Err(_) => {
            let _ = env.throw_new("java/lang/RuntimeException", "pad_native_panic");
            JFloatArray::default()
        }
    }
}

#[no_mangle]
pub extern "system" fn Java_com_karyamas_absensi_nativescan_NativePad_nativeDestroy<'local>(
    _env: JNIEnv<'local>,
    _obj: JObject<'local>,
    handle: jlong,
) {
    let _ = catch_unwind(AssertUnwindSafe(|| destroy_handle(handle)));
}

thread_local! {
    /// Reused f32 scratch tensor so repeated preprocessing calls do not
    /// allocate. Written into the caller's direct ByteBuffer afterwards.
    static TENSOR_SCRATCH: RefCell<Vec<f32>> =
        RefCell::new(Vec::with_capacity(TENSOR_ELEMENTS));
}

fn prepare_pad_tensor_to_ptr(
    rgba: &[u8],
    width: i32,
    height: i32,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    scale: f32,
    dst_ptr: *mut u8,
    dst_capacity: usize,
) -> Result<(), String> {
    if width <= 0 || height <= 0 {
        return Err("invalid_rgba_input".to_string());
    }
    if w <= 0 || h <= 0 {
        return Err("invalid_face_box".to_string());
    }
    if dst_capacity < TENSOR_BYTES {
        return Err(format!(
            "invalid_pad_buffer: capacity {dst_capacity} < required {TENSOR_BYTES}"
        ));
    }
    if dst_ptr.is_null() {
        return Err("invalid_pad_buffer: null direct buffer".to_string());
    }
    TENSOR_SCRATCH.with(|cell| {
        let mut scratch = cell
            .try_borrow_mut()
            .map_err(|_| "pad_scratch_busy".to_string())?;
        scratch.resize(TENSOR_ELEMENTS, 0.0);
        prepare_scale_tensor_into(
            rgba,
            width as usize,
            height as usize,
            x as f64,
            y as f64,
            w as f64,
            h as f64,
            scale as f64,
            INPUT_SIZE,
            scratch.as_mut_slice(),
        )?;
        // Direct ByteBuffer memory has no Rust alignment guarantee; copy the
        // raw little-endian native f32 bytes into it.
        unsafe {
            std::ptr::copy_nonoverlapping(
                scratch.as_ptr() as *const u8,
                dst_ptr,
                TENSOR_BYTES,
            );
        }
        Ok(())
    })
}

/// Fills a caller-supplied direct ByteBuffer with the [1,3,128,128] CHW float32
/// tensor for a face box using the given crop scale. Returns true on success;
/// throws a Java exception on invalid input or buffer.
#[no_mangle]
pub extern "system" fn Java_com_karyamas_absensi_nativescan_NativePad_nativePreparePadTensor<'local>(
    mut env: JNIEnv<'local>,
    _obj: JObject<'local>,
    rgba: JByteArray<'local>,
    width: jint,
    height: jint,
    x: jint,
    y: jint,
    w: jint,
    h: jint,
    scale: jfloat,
    dst: JByteBuffer<'local>,
) -> jboolean {
    let outcome = catch_unwind(AssertUnwindSafe(|| -> Result<(), String> {
        if width <= 0 || height <= 0 {
            return Err("invalid_rgba_input".to_string());
        }
        if w <= 0 || h <= 0 {
            return Err("invalid_face_box".to_string());
        }
        if !(scale as f64).is_finite() || scale <= 0.0 {
            return Err("invalid_face_box".to_string());
        }
        let dst_ptr = env
            .get_direct_buffer_address(&dst)
            .map_err(|_| "invalid_pad_buffer: not a direct ByteBuffer".to_string())?;
        let dst_capacity = env
            .get_direct_buffer_capacity(&dst)
            .map_err(|_| "invalid_pad_buffer: unknown capacity".to_string())?;
        let elements = unsafe {
            env.get_array_elements(&rgba, jni::objects::ReleaseMode::NoCopyBack)
        }
        .map_err(|e| format!("pad_rgba_read_failed: {e}"))?;
        let input = unsafe {
            std::slice::from_raw_parts(elements.as_ptr() as *const u8, elements.len())
        };
        prepare_pad_tensor_to_ptr(
            input,
            width,
            height,
            x,
            y,
            w,
            h,
            scale,
            dst_ptr,
            dst_capacity,
        )
    }));
    match outcome {
        Ok(Ok(())) => JNI_TRUE,
        Ok(Err(message)) => {
            let _ = env.throw_new(exception_class_for(&message), &message);
            JNI_FALSE
        }
        Err(_) => {
            let _ = env.throw_new("java/lang/RuntimeException", "pad_native_panic");
            JNI_FALSE
        }
    }
}

// ---------------------------------------------------------------------------
// Rust-accelerated native scan pipeline (rotation + YuNet preprocessing)
// ---------------------------------------------------------------------------

/// Rotates upright frame RGBA bytes using the same mapping as the Kotlin
/// rotateRGBA(): 90 => dstX = height-1-y, dstY = x; 180 => mirror X & Y;
/// 270 => dstX = y, dstY = width-1-x. Other angles copy the frame unchanged.
pub fn rotate_rgba_into(
    src: &[u8],
    width: usize,
    height: usize,
    degrees: i32,
    dst: &mut [u8],
) -> Result<(), String> {
    if width == 0 || height == 0 {
        return Err("invalid_rgba_input".to_string());
    }
    let needed = width
        .checked_mul(height)
        .and_then(|value| value.checked_mul(4))
        .ok_or_else(|| "invalid_rgba_input".to_string())?;
    if src.len() < needed || dst.len() < needed {
        return Err("invalid_rgba_input".to_string());
    }
    let normalized = ((degrees % 360) + 360) % 360;
    match normalized {
        90 => {
            let dst_width = height;
            for y in 0..height {
                let src_row = y * width * 4;
                let dst_x = height - 1 - y;
                for x in 0..width {
                    let si = src_row + x * 4;
                    let di = (x * dst_width + dst_x) * 4;
                    dst[di..di + 4].copy_from_slice(&src[si..si + 4]);
                }
            }
        }
        180 => {
            let row_bytes = width * 4;
            for y in 0..height {
                let src_row = y * row_bytes;
                let dst_row = (height - 1 - y) * row_bytes;
                for x in 0..width {
                    let si = src_row + x * 4;
                    let di = dst_row + (width - 1 - x) * 4;
                    dst[di..di + 4].copy_from_slice(&src[si..si + 4]);
                }
            }
        }
        270 => {
            let dst_width = height;
            for y in 0..height {
                let src_row = y * width * 4;
                let dst_x = y;
                for x in 0..width {
                    let si = src_row + x * 4;
                    let di = ((width - 1 - x) * dst_width + dst_x) * 4;
                    dst[di..di + 4].copy_from_slice(&src[si..si + 4]);
                }
            }
        }
        _ => {
            dst[..needed].copy_from_slice(&src[..needed]);
        }
    }
    Ok(())
}

/// Builds the YuNet `[1,3,input_size,input_size]` BGR 0..255 float32 CHW tensor
/// with top-left letterbox, matching FaceDetector.preprocess() exactly in f32.
pub fn prepare_yunet_tensor_into(
    rgba: &[u8],
    width: usize,
    height: usize,
    input_size: usize,
    out: &mut [f32],
) -> Result<(), String> {
    const MAX_INPUT_SIZE: usize = 640;
    if width == 0 || height == 0 || input_size == 0 || input_size > MAX_INPUT_SIZE {
        return Err("invalid_rgba_input".to_string());
    }
    let source_bytes = width
        .checked_mul(height)
        .and_then(|value| value.checked_mul(4))
        .ok_or_else(|| "invalid_rgba_input".to_string())?;
    if rgba.len() < source_bytes {
        return Err("invalid_rgba_input".to_string());
    }
    let plane = input_size
        .checked_mul(input_size)
        .ok_or_else(|| "invalid_yunet_input".to_string())?;
    let total = plane
        .checked_mul(3)
        .ok_or_else(|| "invalid_yunet_input".to_string())?;
    if out.len() < total {
        return Err("invalid_yunet_buffer".to_string());
    }
    out[..total].fill(0.0);

    let width_f = width as f32;
    let height_f = height as f32;
    let input_f = input_size as f32;
    let scale = f32::min(input_f / width_f, input_f / height_f);
    let scaled_width = ((width_f * scale).round() as i32).clamp(1, input_size as i32) as usize;
    let scaled_height = ((height_f * scale).round() as i32).clamp(1, input_size as i32) as usize;

    let ratio_x = width_f / scaled_width as f32;
    let ratio_y = height_f / scaled_height as f32;
    let max_x = (width - 1) as f32;
    let max_y = (height - 1) as f32;

    let mut x0s = [0usize; MAX_INPUT_SIZE];
    let mut x1s = [0usize; MAX_INPUT_SIZE];
    let mut x_fracs = [0f32; MAX_INPUT_SIZE];
    for dx in 0..scaled_width {
        let src_x = ((dx as f32 + 0.5f32) * ratio_x - 0.5f32).clamp(0.0f32, max_x);
        let ix0 = src_x as usize;
        let ix1 = if ix0 + 1 < width { ix0 + 1 } else { ix0 };
        x0s[dx] = ix0;
        x1s[dx] = ix1;
        x_fracs[dx] = src_x - ix0 as f32;
    }

    let mut y0s = [0usize; MAX_INPUT_SIZE];
    let mut y1s = [0usize; MAX_INPUT_SIZE];
    let mut y_fracs = [0f32; MAX_INPUT_SIZE];
    for dy in 0..scaled_height {
        let src_y = ((dy as f32 + 0.5f32) * ratio_y - 0.5f32).clamp(0.0f32, max_y);
        let iy0 = src_y as usize;
        let iy1 = if iy0 + 1 < height { iy0 + 1 } else { iy0 };
        y0s[dy] = iy0;
        y1s[dy] = iy1;
        y_fracs[dy] = src_y - iy0 as f32;
    }

    let green_offset = plane;
    let red_offset = plane * 2;
    for dy in 0..scaled_height {
        let fy = y_fracs[dy];
        let fy1 = 1.0f32 - fy;
        let row0 = y0s[dy] * width;
        let row1 = y1s[dy] * width;
        let dst_row = dy * input_size;
        for dx in 0..scaled_width {
            let fx = x_fracs[dx];
            let fx1 = 1.0f32 - fx;
            let p00 = (row0 + x0s[dx]) * 4;
            let p01 = (row0 + x1s[dx]) * 4;
            let p10 = (row1 + x0s[dx]) * 4;
            let p11 = (row1 + x1s[dx]) * 4;

            let w00 = fx1 * fy1;
            let w01 = fx * fy1;
            let w10 = fx1 * fy;
            let w11 = fx * fy;

            let r = (rgba[p00] as f32) * w00
                + (rgba[p01] as f32) * w01
                + (rgba[p10] as f32) * w10
                + (rgba[p11] as f32) * w11;
            let g = (rgba[p00 + 1] as f32) * w00
                + (rgba[p01 + 1] as f32) * w01
                + (rgba[p10 + 1] as f32) * w10
                + (rgba[p11 + 1] as f32) * w11;
            let b = (rgba[p00 + 2] as f32) * w00
                + (rgba[p01 + 2] as f32) * w01
                + (rgba[p10 + 2] as f32) * w10
                + (rgba[p11 + 2] as f32) * w11;

            let dst = dst_row + dx;
            out[dst] = b;
            out[green_offset + dst] = g;
            out[red_offset + dst] = r;
        }
    }
    Ok(())
}

thread_local! {
    static ROTATE_SCRATCH: RefCell<Vec<u8>> = RefCell::new(Vec::new());
    static YUNET_SCRATCH: RefCell<Vec<f32>> = RefCell::new(Vec::with_capacity(3 * 640 * 640));
    static FACE_SCRATCH: RefCell<Vec<f32>> = RefCell::new(Vec::with_capacity(3 * 150 * 150));
}

fn sample_rgb_bilinear(
    rgba: &[u8],
    width: usize,
    crop_x: usize,
    crop_y: usize,
    crop_w: usize,
    crop_h: usize,
    sx: f32,
    sy: f32,
) -> [f32; 3] {
    let max_x = (crop_w - 1) as f32;
    let max_y = (crop_h - 1) as f32;
    let cx = sx.clamp(0.0f32, max_x);
    let cy = sy.clamp(0.0f32, max_y);
    let x0 = cx as usize;
    let y0 = cy as usize;
    let x1 = if x0 + 1 < crop_w { x0 + 1 } else { x0 };
    let y1 = if y0 + 1 < crop_h { y0 + 1 } else { y0 };
    let fx = cx - x0 as f32;
    let fy = cy - y0 as f32;
    let fx1 = 1.0f32 - fx;
    let fy1 = 1.0f32 - fy;
    let p00 = ((crop_y + y0) * width + crop_x + x0) * 4;
    let p01 = ((crop_y + y0) * width + crop_x + x1) * 4;
    let p10 = ((crop_y + y1) * width + crop_x + x0) * 4;
    let p11 = ((crop_y + y1) * width + crop_x + x1) * 4;
    let w00 = fx1 * fy1;
    let w01 = fx * fy1;
    let w10 = fx1 * fy;
    let w11 = fx * fy;
    let mut out = [0f32; 3];
    for c in 0..3 {
        out[c] = (rgba[p00 + c] as f32) * w00
            + (rgba[p01 + c] as f32) * w01
            + (rgba[p10 + c] as f32) * w10
            + (rgba[p11 + c] as f32) * w11;
    }
    out
}

/// Prepares a square face-crop tensor exactly like face-api's
/// `extractFaces -> imageToSquare(canvas, size, true)` path:
/// crop the box (clipped to the frame), scale preserving aspect ratio and
/// center the shorter side with black padding, bilinear sampling.
/// Output is float32 NCHW RGB. When [normalize] is true applies
/// `(rgb - mean_rgb) / 255`; otherwise raw RGB 0..255 (landmark model).
#[allow(clippy::too_many_arguments)]
pub fn prepare_square_face_tensor_into(
    rgba: &[u8],
    width: usize,
    height: usize,
    box_x: i32,
    box_y: i32,
    box_w: i32,
    box_h: i32,
    out_size: usize,
    normalize: bool,
    out: &mut [f32],
) -> Result<(), String> {
    const MEAN_RGB: [f32; 3] = [122.782, 117.001, 104.298];
    if width == 0 || height == 0 || out_size == 0 || box_w <= 0 || box_h <= 0 {
        return Err("invalid_face_crop".to_string());
    }
    let source_bytes = width
        .checked_mul(height)
        .and_then(|value| value.checked_mul(4))
        .ok_or_else(|| "invalid_rgba_input".to_string())?;
    if rgba.len() < source_bytes {
        return Err("invalid_rgba_input".to_string());
    }
    let plane = out_size
        .checked_mul(out_size)
        .ok_or_else(|| "invalid_face_crop".to_string())?;
    let total = plane
        .checked_mul(3)
        .ok_or_else(|| "invalid_face_crop".to_string())?;
    if out.len() < total {
        return Err("invalid_face_buffer".to_string());
    }

    let x0 = (box_x as i64).max(0).min(width as i64) as usize;
    let y0 = (box_y as i64).max(0).min(height as i64) as usize;
    let x1 = ((box_x as i64) + (box_w as i64)).max(0).min(width as i64) as usize;
    let y1 = ((box_y as i64) + (box_h as i64)).max(0).min(height as i64) as usize;
    if x1 <= x0 || y1 <= y0 {
        return Err("crop_outside_frame".to_string());
    }
    let crop_w = x1 - x0;
    let crop_h = y1 - y0;

    let size_f = out_size as f32;
    let scale = size_f / crop_w.max(crop_h) as f32;
    let drawn_w = crop_w as f32 * scale;
    let drawn_h = crop_h as f32 * scale;
    let offset = (drawn_w - drawn_h).abs() / 2.0f32;
    let dx = if drawn_w < drawn_h { offset } else { 0.0f32 };
    let dy = if drawn_h < drawn_w { offset } else { 0.0f32 };

    for oy in 0..out_size {
        let cy = oy as f32 + 0.5f32;
        let inside_y = cy >= dy && cy < dy + drawn_h;
        for ox in 0..out_size {
            let cx = ox as f32 + 0.5f32;
            let inside_x = cx >= dx && cx < dx + drawn_w;
            let rgb = if inside_x && inside_y {
                let u = (cx - dx) / drawn_w;
                let v = (cy - dy) / drawn_h;
                let sx = u * crop_w as f32 - 0.5f32;
                let sy = v * crop_h as f32 - 0.5f32;
                sample_rgb_bilinear(rgba, width, x0, y0, crop_w, crop_h, sx, sy)
            } else {
                [0.0f32; 3]
            };
            let dst = oy * out_size + ox;
            for c in 0..3 {
                out[c * plane + dst] = if normalize {
                    (rgb[c] - MEAN_RGB[c]) / 255.0f32
                } else {
                    rgb[c]
                };
            }
        }
    }
    Ok(())
}

fn prepare_face_tensor_to_ptr(
    rgba: &[u8],
    width: i32,
    height: i32,
    box_x: i32,
    box_y: i32,
    box_w: i32,
    box_h: i32,
    out_size: usize,
    normalize: bool,
    dst_ptr: *mut u8,
    dst_capacity: usize,
) -> Result<(), String> {
    if width <= 0 || height <= 0 {
        return Err("invalid_rgba_input".to_string());
    }
    let source_bytes = (width as usize)
        .checked_mul(height as usize)
        .and_then(|value| value.checked_mul(4))
        .ok_or_else(|| "invalid_rgba_input".to_string())?;
    if rgba.len() < source_bytes {
        return Err("invalid_rgba_input".to_string());
    }
    let elements = out_size
        .checked_mul(out_size)
        .and_then(|value| value.checked_mul(3))
        .ok_or_else(|| "invalid_face_buffer".to_string())?;
    let needed_bytes = elements
        .checked_mul(4)
        .ok_or_else(|| "invalid_face_buffer".to_string())?;
    if dst_capacity < needed_bytes || dst_ptr.is_null() {
        return Err("invalid_face_buffer".to_string());
    }
    FACE_SCRATCH.with(|cell| {
        let mut scratch = cell
            .try_borrow_mut()
            .map_err(|_| "face_scratch_busy".to_string())?;
        scratch.resize(elements, 0.0);
        prepare_square_face_tensor_into(
            rgba,
            width as usize,
            height as usize,
            box_x,
            box_y,
            box_w,
            box_h,
            out_size,
            normalize,
            scratch.as_mut_slice(),
        )?;
        unsafe {
            std::ptr::copy_nonoverlapping(
                scratch.as_ptr() as *const u8,
                dst_ptr,
                needed_bytes,
            );
        }
        Ok(())
    })
}

#[no_mangle]
pub extern "system" fn Java_com_karyamas_absensi_nativescan_NativePad_nativePrepareLandmarkInput<'local>(
    mut env: JNIEnv<'local>,
    _obj: JObject<'local>,
    rgba: JByteArray<'local>,
    width: jint,
    height: jint,
    box_x: jint,
    box_y: jint,
    box_w: jint,
    box_h: jint,
    dst: JByteBuffer<'local>,
) -> jboolean {
    let outcome = catch_unwind(AssertUnwindSafe(|| -> Result<(), String> {
        if width <= 0 || height <= 0 || box_w <= 0 || box_h <= 0 {
            return Err("invalid_face_crop".to_string());
        }
        let source_bytes = (width as usize)
            .checked_mul(height as usize)
            .and_then(|value| value.checked_mul(4))
            .ok_or_else(|| "invalid_rgba_input".to_string())?;
        let src_len = env
            .get_array_length(&rgba)
            .map_err(|e| format!("landmark_rgba_read_failed: {e}"))?;
        if (src_len as usize) < source_bytes {
            return Err("invalid_rgba_input".to_string());
        }
        let dst_ptr = env
            .get_direct_buffer_address(&dst)
            .map_err(|_| "invalid_face_buffer: not a direct ByteBuffer".to_string())?;
        let dst_capacity = env
            .get_direct_buffer_capacity(&dst)
            .map_err(|_| "invalid_face_buffer: unknown capacity".to_string())?;
        let elements = unsafe {
            env.get_array_elements(&rgba, jni::objects::ReleaseMode::NoCopyBack)
        }
        .map_err(|e| format!("landmark_rgba_read_failed: {e}"))?;
        let input =
            unsafe { std::slice::from_raw_parts(elements.as_ptr() as *const u8, elements.len()) };
        prepare_face_tensor_to_ptr(
            input,
            width,
            height,
            box_x,
            box_y,
            box_w,
            box_h,
            112,
            false,
            dst_ptr,
            dst_capacity,
        )
    }));
    match outcome {
        Ok(Ok(())) => JNI_TRUE,
        Ok(Err(message)) => {
            let _ = env.throw_new(exception_class_for(&message), &message);
            JNI_FALSE
        }
        Err(_) => {
            let _ = env.throw_new("java/lang/RuntimeException", "landmark_native_panic");
            JNI_FALSE
        }
    }
}

#[no_mangle]
pub extern "system" fn Java_com_karyamas_absensi_nativescan_NativePad_nativePrepareRecognitionInput<'local>(
    mut env: JNIEnv<'local>,
    _obj: JObject<'local>,
    rgba: JByteArray<'local>,
    width: jint,
    height: jint,
    box_x: jint,
    box_y: jint,
    box_w: jint,
    box_h: jint,
    dst: JByteBuffer<'local>,
) -> jboolean {
    let outcome = catch_unwind(AssertUnwindSafe(|| -> Result<(), String> {
        if width <= 0 || height <= 0 || box_w <= 0 || box_h <= 0 {
            return Err("invalid_face_crop".to_string());
        }
        let source_bytes = (width as usize)
            .checked_mul(height as usize)
            .and_then(|value| value.checked_mul(4))
            .ok_or_else(|| "invalid_rgba_input".to_string())?;
        let src_len = env
            .get_array_length(&rgba)
            .map_err(|e| format!("recognition_rgba_read_failed: {e}"))?;
        if (src_len as usize) < source_bytes {
            return Err("invalid_rgba_input".to_string());
        }
        let dst_ptr = env
            .get_direct_buffer_address(&dst)
            .map_err(|_| "invalid_face_buffer: not a direct ByteBuffer".to_string())?;
        let dst_capacity = env
            .get_direct_buffer_capacity(&dst)
            .map_err(|_| "invalid_face_buffer: unknown capacity".to_string())?;
        let elements = unsafe {
            env.get_array_elements(&rgba, jni::objects::ReleaseMode::NoCopyBack)
        }
        .map_err(|e| format!("recognition_rgba_read_failed: {e}"))?;
        let input =
            unsafe { std::slice::from_raw_parts(elements.as_ptr() as *const u8, elements.len()) };
        prepare_face_tensor_to_ptr(
            input,
            width,
            height,
            box_x,
            box_y,
            box_w,
            box_h,
            150,
            true,
            dst_ptr,
            dst_capacity,
        )
    }));
    match outcome {
        Ok(Ok(())) => JNI_TRUE,
        Ok(Err(message)) => {
            let _ = env.throw_new(exception_class_for(&message), &message);
            JNI_FALSE
        }
        Err(_) => {
            let _ = env.throw_new("java/lang/RuntimeException", "recognition_native_panic");
            JNI_FALSE
        }
    }
}

fn prepare_yunet_input_to_ptr(
    rgba: &[u8],
    width: i32,
    height: i32,
    input_size: i32,
    dst_ptr: *mut u8,
    dst_capacity: usize,
) -> Result<(), String> {
    if width <= 0 || height <= 0 || input_size <= 0 || input_size > 640 {
        return Err("invalid_rgba_input".to_string());
    }
    let source_bytes = (width as usize)
        .checked_mul(height as usize)
        .and_then(|value| value.checked_mul(4))
        .ok_or_else(|| "invalid_rgba_input".to_string())?;
    if rgba.len() < source_bytes {
        return Err("invalid_rgba_input".to_string());
    }
    let size = input_size as usize;
    let elements = size
        .checked_mul(size)
        .and_then(|value| value.checked_mul(3))
        .ok_or_else(|| "invalid_yunet_input".to_string())?;
    let needed_bytes = elements
        .checked_mul(4)
        .ok_or_else(|| "invalid_yunet_buffer".to_string())?;
    if dst_capacity < needed_bytes {
        return Err(format!(
            "invalid_yunet_buffer: capacity {dst_capacity} < required {needed_bytes}"
        ));
    }
    if dst_ptr.is_null() {
        return Err("invalid_yunet_buffer: null direct buffer".to_string());
    }
    YUNET_SCRATCH.with(|cell| {
        let mut scratch = cell
            .try_borrow_mut()
            .map_err(|_| "yunet_scratch_busy".to_string())?;
        scratch.resize(elements, 0.0);
        prepare_yunet_tensor_into(
            rgba,
            width as usize,
            height as usize,
            size,
            scratch.as_mut_slice(),
        )?;
        unsafe {
            std::ptr::copy_nonoverlapping(
                scratch.as_ptr() as *const u8,
                dst_ptr,
                needed_bytes,
            );
        }
        Ok(())
    })
}

#[no_mangle]
pub extern "system" fn Java_com_karyamas_absensi_nativescan_NativePad_nativeRotateRgba<'local>(
    mut env: JNIEnv<'local>,
    _obj: JObject<'local>,
    src: JByteArray<'local>,
    width: jint,
    height: jint,
    degrees: jint,
    dst: JByteArray<'local>,
) -> jboolean {
    let outcome = catch_unwind(AssertUnwindSafe(|| -> Result<(), String> {
        if width <= 0 || height <= 0 {
            return Err("invalid_rgba_input".to_string());
        }
        let w = width as usize;
        let h = height as usize;
        let needed = w
            .checked_mul(h)
            .and_then(|value| value.checked_mul(4))
            .ok_or_else(|| "invalid_rgba_input".to_string())?;
        let src_len = env
            .get_array_length(&src)
            .map_err(|e| format!("rotate_rgba_read_failed: {e}"))?;
        if (src_len as usize) < needed {
            return Err("invalid_rgba_input".to_string());
        }
        let dst_len = env
            .get_array_length(&dst)
            .map_err(|e| format!("rotate_rgba_write_failed: {e}"))?;
        if (dst_len as usize) < needed {
            return Err("invalid_rgba_input".to_string());
        }
        {
            let elements = unsafe {
                env.get_array_elements(&src, jni::objects::ReleaseMode::NoCopyBack)
            }
            .map_err(|e| format!("rotate_rgba_read_failed: {e}"))?;
            if elements.len() < needed {
                return Err("invalid_rgba_input".to_string());
            }
            let input = unsafe {
                std::slice::from_raw_parts(elements.as_ptr() as *const u8, elements.len())
            };
            ROTATE_SCRATCH.with(|cell| -> Result<(), String> {
                let mut scratch = cell
                    .try_borrow_mut()
                    .map_err(|_| "rotate_scratch_busy".to_string())?;
                scratch.resize(needed, 0);
                rotate_rgba_into(input, w, h, degrees, scratch.as_mut_slice())
            })?;
        }
        ROTATE_SCRATCH.with(|cell| -> Result<(), String> {
            let scratch = cell
                .try_borrow()
                .map_err(|_| "rotate_scratch_busy".to_string())?;
            let bytes = unsafe {
                std::slice::from_raw_parts(scratch.as_ptr() as *const jbyte, scratch.len())
            };
            env.set_byte_array_region(&dst, 0, bytes)
                .map_err(|e| format!("rotate_rgba_write_failed: {e}"))
        })
    }));
    match outcome {
        Ok(Ok(())) => JNI_TRUE,
        Ok(Err(message)) => {
            let _ = env.throw_new(exception_class_for(&message), &message);
            JNI_FALSE
        }
        Err(_) => {
            let _ = env.throw_new("java/lang/RuntimeException", "rotate_native_panic");
            JNI_FALSE
        }
    }
}

#[no_mangle]
pub extern "system" fn Java_com_karyamas_absensi_nativescan_NativePad_nativePrepareYunetInput<'local>(
    mut env: JNIEnv<'local>,
    _obj: JObject<'local>,
    rgba: JByteArray<'local>,
    width: jint,
    height: jint,
    input_size: jint,
    dst: JByteBuffer<'local>,
) -> jboolean {
    let outcome = catch_unwind(AssertUnwindSafe(|| -> Result<(), String> {
        if width <= 0 || height <= 0 || input_size <= 0 || input_size > 640 {
            return Err("invalid_rgba_input".to_string());
        }
        let source_bytes = (width as usize)
            .checked_mul(height as usize)
            .and_then(|value| value.checked_mul(4))
            .ok_or_else(|| "invalid_rgba_input".to_string())?;
        let src_len = env
            .get_array_length(&rgba)
            .map_err(|e| format!("yunet_rgba_read_failed: {e}"))?;
        if (src_len as usize) < source_bytes {
            return Err("invalid_rgba_input".to_string());
        }
        let dst_ptr = env
            .get_direct_buffer_address(&dst)
            .map_err(|_| "invalid_yunet_buffer: not a direct ByteBuffer".to_string())?;
        let dst_capacity = env
            .get_direct_buffer_capacity(&dst)
            .map_err(|_| "invalid_yunet_buffer: unknown capacity".to_string())?;
        let elements = unsafe {
            env.get_array_elements(&rgba, jni::objects::ReleaseMode::NoCopyBack)
        }
        .map_err(|e| format!("yunet_rgba_read_failed: {e}"))?;
        let input =
            unsafe { std::slice::from_raw_parts(elements.as_ptr() as *const u8, elements.len()) };
        prepare_yunet_input_to_ptr(input, width, height, input_size, dst_ptr, dst_capacity)
    }));
    match outcome {
        Ok(Ok(())) => JNI_TRUE,
        Ok(Err(message)) => {
            let _ = env.throw_new(exception_class_for(&message), &message);
            JNI_FALSE
        }
        Err(_) => {
            let _ = env.throw_new("java/lang/RuntimeException", "yunet_native_panic");
            JNI_FALSE
        }
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    const EPS: f64 = 1e-6;

    #[test]
    fn js_round_matches_javascript() {
        assert_eq!(js_round(1.4).unwrap(), 1.0);
        assert_eq!(js_round(1.5).unwrap(), 2.0);
        assert_eq!(js_round(-1.5).unwrap(), -1.0);
        assert_eq!(js_round(-1.6).unwrap(), -2.0);
        assert_eq!(js_round(2.5).unwrap(), 3.0);
        assert_eq!(js_round(-2.5).unwrap(), -2.0);
    }

    #[test]
    fn face_crop_rect_matches_reference() {
        // width=100,height=80,x=10,y=20, inc=1.3:
        // size=round(100*1.3)=130, xc=60, yc=60 -> x=y=round(60-65)=-5
        let rect = face_crop_rect(10.0, 20.0, 100.0, 80.0, 1.3).unwrap();
        assert_eq!(rect, CropRect { x: -5, y: -5, size: 130 });
        let rect = face_crop_rect(0.0, 0.0, 48.0, 48.0, 1.7).unwrap();
        assert_eq!(rect, CropRect { x: -17, y: -17, size: 82 });
        assert!(face_crop_rect(0.0, 0.0, 0.0, 10.0, 1.3).is_err());
        assert!(face_crop_rect(0.0, 0.0, 10.0, 10.0, 0.0).is_err());
    }

    #[test]
    fn chw_from_rgba_planes() {
        let rgba = [255u8, 128, 0, 255, 0, 255, 51, 255];
        let chw = chw_from_rgba(&rgba, 2, 1).unwrap();
        assert_eq!(chw.len(), 6);
        assert!((chw[0] - 1.0).abs() < 1e-6);
        assert!((chw[1] - 0.0).abs() < 1e-6);
        assert!((chw[2] - 128.0 / 255.0).abs() < 1e-6);
        assert!((chw[3] - 1.0).abs() < 1e-6);
        assert!((chw[4] - 0.0).abs() < 1e-6);
        assert!((chw[5] - 51.0 / 255.0).abs() < 1e-6);
        assert!(chw_from_rgba(&rgba[..4], 2, 1).is_err());
    }

    #[test]
    fn crop_edge_replicates_outside_frame_not_black() {
        // 2x2 frame: top-left red, top-right green, bottom-left blue, bottom-right white.
        let mut rgba = vec![0u8; 2 * 2 * 4];
        let set = |buf: &mut Vec<u8>, x: usize, y: usize, rgb: [u8; 3]| {
            let i = (y * 2 + x) * 4;
            buf[i] = rgb[0];
            buf[i + 1] = rgb[1];
            buf[i + 2] = rgb[2];
            buf[i + 3] = 255;
        };
        set(&mut rgba, 0, 0, [255, 0, 0]);
        set(&mut rgba, 1, 0, [0, 255, 0]);
        set(&mut rgba, 0, 1, [0, 0, 255]);
        set(&mut rgba, 1, 1, [255, 255, 255]);

        // Crop extends far outside the frame on all sides: every border must
        // replicate the nearest source pixel instead of turning black.
        let rect = face_crop_rect(-2.0, -2.0, 4.0, 4.0, 1.3).unwrap();
        assert!(rect.x < 0 && rect.y < 0);
        let tensor = render_scale_tensor(&rgba, 2, 2, rect, 128).unwrap();
        let plane = 128 * 128;

        // Top-left corner of crop -> frame (0,0) red.
        assert!((tensor[0] - 1.0).abs() < EPS as f32);
        assert!((tensor[plane] - 0.0).abs() < 1e-6);
        assert!((tensor[2 * plane] - 0.0).abs() < 1e-6);

        // Bottom-right corner of crop -> frame (1,1) white.
        let last = plane - 1;
        assert!((tensor[last] - 1.0).abs() < 1e-6);
        assert!((tensor[plane + last] - 1.0).abs() < 1e-6);
        assert!((tensor[2 * plane + last] - 1.0).abs() < 1e-6);
    }

    #[test]
    fn crop_uses_edge_pixels_for_side_padding() {
        // 1x2 frame (width=1, height=2): top red, bottom blue.
        let rgba = [
            255, 0, 0, 255, // (0,0)
            0, 0, 255, 255, // (0,1)
        ];
        // Rect wider than frame, y overlaps full frame: x replicates column 0,
        // y maps top->red and bottom->blue without introducing black.
        let rect = CropRect { x: -4, y: 0, size: 8 };
        let tensor = render_scale_tensor(&rgba, 1, 2, rect, 128).unwrap();
        let plane = 128 * 128;
        // Top row: red; bottom row: blue.
        assert!((tensor[0] - 1.0).abs() < 1e-6);
        assert!((tensor[2 * plane] - 0.0).abs() < 1e-6);
        assert!((tensor[(127) * 128] - 0.0).abs() < 1e-6);
        assert!((tensor[2 * plane + 127 * 128] - 1.0).abs() < 1e-6);
    }

    #[test]
    fn prepare_single_scale_solid_color_and_edge_replication() {
        // Uniform color frame: edge replication and bilinear resize must yield
        // the exact same RGB /255 value in every plane pixel.
        let rgba = vec![10u8, 20, 30, 255].repeat(4 * 4);
        let mut tensor = vec![f32::NAN; TENSOR_ELEMENTS];
        prepare_scale_tensor_into(
            &rgba,
            4,
            4,
            0.0,
            0.0,
            4.0,
            4.0,
            PAD_CROP_SCALE,
            INPUT_SIZE,
            &mut tensor,
        )
        .unwrap();
        assert_eq!(TENSOR_ELEMENTS, 3 * 128 * 128);
        assert_eq!(TENSOR_BYTES, 3 * 128 * 128 * 4);
        let plane = INPUT_SIZE * INPUT_SIZE;
        for i in 0..plane {
            assert!((tensor[i] - 10.0 / 255.0).abs() < 1e-6);
            assert!((tensor[plane + i] - 20.0 / 255.0).abs() < 1e-6);
            assert!((tensor[2 * plane + i] - 30.0 / 255.0).abs() < 1e-6);
        }
    }

    #[test]
    fn prepare_single_scale_matches_legacy_scale_renderer() {
        let width = 40usize;
        let height = 30usize;
        let mut rgba = vec![0u8; width * height * 4];
        for y in 0..height {
            for x in 0..width {
                let i = (y * width + x) * 4;
                rgba[i] = (x * 7) as u8;
                rgba[i + 1] = (y * 9) as u8;
                rgba[i + 2] = ((x + y) * 5) as u8;
                rgba[i + 3] = 255;
            }
        }
        let box_x = 12.0;
        let box_y = 6.0;
        let box_w = 18.0;
        let box_h = 16.0;
        let rect = face_crop_rect(box_x, box_y, box_w, box_h, PAD_CROP_SCALE).unwrap();
        let legacy = render_scale_tensor(&rgba, width, height, rect, INPUT_SIZE).unwrap();
        let mut prepared = vec![0.0f32; TENSOR_ELEMENTS];
        prepare_scale_tensor_into(
            &rgba,
            width,
            height,
            box_x,
            box_y,
            box_w,
            box_h,
            PAD_CROP_SCALE,
            INPUT_SIZE,
            &mut prepared,
        )
        .unwrap();
        assert_eq!(legacy, prepared);
    }

    #[test]
    fn prepare_single_scale_matches_bilinear_reference_pixel() {
        // 2x2 frame; custom crop rect maps known corners. Verify a destination
        // pixel equals the manually evaluated bilinear formula.
        let rgba = [
            0, 0, 0, 255, // (0,0)
            255, 0, 0, 255, // (1,0)
            0, 255, 0, 255, // (0,1)
            255, 255, 0, 255, // (1,1)
        ];
        let rect = CropRect { x: 0, y: 0, size: 2 };
        let legacy = render_scale_tensor(&rgba, 2, 2, rect, 4).unwrap();
        let mut prepared = vec![0.0f32; 3 * 4 * 4];
        prepare_scale_tensor_into(&rgba, 2, 2, 0.0, 0.0, 2.0, 2.0, 1.0, 4, &mut prepared)
            .unwrap();
        assert_eq!(legacy, prepared);
        // For size=2 -> dst=4, sample positions are (-0.25, 0.25, 0.75, 1.25)
        // clamped to [0,1]; top-left is source (0,0) black, bottom-right
        // source (1,1) yellow, and interior samples interpolate.
        assert_eq!(prepared[0], 0.0);
        // (dy=1, dx=0): x clamped to 0, y interpolates black->green at 0.25.
        assert!((prepared[4] - 0.0).abs() < 1e-6);
        assert!((prepared[16 + 4] - 0.25).abs() < 1e-6);
        // (dy=1, dx=1): fx=fy=0.25; red weight = right column = 0.25,
        // green weight = bottom row = 0.25.
        let idx = 4 + 1;
        assert!((prepared[idx] - 0.25).abs() < 1e-6);
        assert!((prepared[16 + idx] - 0.25).abs() < 1e-6);
        assert_eq!(prepared[32 + idx], 0.0);
        let last = 4 * 4 - 1;
        assert_eq!(prepared[last], 1.0);
        assert_eq!(prepared[16 + last], 1.0);
        assert_eq!(prepared[32 + last], 0.0);
    }

    #[test]
    fn prepare_single_scale_rejects_bad_inputs() {
        let rgba = vec![0u8; 8 * 8 * 4];
        let mut tensor = vec![0.0f32; TENSOR_ELEMENTS];
        assert!(prepare_scale_tensor_into(
            &rgba, 8, 8, 0.0, 0.0, 4.0, 4.0, 3.2, INPUT_SIZE, &mut tensor[..10]
        )
        .is_err());
        assert!(prepare_scale_tensor_into(
            &rgba, 8, 8, 0.0, 0.0, 4.0, 4.0, 0.0, INPUT_SIZE, &mut tensor
        )
        .is_err());
        assert!(prepare_scale_tensor_into(
            &rgba[..16], 8, 8, 0.0, 0.0, 4.0, 4.0, 3.2, INPUT_SIZE, &mut tensor
        )
        .is_err());
        assert!(prepare_scale_tensor_into(
            &rgba, 8, 8, -100.0, -100.0, 4.0, 4.0, 3.2, INPUT_SIZE, &mut tensor
        )
        .is_err());
    }

    #[test]
    fn softmax_and_geometric_mean() {
        let p = softmax_real_probability(2.0, 0.0).unwrap();
        assert!((p - (2.0f64.exp() / (2.0f64.exp() + 1.0))).abs() < 1e-12);
        assert_eq!(softmax_real_probability(f64::NAN, 0.0), None);
        assert_eq!(softmax_real_probability(1.0, f64::INFINITY), None);

        let gm = geometric_mean_probability(&[0.9, 0.8, 0.7]).unwrap();
        assert!((gm - (0.9f64 * 0.8 * 0.7f64).cbrt()).abs() < 1e-12);
        assert_eq!(geometric_mean_probability(&[0.9, 0.0, 0.7]), Some(0.0));
        assert_eq!(geometric_mean_probability(&[0.9, -1.0, 0.7]).unwrap(), (0.63f64).sqrt());
        assert_eq!(geometric_mean_probability(&[f64::NAN]), None);
        assert_eq!(geometric_mean_probability(&[]), None);
    }

    #[test]
    fn invalid_inputs_are_rejected() {
        let model_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../public/models/antispoof/AntiSpoofing_bin_1.5_128.onnx");
        let bytes = std::fs::read(&model_path).expect("model file must exist");
        let mut model = PadModel::from_bytes(&bytes).expect("model must load");

        let frame = vec![128u8; 64 * 64 * 4];
        assert!(process_with_model(&mut model, &frame[..10], 64, 64, 0, 0, 48, 48).is_err());
        assert!(process_with_model(&mut model, &frame, 0, 64, 0, 0, 48, 48).is_err());
        assert!(process_with_model(&mut model, &frame, 64, 64, 0, 0, 0, 48).is_err());
        // Box completely outside the frame.
        assert!(process_with_model(&mut model, &frame, 64, 64, -500, 0, 48, 48).is_err());
    }

    #[test]
    fn model_loads_and_infers_real_probabilities() {
        let model_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../public/models/antispoof/AntiSpoofing_bin_1.5_128.onnx");
        let bytes = std::fs::read(&model_path).expect("model file must exist");
        let mut model = PadModel::from_bytes(&bytes).expect("tract must load the ONNX model");

        // 160x120 synthetic RGBA frame with a centered 64x64 box (tests all
        // three scales and edge-replicate free path).
        let width = 160usize;
        let height = 120usize;
        let mut rgba = vec![0u8; width * height * 4];
        for y in 0..height {
            for x in 0..width {
                let i = (y * width + x) * 4;
                rgba[i] = (x % 256) as u8;
                rgba[i + 1] = (y % 256) as u8;
                rgba[i + 2] = ((x + y) % 256) as u8;
                rgba[i + 3] = 255;
            }
        }
        let result = process_with_model(&mut model, &rgba, width, height, 48, 28, 64, 64)
            .expect("inference must succeed");
        println!("model probabilities: {:?}", result);
        for value in result {
            assert!(value.is_finite(), "probability must be finite: {result:?}");
            assert!(
                (0.0..=1.0).contains(&value),
                "probability must be in [0,1]: {result:?}"
            );
        }
        let expected_gm = geometric_mean_probability(&[
            result[0] as f64,
            result[1] as f64,
            result[2] as f64,
        ])
        .unwrap();
        assert!((result[3] as f64 - expected_gm).abs() < 1e-5);
    }

    #[test]
    fn rotates_rgba_like_kotlin_reference() {
        // 2x2 frame with unique red channel = pixel id.
        let mut src = vec![0u8; 2 * 2 * 4];
        for i in 0..4 {
            src[i * 4] = (i + 1) as u8;
            src[i * 4 + 3] = 255;
        }
        let mut out = vec![0u8; src.len()];
        rotate_rgba_into(&src, 2, 2, 90, &mut out).unwrap();
        // 90deg mapping: dst[0]=p10(3), dst[1]=p00(1), dst[2]=p11(4), dst[3]=p01(2).
        assert_eq!(out[0], 3);
        assert_eq!(out[4], 1);
        assert_eq!(out[8], 4);
        assert_eq!(out[12], 2);

        rotate_rgba_into(&src, 2, 2, 180, &mut out).unwrap();
        assert_eq!((out[0], out[4], out[8], out[12]), (4, 3, 2, 1));

        rotate_rgba_into(&src, 2, 2, 270, &mut out).unwrap();
        assert_eq!((out[0], out[4], out[8], out[12]), (2, 4, 1, 3));

        // Non-square 3x2 source: [0,1,2; 3,4,5].
        let mut rect = vec![0u8; 3 * 2 * 4];
        for i in 0..6 {
            rect[i * 4] = i as u8;
            rect[i * 4 + 3] = 255;
        }
        let mut rect_out = vec![0u8; rect.len()];
        rotate_rgba_into(&rect, 3, 2, 90, &mut rect_out).unwrap();
        let reds: Vec<u8> = rect_out.chunks_exact(4).map(|px| px[0]).collect();
        assert_eq!(reds, vec![3, 0, 4, 1, 5, 2]);

        assert!(rotate_rgba_into(&src, 0, 2, 90, &mut out).is_err());
        assert!(rotate_rgba_into(&src, 2, 2, 90, &mut [0u8; 4]).is_err());
    }

    #[test]
    fn yunet_preprocess_letterboxes_bgr_float_f32() {
        // 2x1 RGBA: red, blue. Scaled to 2x1 then letterbox top-left in 2x2
        // (row0 filled, row1 padding black, BGR channel order).
        let rgba = [
            255, 0, 0, 255, // red
            0, 0, 255, 255, // blue
        ];
        let mut out = vec![0f32; 3 * 2 * 2];
        prepare_yunet_tensor_into(&rgba, 2, 1, 2, &mut out).unwrap();
        let plane = 4;
        // B channel: red->0, blue->255, padding row zero.
        assert_eq!(out[0], 0.0);
        assert_eq!(out[1], 255.0);
        assert_eq!(&out[2..4], &[0.0, 0.0]);
        // G channel: all zero
        assert_eq!(&out[plane..plane + 4], &[0.0, 0.0, 0.0, 0.0]);
        // R channel: red->255, blue->0, padding row zero.
        assert_eq!(out[plane * 2], 255.0);
        assert_eq!(out[plane * 2 + 1], 0.0);
        assert_eq!(&out[plane * 2 + 2..plane * 2 + 4], &[0.0, 0.0]);

        assert!(prepare_yunet_tensor_into(&rgba, 0, 1, 2, &mut out).is_err());
        assert!(prepare_yunet_tensor_into(&rgba, 2, 1, 2, &mut [0f32; 4]).is_err());
    }

    #[test]
    fn yunet_preprocess_bilinear_interpolates() {
        // 3x1 grayscale source downscaled to 2x2: horizontal bilinear frac 0.25/0.75.
        let mut rgba = [0u8; 3 * 4];
        for (i, value) in [0u8, 200, 100].into_iter().enumerate() {
            rgba[i * 4] = value;
            rgba[i * 4 + 1] = value;
            rgba[i * 4 + 2] = value;
            rgba[i * 4 + 3] = 255;
        }
        let mut out = vec![0f32; 3 * 2 * 2];
        prepare_yunet_tensor_into(&rgba, 3, 1, 2, &mut out).unwrap();
        // Row0: dx0 = 0*0.75 + 200*0.25 = 50; dx1 = 200*0.25 + 100*0.75 = 125.
        assert!((out[0] - 50.0).abs() < 1e-4, "B0={}", out[0]);
        assert!((out[1] - 125.0).abs() < 1e-4, "B1={}", out[1]);
        assert!((out[4] - 50.0).abs() < 1e-4);
        assert!((out[5] - 125.0).abs() < 1e-4);
        assert!((out[8] - 50.0).abs() < 1e-4);
        assert!((out[9] - 125.0).abs() < 1e-4);
        // Padding row stays zero.
        assert_eq!(&out[2..4], &[0.0, 0.0]);
    }

    #[test]
    fn square_face_tensor_crops_resizes_and_normalizes() {
        // 4x2 frame: left half red, right half blue.
        let width = 4usize;
        let height = 2usize;
        let mut rgba = vec![0u8; width * height * 4];
        for y in 0..height {
            for x in 0..width {
                let i = (y * width + x) * 4;
                if x < 2 {
                    rgba[i] = 200;
                } else {
                    rgba[i + 2] = 100;
                }
                rgba[i + 3] = 255;
            }
        }
        let mut out = vec![0f32; 3 * 4 * 4];
        prepare_square_face_tensor_into(&rgba, width, height, 0, 0, 4, 2, 4, false, &mut out).unwrap();
        let plane = 16usize;
        // Row 0 and row 3 are black padding; rows 1..2 contain the frame.
        assert_eq!(&out[0..4], &[0.0; 4]);
        assert_eq!(&out[12..16], &[0.0; 4]);
        assert_eq!(&out[4..8], &[200.0, 200.0, 0.0, 0.0]);
        assert_eq!(&out[plane + 4..plane + 8], &[0.0; 4]);
        assert_eq!(&out[plane * 2 + 4..plane * 2 + 8], &[0.0, 0.0, 100.0, 100.0]);

        // Normalized recognition-style crop: padded pixel = (0 - mean)/255.
        let mut norm = vec![0f32; 3 * 4 * 4];
        prepare_square_face_tensor_into(&rgba, width, height, 0, 0, 4, 2, 4, true, &mut norm).unwrap();
        assert!((norm[0] - (-122.782f32 / 255.0)).abs() < 1e-4);
        assert!((norm[4] - ((200.0f32 - 122.782f32) / 255.0)).abs() < 1e-4);
        assert!((norm[plane * 2 + 6] - ((100.0f32 - 104.298f32) / 255.0)).abs() < 1e-4);
        assert!(prepare_square_face_tensor_into(&rgba, width, height, 9, 9, 4, 2, 4, false, &mut out).is_err());
    }
}
