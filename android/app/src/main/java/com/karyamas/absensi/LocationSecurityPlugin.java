package com.karyamas.absensi;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Looper;
import android.os.SystemClock;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.Set;

// Deteksi fake GPS: perbarui status hanya dari fix lokasi mock yang masih segar,
// sehingga peringatan hilang otomatis begitu aplikasi fake GPS dimatikan.
@CapacitorPlugin(
    name = "LocationSecurity",
    permissions = {
        @Permission(
            alias = "location",
            strings = { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION }
        )
    }
)
public class LocationSecurityPlugin extends Plugin {

    private static final long FRESH_MOCK_MS = 3000L;
    private static final long UPDATE_INTERVAL_MS = 1000L;
    private final Object listenLock = new Object();
    private final Set<String> listenedProviders = new HashSet<>();
    private LocationListener mockListener = null;
    private volatile long lastMockFixAt = 0L;
    private volatile String lastMockProvider = "";

    private boolean isMockLocation(Location location) {
        if (location == null) return false;
        try {
            if (Build.VERSION.SDK_INT >= 31) return location.isMock();
            return location.isFromMockProvider();
        } catch (Throwable ignored) {
            return false;
        }
    }

    private boolean hasLocationPermission(Context ctx) {
        boolean fine = ctx.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        boolean coarse = ctx.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        return fine || coarse;
    }

    private void ensureLocationUpdates(Context ctx, LocationManager lm) {
        if (lm == null || !hasLocationPermission(ctx)) return;
        synchronized (listenLock) {
            if (mockListener == null) {
                mockListener = location -> {
                    if (isMockLocation(location)) {
                        lastMockFixAt = SystemClock.elapsedRealtime();
                        lastMockProvider = location.getProvider() == null ? "" : location.getProvider();
                    }
                };
            }
            Set<String> providers = new HashSet<>();
            try {
                providers.addAll(lm.getAllProviders());
            } catch (Throwable ignored) {
                // daftar provider tidak tersedia
            }
            try {
                providers.addAll(lm.getProviders(true));
            } catch (Throwable ignored) {
                // daftar provider aktif tidak tersedia
            }
            for (String name : providers) {
                if (name == null || listenedProviders.contains(name)) continue;
                try {
                    lm.requestLocationUpdates(name, UPDATE_INTERVAL_MS, 0f, mockListener, Looper.getMainLooper());
                    listenedProviders.add(name);
                } catch (Throwable ignored) {
                    // provider ini tidak bisa didengarkan
                }
            }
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
                ensureLocationUpdates(ctx, lm);
                long now = SystemClock.elapsedRealtime();
                long freshestMockAt = lastMockFixAt;
                Set<String> names = new HashSet<>();
                try {
                    names.addAll(lm.getAllProviders());
                } catch (Throwable ignored) {
                    // abaikan
                }
                try {
                    names.addAll(lm.getProviders(true));
                } catch (Throwable ignored) {
                    // abaikan
                }
                for (String name : names) {
                    try {
                        Location loc = lm.getLastKnownLocation(name);
                        if (!isMockLocation(loc)) continue;
                        long ageMs = (SystemClock.elapsedRealtimeNanos() - loc.getElapsedRealtimeNanos()) / 1_000_000L;
                        long fixedAt = now - Math.max(0L, ageMs);
                        if (fixedAt > freshestMockAt) {
                            freshestMockAt = fixedAt;
                            provider = name == null ? "" : name;
                        }
                    } catch (Throwable ignored) {
                        // izin lokasi belum ada untuk provider ini
                    }
                }
                if (freshestMockAt > lastMockFixAt) {
                    lastMockFixAt = freshestMockAt;
                    if (provider.isEmpty()) provider = lastMockProvider;
                }
                if (now - lastMockFixAt <= FRESH_MOCK_MS) {
                    mock = true;
                    if (provider.isEmpty()) provider = lastMockProvider;
                    if (provider.isEmpty()) provider = "mock_location";
                }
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
