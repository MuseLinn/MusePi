# Local Linux Runtime Integration

MusePi's mobile, tablet, and HarmonyOS PC clients can connect directly to an on-device Linux daemon over `127.0.0.1` loopback without manual host entry, relay setup, or pairing keys.

## Architecture

```
┌──────────────────────────────────────────────────────────┐
│ MusePi Client (ArkWeb / Android WebView / Browser)       │
│  ├─ MobileSettings (2-column split >= 720px, hub < 720)  │
│  ├─ LocalRuntimePanel (Code Workbench UI)                │
│  └─ probeLocalLinuxDaemon() ──► http://127.0.0.1:<port>  │
└───────────────────────────────────────┬──────────────────┘
                                        │ Loopback TCP / port forward
┌───────────────────────────────────────▼──────────────────┐
│ On-Device Linux Environment                              │
│  ├─ HarmonyOS: HiShell / Termony / uml-ohos (Alpine)     │
│  ├─ Android 15/16+: AVF Linux Terminal (Debian) / Termux │
│  └─ MusePi Daemon listening on 127.0.0.1:<port>          │
└──────────────────────────────────────────────────────────┘
```

### Loopback Probe (`packages/client-core/src/lib/local-runtime.ts`)

`probeLocalLinuxDaemon({ ports, timeoutMs, fetchImpl, signal })` checks candidate `127.0.0.1` ports in priority order:

1. User-saved preferred port persisted in `localStorage` (`musepi.local-runtime.port.v1`), when set.
2. Default loopback ports: `3113`, `8301`, `8399` (deduplicated).

For each candidate port, the probe requests `GET http://127.0.0.1:<port>/health` with an abort deadline (`1200ms` default):

- A `2xx` response immediately resolves `{ status: "running", port, url: "http://127.0.0.1:<port>", latencyMs, ... }`, parsing optional JSON metadata (`service`, `version`, `wsUrl`, `wsPath`).
- A non-`2xx` HTTP response indicates an active listener on that port and falls through to MusePi daemon routes (`/api/v1/health`, `/__daemon.json`) on the same port before moving on.
- A network failure or timeout skips secondary routes on that port and advances immediately to the next candidate port.

### UI Surface (`LocalRuntimePanel` & `MobileSettings`)

- **Tablet, foldable, and HarmonyOS PC (`>= 720px`)**: `MobileSettings` renders a two-column Master-Detail layout with categorized destination cards on the left (highlighting the active row) and an independently scrollable detail pane on the right, defaulting to **Code Workbench / Local Linux Runtime**.
- **Portrait phones (`< 720px`)**: `MobileSettings` preserves the single-column settings hub and pushes **Code Workbench** onto a dedicated `< Back` sub-page registered on the shared back stack.
- **One-click Local Connect**: When a loopback daemon responds, the panel exposes a direct connect action to `http://127.0.0.1:<port>` and reflects an already-connected state when the active link targets that loopback port.

## Platform Setup

### HarmonyOS PC / Tablet (`HiShell`, `Termony`, `uml-ohos`)

HarmonyOS userspace Linux shells typically run an Alpine Linux rootfs with loopback port forwarding to the host network stack.

1. Start the MusePi daemon bound to `127.0.0.1`:
   ```sh
   apk add --no-cache bash curl libstdc++ && curl -fsSL https://bun.sh/install | bash && ~/.bun/bin/bunx musepi daemon --host 127.0.0.1 --port 3113
   ```
2. Keep container loopback port forwarding to `127.0.0.1` enabled in HiShell, Termony, or `uml-ohos`.
3. Open **Settings → Code Workbench** in MusePi, verify the live running indicator, and click **Connect**.

### Android 15/16+ (`AVF Linux Terminal` & `Termux`)

- **AVF Linux Terminal (Debian VM)**: Enable port forwarding (`virtio-vsock` → host `127.0.0.1`) for your chosen port, then run:
  ```sh
  curl -fsSL https://bun.sh/install | bash && ~/.bun/bin/bunx musepi daemon --host 127.0.0.1 --port 3113
  ```
- **Termux**: Shares the device loopback interface directly; binding to `127.0.0.1:<port>` is immediately reachable by the MusePi client without extra forwarding.

### Custom Port Override

If your container binds to a different port, enter it under **Loopback port** in **Settings → Code Workbench** and save. MusePi stores the override in `localStorage` and probes it ahead of the default ports on subsequent refreshes.
