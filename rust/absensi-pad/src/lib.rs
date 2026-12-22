//! Native passive anti-spoofing (PAD) preprocessing + ONNX inference.
//!
//! Model: `AntiSpoofing_bin_1.5_128.onnx` (input [1,3,128,128] RGB /255,
//! output [1,2] logits, index 0 = real). Preprocessing mirrors
//! `src/lib/antiSpoof.js` and `src/lib/antiSpoofWorker.js`:
//! centered square crop around the face box with scales [1.3, 1.7, 1.9],
//! edge-replicated outside the camera frame, resized to 128x128 RGB CHW,
//! softmax per scale, then geometric mean of the real probabilities.

use std::collections::HashMap;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use jni::objects::{JByteArray, JFloatArray, JObject};
use jni::sys::{jint, jlong};
use jni::JNIEnv;
use tract_onnx::prelude::*;

pub const INPUT_SIZE: usize = 128;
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

/// Crop + edge-replicate + bilinear resize to `dst_size x dst_size` RGB CHW.
/// Operates directly on the source buffer (no large intermediate crop).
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
    let win = CropWindow::new(rect, frame_width, frame_height)?;
    let plane = dst_size
        .checked_mul(dst_size)
        .ok_or_else(|| "invalid_input_size".to_string())?;
    let mut chw = vec![0.0f32; plane * 3];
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
    Ok(chw)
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
}
