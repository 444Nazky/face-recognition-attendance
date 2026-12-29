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
}
