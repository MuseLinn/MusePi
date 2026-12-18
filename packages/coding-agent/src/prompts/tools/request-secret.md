Ask the user for a secret the agent needs inside a bash command.

The tool takes only a NAME and a PURPOSE. It never accepts or returns the secret value:
- If NAME is stored, readable, allowed in this workspace and granted to the bot you act for, it returns the environment variable name immediately; saving already granted it, so there is no second consent card.
- If NAME is stored but scoped to other workspaces or granted only to other bots, it opens an "allow" card so the user can extend the scope or the bot grant here without retyping the value.
- Otherwise it opens a card for the user. Saving stores the value locally (encrypted); cancelling saves nothing.
- When this session belongs to a bot, a new save is granted to that bot only by default (the user may choose all bots); a saved entry keeps the bots it already has unless the user changes them. A subagent inherits its parent's bot identity, so it cannot use secrets the bot was not granted. Sessions without a bot identity are the user's own and are never restricted.
- The user may scope a saved value to every session or just the asking workspace, and a new save may use `delivery: "file"` or `delivery: "http"` instead of the default `"env"`. `list_secrets` reports all deliveries.
- On success, an `env` value reaches only bash child processes as `$MUSEPI_SECRET_<NAME>`; a `file` value is written to a private owner-only file under the agent directory and the result names that path (it is never exported to the environment).
- For `delivery: "http"`, also pass `http: { scheme: "bearer" | "header" | "basic", header? (required and a valid header name for "header"), username? (required and non-empty for "basic"), origins: ["https://exact-origin", ...] }` (1–10 exact HTTPS origins, deduplicated, no credentials, paths, queries or fragments). The value stays only in the encrypted store and reaches no environment variable, file or child process; it is used only by `secret_request` for an HTTPS URL on one of those origins, which injects `Authorization: Bearer <value>`, the configured header, or `Authorization: Basic`. `http` is rejected unless the delivery is `"http"`. A stored entry keeps its delivery (and HTTP configuration) when its value is replaced.
- The model never sees the value in this tool's result, in bash output, or in a provider request.
- If NAME is an exact read-only external provider entry (`list_secrets` shows its source label), env delivery returns its `$MUSEPI_SECRET_<NAME>` without reading the value; file delivery fetches and materializes the private file only when requested. Provider entries require the bot grant; an allow card adds only the asking bot. HTTP delivery is rejected for provider entries. If the provider is not connected, locked or failing, the tool returns its fixed error (or the card shows a provider hint when nothing is connected).
- Provider entries may be offered as alternatives alongside local saved secrets, with their source label. Picking one uses it read-only; no value is copied or read for env delivery.
- If a command prints that variable, the output contains `[secret:<NAME>]` instead of the value. That marker is expected redaction, not an error; do not retry or report a failure because of it.

Use this instead of asking the user to paste a key into chat. Names use A-Z, 0-9 and _ and start with a letter. Values need at least 4 characters; a value of 4-7 characters is redacted only where it stands alone in text.

When there is a real page where the user can create or find the credential (for example a provider's API tokens page), pass `helpUrl` as an `https://` URL of at most 500 characters; the card shows it as a "where to get it" link. `http://`, other schemes, malformed URLs and longer values are rejected; omit the field when there is no such page.

Saved credentials that fit the request are offered as alternatives, ranked by name relevance first (the requested name's words are matched against the saved name, then its purpose).
