package com.karyamas.absensi.terminal

import android.Manifest
import androidx.lifecycle.LifecycleOwner
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import com.karyamas.absensi.terminal.biometric.PipelineOutcome
import org.json.JSONObject

@CapacitorPlugin(
    name = "BiometricTerminal",
    permissions = [Permission(alias = "camera", strings = [Manifest.permission.CAMERA])]
)
class BiometricTerminalPlugin : Plugin() {
    private lateinit var runtime: TerminalRuntime
    private val lifecycleController = CameraLifecycleController()
    private var cameraService: TerminalCameraService? = null
    private var framesProcessed: Int = 0

    override fun load() {
        runtime = TerminalRuntime(context)
    }

    @PluginMethod
    fun getStatus(call: PluginCall) {
        try {
            val raw = runtime.statusJson()
            raw.put("cameraLifecycle", lifecycleController.state.name)
            raw.put("cameraError", lifecycleController.lastError ?: JSONObject.NULL)
            raw.put("framesProcessed", framesProcessed)
            raw.put("gpuOrNnapiRequired", false)
            raw.put("xnnpackBaseline", true)
            call.resolve(JSObject(raw.toString()))
        } catch (err: Throwable) {
            call.reject(err.message ?: "status_failed")
        }
    }

    @PluginMethod
    fun configureEndpoint(call: PluginCall) {
        val endpoint = call.getString("endpoint")?.trim().orEmpty()
        if (endpoint.isBlank()) { call.reject("endpoint_required"); return }
        DeviceIdentity(context).setEndpoint(endpoint)
        call.resolve(JSObject().put("endpoint", endpoint))
    }

    @PluginMethod
    fun getDeviceIdentity(call: PluginCall) {
        try {
            val id = DeviceIdentity(context)
            val out = JSObject()
            out.put("deviceId", id.getOrCreateDeviceId())
            out.put("publicKeyBase64Der", id.publicKeyBase64Der())
            out.put("endpointConfigured", id.endpoint().isNotBlank())
            call.resolve(out)
        } catch (err: Throwable) { call.reject(err.message ?: "identity_failed") }
    }

    @PluginMethod
    fun startCamera(call: PluginCall) {
        if (getPermissionState("camera") != PermissionState.GRANTED) {
            requestPermissionForAlias("camera", call, "cameraPermissionCallback")
            return
        }
        startCameraInternal(call)
    }

    @PermissionCallback
    private fun cameraPermissionCallback(call: PluginCall) {
        if (getPermissionState("camera") == PermissionState.GRANTED) startCameraInternal(call)
        else {
            lifecycleController.onPermissionDenied()
            call.reject("camera_permission_denied")
        }
    }

    private fun startCameraInternal(call: PluginCall) {
        val act = activity
        if (act == null || act !is LifecycleOwner) { call.reject("activity_not_lifecycle_owner"); return }
        if (!lifecycleController.canStart()) {
            val out = JSObject(); out.put("cameraLifecycle", lifecycleController.state.name)
            call.resolve(out); return
        }
        lifecycleController.requestStart()
        lifecycleController.onPermissionGranted()
        framesProcessed = 0
        val service = TerminalCameraService(
            context = act,
            lifecycleOwner = act,
            controller = lifecycleController,
            onFrame = { bitmap, ts ->
                try {
                    framesProcessed += 1
                    val outcome = runtime.processFrame(bitmap, ts)
                    val event = JSObject()
                    event.put("status", outcome.javaClass.simpleName)
                    event.put("framesProcessed", framesProcessed)
                    event.put("timestampMs", ts)
                    event.put("cameraLifecycle", lifecycleController.state.name)
                    when (outcome) {
                        is PipelineOutcome.Identified -> { event.put("employeeId", outcome.employeeId); event.put("matchScore", outcome.match.top1) }
                        is PipelineOutcome.NotReady -> event.put("reason", outcome.reason)
                        is PipelineOutcome.EmbeddingFailed -> event.put("reason", outcome.reason)
                        is PipelineOutcome.SpoofRejected -> event.put("padProbability", outcome.pad.realProbability)
                        is PipelineOutcome.DisabledByFeatureFlag -> event.put("reason", "biometric_identification_disabled_feature_flag")
                        else -> {}
                    }
                    notifyListeners("frameProcessed", event)
                } finally {
                    if (!bitmap.isRecycled) bitmap.recycle()
                }
            },
            onState = { state ->
                notifyListeners("cameraState", JSObject().put("state", state).put("error", lifecycleController.lastError ?: JSONObject.NULL))
            },
        )
        cameraService = service
        service.start()
        val out = JSObject()
        out.put("cameraLifecycle", lifecycleController.state.name)
        out.put("note", "CameraX bound on main thread; frame analysis emits privacy-safe frameProcessed events")
        call.resolve(out)
    }

    @PluginMethod
    fun stopCamera(call: PluginCall) {
        cameraService?.stop()
        cameraService = null
        val out = JSObject()
        out.put("cameraLifecycle", lifecycleController.state.name)
        call.resolve(out)
    }

    @PluginMethod
    fun syncNow(call: PluginCall) {
        try {
            TerminalSyncScheduler.schedulePeriodic(context)
            TerminalSyncScheduler.enqueueImmediate(context)
            call.resolve(JSObject().put("queued", true))
        } catch (err: Throwable) { call.reject(err.message ?: "sync_enqueue_failed") }
    }

    override fun handleOnDestroy() {
        cameraService?.stop()
        cameraService = null
        super.handleOnDestroy()
    }
}
