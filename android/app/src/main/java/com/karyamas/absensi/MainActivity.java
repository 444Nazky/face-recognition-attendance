package com.karyamas.absensi;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import com.karyamas.absensi.nativescan.NativeFaceScanPlugin;
import com.karyamas.absensi.terminal.BiometricTerminalPlugin;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(ScreenBrightnessPlugin.class);
        registerPlugin(TimeSettingsPlugin.class);
        registerPlugin(ApkUpdaterPlugin.class);
        registerPlugin(BiometricTerminalPlugin.class);
        registerPlugin(NativeFaceScanPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        com.karyamas.absensi.nativescan.NativeScanRuntime.INSTANCE.prewarm(getApplicationContext());
    }
}
