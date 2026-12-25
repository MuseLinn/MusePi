# MusePi mobile R8 / ProGuard keep rules.

# Preserve stack trace line numbers for crash diagnostics.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

# Keep all app classes, activities, and native Capacitor plugins.
-keep class com.musepi.mobile.** { *; }

# Keep Capacitor Plugin subclasses and reflective plugin/method annotations.
-keep class * extends com.getcapacitor.Plugin { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keepclassmembers class * {
    @com.getcapacitor.PluginMethod public *;
    @com.getcapacitor.annotation.PermissionCallback public *;
    @com.getcapacitor.annotation.ActivityCallback public *;
    @android.webkit.JavascriptInterface public *;
}
