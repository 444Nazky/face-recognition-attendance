package com.karyamas.absensi;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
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
import java.util.LinkedHashSet;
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
    private final Handler locationHandler = new Handler(Looper.getMainLooper());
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

    private static class LocationRequestState {
        final PluginCall call;
        final LocationManager manager;
        LocationListener listener;
        Runnable timeoutRunnable;
        Location best;
        boolean finished;

        LocationRequestState(PluginCall call, LocationManager manager) {
            this.call = call;
            this.manager = manager;
        }
    }

    private boolean isLocationServiceEnabled(Context ctx, LocationManager lm) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) return lm.isLocationEnabled();
            int mode = android.provider.Settings.Secure.getInt(ctx.getContentResolver(), android.provider.Settings.Secure.LOCATION_MODE, 0);
            return mode != 0;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private long ageMsOf(Location location) {
        try {
            long age = (SystemClock.elapsedRealtimeNanos() - location.getElapsedRealtimeNanos()) / 1_000_000L;
            return Math.max(0L, age);
        } catch (Throwable ignored) {
            return Long.MAX_VALUE / 4;
        }
    }

    private JSObject buildLocationResult(Location location) {
        JSObject ret = new JSObject();
        ret.put("latitude", location.getLatitude());
        ret.put("longitude", location.getLongitude());
        ret.put("accuracy", location.hasAccuracy() ? location.getAccuracy() : null);
        ret.put("altitude", location.hasAltitude() ? location.getAltitude() : null);
        long timestamp = System.currentTimeMillis() - ageMsOf(location);
        ret.put("timestamp", timestamp);
        ret.put("provider", location.getProvider() == null ? "" : location.getProvider());
        ret.put("isMock", isMockLocation(location));
        return ret;
    }

    private void finishLocationRequest(LocationRequestState state, Location location) {
        synchronized (state) {
            if (state.finished) return;
            state.finished = true;
        }
        if (state.timeoutRunnable != null) locationHandler.removeCallbacks(state.timeoutRunnable);
        if (state.listener != null) {
            try {
                state.manager.removeUpdates(state.listener);
            } catch (Throwable ignored) {
                // abaikan
            }
        }
        if (location == null) {
            state.call.reject("Lokasi tidak terdeteksi", "LOCATION_UNAVAILABLE");
        } else {
            state.call.resolve(buildLocationResult(location));
        }
    }

    // Ambil lokasi dari semua provider (network/gps) seperti G-Trip: jangan
    // menunggu GPS high-accuracy saja karena di dalam ruangan GPS sering null
    // padahal fix network/fused sudah tersedia.
    @PluginMethod
    public void getCurrentLocation(PluginCall call) {
        Context ctx = getContext();
        if (!hasLocationPermission(ctx)) {
            call.reject("Izin lokasi belum diberikan", "NO_PERMISSION");
            return;
        }
        LocationManager lm = (LocationManager) ctx.getSystemService(Context.LOCATION_SERVICE);
        if (lm == null || !isLocationServiceEnabled(ctx, lm)) {
            call.reject("GPS/lokasi perangkat tidak aktif", "LOCATION_DISABLED");
            return;
        }
        Integer requested = call.getInt("timeoutMs");
        long timeoutMs = Math.max(1500L, Math.min(20000L, requested == null ? 6000L : requested.longValue()));

        locationHandler.post(() -> {
            try {
                LocationRequestState state = new LocationRequestState(call, lm);
                Set<String> providers = new LinkedHashSet<>();
                try {
                    for (String name : lm.getProviders(true)) {
                        if (name != null && !LocationManager.PASSIVE_PROVIDER.equals(name)) providers.add(name);
                    }
                } catch (Throwable ignored) {
                    // daftar provider aktif tidak tersedia
                }
                for (String name : new String[] { LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER, "fused" }) {
                    try {
                        if (lm.isProviderEnabled(name)) providers.add(name);
                    } catch (Throwable ignored) {
                        // provider ini tidak tersedia
                    }
                }

                Location fresh = null;
                long freshAge = Long.MAX_VALUE;
                for (String provider : providers) {
                    try {
                        Location last = lm.getLastKnownLocation(provider);
                        if (last == null) continue;
                        if (last.hasAccuracy() && last.getAccuracy() > 200f) continue;
                        long age = ageMsOf(last);
                        if (age < freshAge) {
                            fresh = last;
                            freshAge = age;
                        }
                    } catch (Throwable ignored) {
                        // izin/provider tidak dapat dibaca
                    }
                }
                if (fresh != null && freshAge <= 15000L) {
                    finishLocationRequest(state, fresh);
                    return;
                }
                if (fresh != null) state.best = fresh;

                state.listener = new LocationListener() {
                    @Override
                    public void onLocationChanged(Location location) {
                        if (location == null) return;
                        state.best = location;
                        if (!location.hasAccuracy() || location.getAccuracy() <= 100f) {
                            finishLocationRequest(state, location);
                        }
                    }
                    @Override
                    public void onStatusChanged(String provider, int status, Bundle extras) {}
                    @Override
                    public void onProviderEnabled(String provider) {}
                    @Override
                    public void onProviderDisabled(String provider) {}
                };

                boolean registered = false;
                for (String provider : providers) {
                    try {
                        lm.requestLocationUpdates(provider, 0L, 0f, state.listener, Looper.getMainLooper());
                        registered = true;
                    } catch (Throwable ignored) {
                        // provider ini tidak dapat didengarkan
                    }
                }
                if (!registered) {
                    finishLocationRequest(state, state.best);
                    return;
                }
                state.timeoutRunnable = () -> finishLocationRequest(state, state.best);
                locationHandler.postDelayed(state.timeoutRunnable, timeoutMs);
            } catch (Throwable err) {
                call.reject(err.getMessage() == null ? "Gagal membaca lokasi" : err.getMessage(), "LOCATION_FAILED");
            }
        });
    }
}
