package com.karyamas.absensi.terminal

import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.junit.Assert.*
import org.junit.Test

class PluginContractTest {
    @Test fun pluginNameAndMethodContractAreExposed() {
        val clazz = BiometricTerminalPlugin::class.java
        val annotation = clazz.getAnnotation(CapacitorPlugin::class.java)
        assertNotNull("BiometricTerminal plugin must be annotated for Capacitor", annotation)
        assertEquals("BiometricTerminal", annotation!!.name)
        val expected = listOf("getStatus", "configureEndpoint", "getDeviceIdentity", "startCamera", "stopCamera", "syncNow")
        val exposed = clazz.declaredMethods.filter { it.isAnnotationPresent(PluginMethod::class.java) }.map { it.name }.toSet()
        expected.forEach { assertTrue("Missing @PluginMethod $it", exposed.contains(it)) }
    }

    @Test fun cameraPermissionCallbackIsDeclaredForPermissionAlias() {
        val callbacks = BiometricTerminalPlugin::class.java.declaredMethods
            .filter { it.isAnnotationPresent(com.getcapacitor.annotation.PermissionCallback::class.java) }
            .map { it.name }
        assertTrue(callbacks.contains("cameraPermissionCallback"))
    }
}
