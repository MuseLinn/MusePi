# Terminal

Provides `bun-pty` and `node-pty` pseudo-terminal backends with automatic fallback for both the TUI and the GUI terminal.

## Key Capabilities

- **Dual PTY Backends**: supports `bun-pty` and `node-pty` with automatic fallback when the preferred backend is unavailable.

## Configuration

- `terminal.provider`: preferred PTY backend provider.
- `terminal.showImages`: enable inline image rendering inside the terminal.
- `terminal.showProgress`: display terminal progress indicators.
