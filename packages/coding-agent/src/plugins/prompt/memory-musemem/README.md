# musepi-memory-musemem

Host-half adapter for MusePi that registers the MuseMem rollout-summary memory backend as a provider (`ctx.memory.registerBackendProvider`) and its `musemem.globalScope` setting.

## Install

From npm, inside MusePi:

```sh
musepi plugin install musepi-memory-musemem
```

Or drag the `.tgz` produced by `musepi plugin pack` into the capability center.

The package declares a peer dependency on `@musepi/pi-coding-agent` at the matching lockstep release version and imports the host's `memory-backend/musemem-backend` module, so it requires a MusePi host from the same release line.

## What it contributes

- `memory.backend = "musemem"` provider: project summaries plus cross-project lessons, with no structured search.
- `musemem.globalScope` boolean setting, shown in the memory settings tab when the MuseMem backend is selected.
