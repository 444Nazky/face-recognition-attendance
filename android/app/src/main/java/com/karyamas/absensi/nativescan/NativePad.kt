package com.karyamas.absensi.nativescan

import java.nio.ByteBuffer

object NativePad {
    init { System.loadLibrary("absensi_pad") }

    external fun nativeInit(modelBytes: ByteArray): Long
    external fun nativeProcess(handle: Long, rgba: ByteArray, width: Int, height: Int, x: Int, y: Int, w: Int, h: Int): FloatArray
    external fun nativeDestroy(handle: Long)

    /**
     * Rust-accelerated PAD preprocessing: writes the [1, 3, 128, 128] RGB /255
     * CHW float32 tensor into [dst] (direct ByteBuffer, native byte order,
     * capacity >= 3 * 128 * 128 * 4). Square crop centered on the face box uses
     * [scale], edge-replicates outside the frame and bilinear-resizes. Returns
     * true on success; throws on invalid input/buffer. Reuses thread-local
     * scratch memory in native code.
     */
    external fun nativePreparePadTensor(
        rgba: ByteArray,
        width: Int,
        height: Int,
        x: Int,
        y: Int,
        w: Int,
        h: Int,
        scale: Float,
        dst: ByteBuffer,
    ): Boolean

    /**
     * Rust-accelerated frame rotation (RGBA 8-bit). Writes rotated bytes into
     * [dst] with the same mapping as the legacy Kotlin rotateRGBA().
     */
    external fun nativeRotateRgba(
        src: ByteArray,
        width: Int,
        height: Int,
        degrees: Int,
        dst: ByteArray,
    ): Boolean

    /**
     * Rust-accelerated YuNet preprocessing: letterbox bilinear RGBA -> BGR
     * 0..255 float32 CHW written directly into [dst] (direct ByteBuffer,
     * capacity >= 3 * inputSize * inputSize * 4).
     */
    external fun nativePrepareYunetInput(
        rgba: ByteArray,
        width: Int,
        height: Int,
        inputSize: Int,
        dst: ByteBuffer,
    ): Boolean

    /**
     * Rust-accelerated face crop for FaceLandmark68Net: crop box (clipped),
     * center-pad to square, resize bilinear to 112x112 and write float32
     * NCHW RGB 0..255 into [dst] (3 * 112 * 112 floats).
     */
    external fun nativePrepareLandmarkInput(
        rgba: ByteArray,
        width: Int,
        height: Int,
        boxX: Int,
        boxY: Int,
        boxW: Int,
        boxH: Int,
        dst: ByteBuffer,
    ): Boolean

    /**
     * Rust-accelerated aligned face crop for FaceRecognitionNet: crop box
     * (clipped), center-pad to square, resize bilinear to 150x150 and write
     * float32 NCHW RGB normalized `(pixel - mean) / 255` into [dst]
     * (3 * 150 * 150 floats).
     */
    external fun nativePrepareRecognitionInput(
        rgba: ByteArray,
        width: Int,
        height: Int,
        boxX: Int,
        boxY: Int,
        boxW: Int,
        boxH: Int,
        dst: ByteBuffer,
    ): Boolean
}
