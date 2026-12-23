package com.karyamas.absensi;

import android.content.ContentResolver;
import android.content.Context;
import android.location.Location;
import android.location.LocationManager;
import android.os.Build;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// Deteksi fake GPS: lokasi dari mock provider atau flag mock_location aktif.
@CapacitorPlugin(name = "LocationSecurity")
public class LocationSecurityPlugin extends Plugin {

    private boolean isMockLocation(Location location) {
        if (location == null) return false;
        try {
            if (Build.VERSION.SDK_INT >= 31) return location.isMock();
            return location.isFromMockProvider();
        } catch (Throwable ignored) {
            return false;
        }
    }

    @PluginMethod
    public void check(PluginCall call) {
        boolean mock = false;
        String provider = "";
        try {
            Context ctx = getContext();
            LocationManager lm = (LocationManager) ctx.getSystemService(Context.LOCATION_SERVICE);
            if (lm != null) {
                for (String name : lm.getProviders(true)) {
                    try {
                        Location loc = lm.getLastKnownLocation(name);
                        if (isMockLocation(loc)) {
                            mock = true;
                            provider = name;
                            break;
                        }
                        if (name != null && name.toLowerCase().contains("mock")) {
                            mock = true;
                            provider = name;
                            break;
                        }
                    } catch (SecurityException ignored) {
                        // Izin lokasi belum diberikan untuk provider ini.
                    }
                }
            }
            try {
                ContentResolver resolver = ctx.getContentResolver();
                int allowMock = Settings.Secure.getInt(resolver, "mock_location", 0);
                if (allowMock != 0) {
                    mock = true;
                    if (provider.isEmpty()) provider = "mock_location_setting";
                }
            } catch (Throwable ignored) {
                // Setting tidak tersedia pada ROM tertentu.
            }
        } catch (Throwable ignored) {
            // Biarkan plugin mengembalikan false bila layanan lokasi bermasalah.
        }
        JSObject ret = new JSObject();
        ret.put("mock", mock);
        ret.put("provider", provider);
        call.resolve(ret);
    }
}
