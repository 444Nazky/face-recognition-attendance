package com.karyamas.absensi.nativescan

import android.app.Activity
import android.content.Intent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONObject

@CapacitorPlugin(name = "NativeFaceScan")
class NativeFaceScanPlugin : Plugin() {

    companion object {
        @Volatile
        private var instance: NativeFaceScanPlugin? = null

        @Volatile
        private var activeScanner: java.lang.ref.WeakReference<NativeScanActivity>? = null

        fun emitScanResult(payload: JSObject) {
            instance?.notifyListeners("scanResult", payload)
        }

        fun attachScanner(activity: NativeScanActivity?) {
            activeScanner = if (activity == null) null else java.lang.ref.WeakReference(activity)
        }

        fun dispatchDecision(decision: JSONObject): Boolean {
            val scanner = activeScanner?.get() ?: return false
            scanner.dispatchDecisionFromPlugin(decision)
            return true
        }
    }

    override fun load() {
        super.load()
        instance = this
        // Prewarm model PAD (Rust) + detektor YuNet saat aplikasi dibuka agar
        // scan pertama tidak menunggu inisialisasi model.
        NativeScanRuntime.prewarm(context)
    }

    @PluginMethod
    fun scan(call: PluginCall) {
        instance = this
        val hostActivity = activity
        if (hostActivity == null) {
            call.reject("Activity tidak tersedia")
            return
        }
        val intent = Intent(hostActivity, NativeScanActivity::class.java)
        intent.putExtra(NativeScanActivity.EXTRA_LOOPING, call.getBoolean("looping", true))
        intent.putExtra(NativeScanActivity.EXTRA_COOLDOWN_SEC, call.getInt("cooldownSec", 3))
        startActivityForResult(call, intent, "scanResult")
    }

    @PluginMethod
    fun submitDecision(call: PluginCall) {
        val decision = JSONObject()
        decision.put("status", call.getString("status") ?: "")
        decision.put("kind", call.getString("kind") ?: "")
        decision.put("title", call.getString("title") ?: "")
        decision.put("subtitle", call.getString("subtitle") ?: "")
        for (key in listOf("toastTitle", "toastSubtitle")) {
            val value = call.getString(key)
            if (!value.isNullOrEmpty()) decision.put(key, value)
        }
        val user = call.getObject("user")
        if (user != null) decision.put("user", user)
        val accepted = dispatchDecision(decision)
        val ret = JSObject()
        ret.put("accepted", accepted)
        call.resolve(ret)
    }

    @ActivityCallback
    fun scanResult(call: PluginCall, result: ActivityResult) {
        try {
            val data = result.data
            if (result.resultCode != Activity.RESULT_OK || data == null) {
                call.reject("Pemindaian wajah gagal")
                return
            }

            val status = data.getStringExtra(NativeScanActivity.EXTRA_STATUS) ?: "error"
            val message = data.getStringExtra(NativeScanActivity.EXTRA_MESSAGE) ?: ""
            val images = data.getStringArrayListExtra(NativeScanActivity.EXTRA_IMAGES) ?: arrayListOf()

            val jsImages = JSArray()
            for (image in images) {
                jsImages.put(image)
            }

            val ret = JSObject()
            ret.put("status", status)
            ret.put("message", message)
            ret.put("images", jsImages)
            call.resolve(ret)
        } catch (err: Throwable) {
            val message = err.message ?: "Pemindaian wajah gagal"
            if (err is Exception) {
                call.reject(message, err)
            } else {
                call.reject(message)
            }
        }
    }
}
