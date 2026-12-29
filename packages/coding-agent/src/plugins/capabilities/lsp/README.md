# Language Server (LSP)

Provides symbol definitions, references, diagnostics, and rename operations through configured language servers.

## Key Capabilities

- **Agent Tool** (`lsp`): activates the `lsp` capability and exposes language server navigation, diagnostics, and rename to sessions where a matching language server is available.

## Configuration

- `lsp.lazy`: start language servers lazily on first demand.
- `lsp.shared`: share running language server instances across compatible sessions.
