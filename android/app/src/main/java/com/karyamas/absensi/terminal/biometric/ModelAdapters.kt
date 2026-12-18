package com.karyamas.absensi.terminal.biometric

import android.graphics.Bitmap

data class FaceFrame(val bitmap: Bitmap?, val timestampMs: Long, val rotationDegrees: Int = 0)
data class DetectionBox(val x: Float, val y: Float, val width: Float, val height: Float)
data class FaceDetection(
    val box: DetectionBox,
    val score: Float,
    val landmarks: List<Pair<Float, Float>> = emptyList(),
)
data class TemplateVector(val templateVersion: Int, val modelId: String, val vector: FloatArray)
data class EmployeeTemplate(
    val employeeId: String,
    val name: String,
    val department: String,
    val templateVersion: Int,
    val modelId: String,
    val embeddings: List<FloatArray>,
)

data class PadResult(
    val available: Boolean,
    val realProbability: Float? = null,
    val reason: String = "",
)

interface FaceDetectorAdapter {
    val modelId: String
    fun load(): Unit
    fun detect(frame: FaceFrame): FaceDetection?
}

interface EmbeddingAdapter {
    val modelId: String
    val dimension: Int
    fun load(): Unit
    fun embed(frame: FaceFrame, detection: FaceDetection): FloatArray?
}

interface PassivePadAdapter {
    val modelId: String
    fun load(): Unit
    fun check(frame: FaceFrame, detection: FaceDetection): PadResult
}
