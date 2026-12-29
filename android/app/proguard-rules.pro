# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile

# ONNX Runtime Android: kode native-nya melakukan FindClass/GetMethodID
# berdasarkan nama kelas Java ai.onnxruntime.*. Tanpa keep ini R8
# meng-rename/strip kelas tersebut dan OrtSession.run() abort dengan
# "JNI DETECTED ERROR IN APPLICATION: java_class == null in call to
# GetMethodID from OrtSession.run(...)" saat scan wajah pertama.
-keep class ai.onnxruntime.** { *; }
-dontwarn ai.onnxruntime.**

# Kelas ini dipanggil dari native (libabsensi_pad.so) via nama metode JNI;
# jangan biarkan R8 meng-rename class/method-nya.
-keep class com.karyamas.absensi.nativescan.NativePad { *; }
-keepclassmembers class * {
    native <methods>;
}
