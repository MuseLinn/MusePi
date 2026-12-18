List the agent credentials stored on this machine.

Each entry shows its name, purpose, kind, scope (every session, or the
workspaces it covers) and whether it is usable here. Values are never included.

- A `secret` reaches the model only as `$MUSEPI_SECRET_<NAME>` inside a bash
  child process, as a private `file` path, or — for delivery `http` — never
  directly: it is used only by `secret_request` for an allow-listed exact HTTPS
  origin, which injects the configured request header locally.
- A `login` is a website sign-in. It lists its site, username and whether a 2FA
  key is stored, and no value ever reaches you: sign in with the browser tool's
  `action:"fill_login"` and its name.
- "Usable here" means the value is readable, the scope covers this workspace
  and the entry is granted to the bot this session acts for (a user session
  has no bot identity and is never restricted by the bot grant). An entry
  stored for other bots stays listed but is not usable here.

Use `request_secret` when a needed secret name is missing or not usable here,
and `request_login` when no login covers the site you are on. Both can ask the
user to allow a saved entry (extend the workspace scope or add this bot) instead
of retyping the value.
