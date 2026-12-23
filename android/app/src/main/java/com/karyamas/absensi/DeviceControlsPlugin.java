package com.karyamas.absensi;

import android.content.Intent;
import android.os.Build;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// Membuka halaman Pengaturan perangkat dan menutup aplikasi dari layar peringatan keamanan.
@CapacitorPlugin(name = "DeviceControls")
public class DeviceControlsPlugin extends Plugin {

    private void launchSettings(PluginCall call, Intent primary, Intent... fallbacks) {
        getActivity().runOnUiThread(() -> {
            Intent[] candidates = new Intent[fallbacks.length + 2];
            candidates[0] = primary;
            for (int i = 0; i < fallbacks.length; i += 1) {
                candidates[i + 1] = fallbacks[i];
            }
            candidates[candidates.length - 1] = new Intent(Settings.ACTION_SETTINGS);
            for (Intent intent : candidates) {
                if (intent == null) continue;
                try {
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    getContext().startActivity(intent);
                    JSObject ret = new JSObject();
                    ret.put("opened", true);
                    call.resolve(ret);
                    return;
                } catch (Exception ignored) {
                    // Coba halaman pengaturan cadangan bila intent utama tidak tersedia.
                }
            }
            call.reject("Tidak dapat membuka Pengaturan perangkat");
        });
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        String type = call.getString("type", "settings");
        if ("time".equals(type)) {
            launchSettings(call, new Intent(Settings.ACTION_DATE_SETTINGS));
        } else if ("mock".equals(type)) {
            launchSettings(
                call,
                new Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS),
                new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)
            );
        } else {
            launchSettings(call, new Intent(Settings.ACTION_SETTINGS));
        }
    }

    @PluginMethod
    public void exitApp(PluginCall call) {
        call.resolve();
        getActivity().runOnUiThread(() -> {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                getActivity().finishAndRemoveTask();
            } else {
                getActivity().finishAffinity();
            }
        });
    }
}
