List the agent credentials stored on this machine.

Each entry shows its name, purpose, kind, scope (every session, or the
workspaces it covers) and whether it is usable here. Values are never included.

- A `secret` reaches the model only as `$MUSEPI_SECRET_<NAME>` inside a bash
  child process, as a private `file` path, or — for delivery `http` — never
  directly: it is used only by `secret_request` for an allow-listed exact HTTPS
  origin, which injects the configured request header locally. For delivery
  `proxy`, the bash variable is a per-command fake placeholder; the local
  credential proxy substitutes the real value only for that entry's allowlisted
  HTTPS host/path/method (or after a person approves a card), and never exposes
  the real value to the shell, file or model.
- A `login` is a website sign-in. It lists its site, username and whether a 2FA
  key is stored, and no value ever reaches you: sign in with the browser tool's
  `action:"fill_login"` and its name.
- A `card` is a saved payment card. It lists only brand, last four digits,
  expiry, holder name and billing contact — never the number or security code.
  Use the browser tool's `action:"fill_card"` with its name; each use asks the
  person to confirm first.
- A `contact` is a saved name/address/phone/email. It lists only whether a name,
  address, phone or email is present — never the stored values. Use
  `action:"fill_contact"` with its name; each use asks the person to confirm
  first.
- "Usable here" means the value is readable, the scope covers this workspace
  and the entry is granted to the bot this session acts for (a user session
  has no bot identity and is never restricted by the bot grant). An entry
  stored for other bots stays listed but is not usable here.

Use `request_secret` when a needed secret name is missing or not usable here,
and `request_login` when no login covers the site you are on, `request_card` when a
checkout needs a card, and `request_contact` when a form needs contact details.
Each can ask the user to allow a saved entry (extend the workspace scope or add
this bot) instead of retyping the value.

External credential providers connected in Settings → Vault (1Password,
Bitwarden, Bitwarden Secrets Manager) appear as read-only entries marked
`read-only from <provider>` with a projected `OP_`/`BW_`/`BWS_` name. They are
listed only when granted to the bot this session acts for; an entry whose
provider is disconnected, locked or failing stays listed as unavailable instead
of failing this tool. Their values are fetched only when used (`request_secret`
env output names the variable without reading it; `file` materializes on the
request; bash reads only names the command actually references; `fill_login`
reads login material at fill time). Provider entries never support
`delivery:"http"` or `secret_request`.
