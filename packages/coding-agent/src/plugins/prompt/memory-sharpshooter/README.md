# Sharpshooter Memory Backend

Host-half adapter that registers the Sharpshooter memory engine as a backend provider once per host process.

## Key Capabilities

- **Host-Scope Provider** (`musepi.scope: "host"`): calls `ctx.memory.registerBackendProvider` with id `sharpshooter` so `memory.status` and settings can resolve the backend before any session exists.
- **Decision Files**: provides friction-gated project decision files consolidated in the background.

## Usage

This plugin has no plugin-specific configuration fields. Enable it and select `sharpshooter` as the memory backend in memory settings.
