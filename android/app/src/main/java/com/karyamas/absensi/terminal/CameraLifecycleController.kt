package com.karyamas.absensi.terminal

enum class CameraLifecycleState { IDLE, PERMISSION_REQUIRED, PERMISSION_DENIED, STARTING, RUNNING, STOPPED, ERROR }

class CameraLifecycleController {
    @Volatile
    var state: CameraLifecycleState = CameraLifecycleState.IDLE
        private set
    @Volatile
    var lastError: String? = null
        private set

    fun requestStart() {
        state = CameraLifecycleState.PERMISSION_REQUIRED
        lastError = null
    }

    fun onPermissionDenied(reason: String = "camera_permission_denied") {
        state = CameraLifecycleState.PERMISSION_DENIED
        lastError = reason
    }

    fun onPermissionGranted() {
        if (state == CameraLifecycleState.RUNNING || state == CameraLifecycleState.STARTING) return
        state = CameraLifecycleState.STARTING
        lastError = null
    }

    fun onBound() {
        if (state == CameraLifecycleState.STARTING) state = CameraLifecycleState.RUNNING
    }

    fun onError(message: String) {
        state = CameraLifecycleState.ERROR
        lastError = message
    }

    fun onStop() {
        state = CameraLifecycleState.STOPPED
    }

    fun canStart(): Boolean = state != CameraLifecycleState.STARTING && state != CameraLifecycleState.RUNNING
}
