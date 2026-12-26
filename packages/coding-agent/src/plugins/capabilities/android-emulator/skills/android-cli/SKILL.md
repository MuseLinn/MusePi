---
name: android-cli
description: Use the `android` CLI together with MusePi's `android_emulator` tool to check SDK status, inspect layouts, capture annotated screenshots, run projects, and manage Android virtual devices.
---

# Android CLI

Use `android_emulator` (preferring `android` CLI with graceful fallback to `adb`/`emulator`) for device inspection, execution, and Compose preview workflows.

## Environment probe

Start with `sdk_status` to check whether `android`, `adb`, and `emulator` are available and see discovered AVDs. When a binary is not on PATH, configure `androidCliPath`, `adbPath`, or `emulatorPath` in the plugin settings.

## Key actions

| Goal | Tool action | Notes |
| --- | --- | --- |
| Check tool availability | `sdk_status` | Never throws when a CLI is absent |
| List devices and AVDs | `devices` | Uses `adb devices -l` and `emulator -list-avds` |
| Start / stop emulator | `start` / `stop` | Physical devices return an error on `stop` |
| Capture annotated screen | `annotated_screen` | Uses `android screen capture --annotate`, falls back to plain `screencap` |
| Inspect JSON layout tree | `layout` | Uses `android layout --device`, falls back to `uiautomator` XML |
| Run project from workspace | `run` | Contained to session `cwd`; optional `device`, `activity`, `apks`, `debug` |
| Install APK | `install` | APK path must stay inside the current workspace |
| Read logs | `logcat` | Optional `lines` and `packageName` filter |

## Workflow

1. Call `sdk_status` and `devices` to verify available tooling and target serial.
2. Build or run with `run` (or project build command + `install` + `launch`).
3. Inspect UI structure with `layout` first (fast and text-based), then corroborate with `annotated_screen` or `screenshot` when pixels matter.
4. Check `logcat` after failures instead of blindly retrying.
