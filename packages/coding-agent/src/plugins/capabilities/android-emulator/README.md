# Android Device Hub

Integrates Android CLI, Device Hub, and Compose Preview into MusePi so agents can manage devices, inspect UI layouts, run apps, and preview Jetpack Compose components.

## Key Capabilities

- **Device & Emulator Hub** (`panel.tab.android-emulator`): list devices and AVDs, start/stop emulators, capture screenshots or annotated screens, tap/swipe, run apps, and inspect logcat.
- **Compose Preview** (`panel.tab.android-compose-preview`): render Jetpack Compose `@Preview` functions directly inside the side panel.
- **File Viewer**: opens `.apk` files in `panel.tab.android-emulator`.
- **Bundled Skills**: `android-cli`, `android-device-hub`, `android-emulator`, and `compose-preview`.

## Configuration

`adb`, `emulator`, and `android` are auto-detected from `PATH` and standard Android SDK roots. All fields are optional advanced overrides:

- `adbPath`: explicit path to the `adb` executable.
- `emulatorPath`: explicit path to the `emulator` executable.
- `androidCliPath`: explicit path to the `android` CLI executable.
