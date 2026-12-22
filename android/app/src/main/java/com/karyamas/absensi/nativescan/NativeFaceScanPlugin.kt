package com.karyamas.absensi.nativescan

import android.app.Activity
import android.content.Intent
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin

@CapacitorPlugin(name = "NativeFaceScan")
class NativeFaceScanPlugin : Plugin() {

    override fun load() {
        super.load()
        // Prewarm model PAD (Rust) + detektor YuNet saat aplikasi dibuka agar
        // scan pertama tidak menunggu inisialisasi model.
        NativeScanRuntime.prewarm(context)
    }

    @PluginMethod
    fun scan(call: PluginCall) {
        val hostActivity = activity
        if (hostActivity == null) {
            call.reject("Activity tidak tersedia")
            return
        }
        val intent = Intent(hostActivity, NativeScanActivity::class.java)
        startActivityForResult(call, intent, "scanResult")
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
