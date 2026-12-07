# @musepi/pi-wire

Shared TypeScript wire contracts for omp collab live sessions.

The package contains only JSON-safe protocol shapes and constants. It has no runtime dependencies and is consumed by both the host CLI (`@musepi/pi-coding-agent`) and browser peer (`@musepi/peer-client`).

## Exports

```ts
import type { PeerFrame, HostFrame, SessionEntry } from "@musepi/pi-wire";
import { COLLAB_PROTO, DEFAULT_RELAY_URL, ENVELOPE_HEADER_LENGTH } from "@musepi/pi-wire";
```

Key groups:

- message and transcript entry shapes rendered by collab peers,
- live agent event and task-subagent bus payload shapes,
- `PeerFrame`, `HostFrame`, and `WireFrame` unions for AES-GCM sealed payloads,
- relay control TEXT messages,
- link/envelope constants shared by host, peer, and local relay code.

## Protocol boundary

`pi-wire` does not encode, decode, validate, encrypt, or route frames. It defines the shared contract used at those boundaries:

1. callers build a `PeerFrame` or `HostFrame`,
2. transport code serializes it as JSON inside an encrypted payload,
3. relay code routes opaque envelopes using the plaintext peer-id prefix,
4. receivers switch on `frame.t` and tolerate unknown future fields.

Keep protocol changes backward-aware: bump `COLLAB_PROTO` only when old hosts and peers must reject each other.
