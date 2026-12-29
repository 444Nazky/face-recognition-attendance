package com.karyamas.absensi.nativescan

object NativePad {
    init { System.loadLibrary("absensi_pad") }
    external fun nativeInit(modelBytes: ByteArray): Long
    external fun nativeProcess(handle: Long, rgba: ByteArray, width: Int, height: Int, x: Int, y: Int, w: Int, h: Int): FloatArray
    external fun nativeDestroy(handle: Long)
}
