package com.karyamas.absensi;

import android.content.ContentResolver;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// Membaca apakah tanggal/waktu perangkat diatur otomatis.
// Absensi ditolak bila pengguna mematikan waktu otomatis lalu mengubah jam manual.
@CapacitorPlugin(name = "TimeSettings")
public class TimeSettingsPlugin extends Plugin {

    @PluginMethod
    public void getAutoTime(PluginCall call) {
        ContentResolver resolver = getContext().getContentResolver();
        boolean autoTime = Settings.Global.getInt(resolver, Settings.Global.AUTO_TIME, 1) == 1;
        boolean autoTimeZone = Settings.Global.getInt(resolver, Settings.Global.AUTO_TIME_ZONE, 1) == 1;
        JSObject result = new JSObject();
        result.put("autoTime", autoTime);
        result.put("autoTimeZone", autoTimeZone);
        call.resolve(result);
    }
}
