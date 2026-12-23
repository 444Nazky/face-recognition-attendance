package com.karyamas.absensi;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import com.karyamas.absensi.terminal.BiometricTerminalPlugin;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(ScreenBrightnessPlugin.class);
        registerPlugin(TimeSettingsPlugin.class);
        registerPlugin(LocationSecurityPlugin.class);
        registerPlugin(ApkUpdaterPlugin.class);
        registerPlugin(DeviceControlsPlugin.class);
        registerPlugin(BiometricTerminalPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
