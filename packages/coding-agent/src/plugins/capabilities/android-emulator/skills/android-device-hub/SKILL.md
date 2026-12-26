---
name: android-device-hub
description: Manage Android emulators and connected physical devices in the Android Device Hub panel, inspect live screens via `layout` and `annotated_screen`, and interact with `tap`, `swipe`, `key`, and `text`.
---

# Android Device Hub

The **Android Device Hub** panel (`panel.tab.android-emulator`) lets users inspect SDK readiness, start/stop AVDs, view live frames from emulators or physical ADB devices, send touch/key/text input, install APKs, run projects, and inspect layouts or logs.

## Emulators vs physical devices

- **Emulators (`emulator-*`)** can be started, stopped, and operated.
- **Physical devices** (USB or `adb connect`) can be viewed, captured, inspected, and operated, but cannot be stopped via the plugin.

## Screen inspection loop

1. Select an online device from `devices`.
2. Call `layout` (`flat`, `full`, `noIdle`, `pretty`) to read visible text, resource IDs, descriptions, states, and bounds. Falls back to `ui_tree` XML if `android` CLI is unavailable.
3. Call `annotated_screen` when pixels are needed (custom rendering, WebViews, images). Falls back to plain `screenshot` if `android` CLI is unavailable.
4. Act using device-pixel coordinates with `tap` or `swipe`, or send `key`/`text`.
5. Re-capture after actions that change the screen and verify runtime health with `logcat`.
