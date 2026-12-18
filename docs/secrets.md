# Secret Obfuscation

English | [中文](secrets.zh-CN.md)

Prevents sensitive values (API keys, tokens, passwords) from being sent to LLM providers. When enabled, secrets are replaced before outbound text content leaves the process. Reversible obfuscation placeholders are restored when session context is rebuilt for display or resume.

## Enabling

Disabled by default. Toggle via `/settings` UI or directly in `config.yml`:

```yaml
secrets:
  enabled: true
```

## How it works

1. On session startup, entries come from configured sources and the agent secret store:
   - **Environment variables** whose names match common secret patterns (`KEY`, `SECRET`, `TOKEN`, `PASSWORD`, `PASS`, `AUTH`, `CREDENTIAL`, `PRIVATE`, `OAUTH`) with values >= 8 characters
   - **`secrets.yml` files** (see below)
   - **Built-in credential patterns** (GitHub/GitLab/OpenAI-style tokens), matched lazily
   - **Agent secrets** saved through the `request_secret` card (always loaded, independent of `secrets.enabled`; see [Agent secrets](#agent-secrets))

2. Outbound text messages to the LLM have secret values replaced with deterministic placeholders like `#AB12#`, `#AB12:L#`, or `#GITHUBTOKEN_AB12:L#`.

3. Session context is deep-walked and obfuscation placeholders are restored when building display/resume context. Replace-mode substitutions are one-way and are not restored.

Two modes control what happens to each secret:

| Mode                  | Behavior                                                                                      | Reversible                                   |
| --------------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `obfuscate` (default) | Replaced with deterministic placeholder `#[A-Z0-9]+(?::[ULCM])?#`, optionally name-prefixed | Yes (deobfuscated in display/resume context) |
| `replace`             | Replaced with deterministic same-length string                                                | No (one-way)                                 |

## secrets.yml

Define custom secret entries in YAML. Two locations are checked:

| Level   | Path                       | Purpose                     |
| ------- | -------------------------- | --------------------------- |
| Global  | `~/.musepi/agent/secrets.yml` | Secrets across all projects |
| Project | `<cwd>/.musepi/secrets.yml`   | Project-specific secrets    |

Project entries override global entries with matching `content`.

### Schema

Each entry in the array has these fields:

| Field          | Type                         | Required | Description                                                   |
| -------------- | ---------------------------- | -------- | ------------------------------------------------------------- |
| `type`         | `"plain"` or `"regex"`       | Yes      | Match strategy                                                |
| `content`      | string                       | Yes      | The secret value (plain) or regex pattern (regex)             |
| `mode`         | `"obfuscate"` or `"replace"` | No       | Default: `"obfuscate"`                                        |
| `replacement`  | string                       | No       | Custom replacement (replace mode only)                        |
| `flags`        | string                       | No       | Regex flags (regex type only)                                 |
| `friendlyName` | string                       | No       | Sanitized model-visible label for obfuscate-mode placeholders |

### Examples

#### Plain secrets

```yaml
# Obfuscate a specific API key (default mode)
- type: plain
  content: sk-proj-abc123def456

# Replace a database password with a fixed string
- type: plain
  content: hunter2
  mode: replace
  replacement: "********"
```

#### Friendly names

`friendlyName` adds semantic context to reversible obfuscation placeholders without exposing the secret value:

```yaml
- type: plain
  content: github_pat_abc123def456
  friendlyName: GitHub Token
```

This produces placeholders shaped like `#GITHUBTOKEN_AB12:L#`. The friendly name is sanitized to uppercase letters and digits, capped at 32 characters, and omitted if it sanitizes to an empty value. Invalid optional `friendlyName` metadata does not disable the secret entry; the secret still obfuscates with an unlabeled placeholder.

The hash base is an HMAC of the secret under a private per-install key (stored at `~/.musepi/agent/secret-placeholder.key`, or `$XDG_STATE_HOME/omp/secret-placeholder.key` on XDG-enabled installs, never sent to a model), so a transcript reader cannot dictionary the placeholder back to the secret. The base is keyed on the exact secret value, so two secrets that differ only by case get independent bases and a provider that sees one placeholder cannot synthesize another secret's token by swapping the hint. A case hint suffix labels the casing of the redacted value for the model:

| Hint | Meaning                                      |
| ---- | -------------------------------------------- |
| `:U` | all cased ASCII letters are uppercase         |
| `:L` | all cased ASCII letters are lowercase         |
| `:C` | first cased ASCII letter uppercase, rest lower |
| `:M` | mixed ASCII casing                            |

`friendlyName` on regex entries labels the configured regex entry, not the matched value. Keep regex labels broad enough to be true for every match.

#### Regex secrets

```yaml
# Obfuscate any AWS-style key
- type: regex
  content: "AKIA[0-9A-Z]{16}"

# Case-insensitive match with explicit flags
- type: regex
  content: "api[_-]?key\\s*=\\s*\\w+"
  flags: "i"

# Regex literal syntax (pattern and flags in one string)
- type: regex
  content: "/bearer\\s+[a-zA-Z0-9._~+\\/=-]+/i"
```

Regex entries always scan globally (the `g` flag is enforced automatically). The regex literal syntax `/pattern/flags` is supported as an alternative to separate `content` + `flags` fields. Escaped slashes within the pattern (`\\/`) are handled correctly.

#### Replace mode with regex

```yaml
# One-way replace connection strings (not reversible)
- type: regex
  content: "postgres://[^\\s]+"
  mode: replace
  replacement: "postgres://***"
```

## Interaction with env var detection

Environment variables are collected first, then file-defined entries are appended. File entries can cover secrets that don't live in env vars (config files, hardcoded values, etc.). Env and file entries are not deduplicated against each other, so a plain value present in both is registered twice; both placeholders restore to the same secret, so deobfuscation is unaffected.

## Agent secrets

Agent secrets are credentials the model discovers it needs at runtime — an API
token for a `curl`, a registry password. Unlike `secrets.yml`, the value is
typed by the user into a card after the agent asks for it, so the model knows
the name but never the value.

### Tools

| Tool             | Input                     | Result                                             |
| ---------------- | ------------------------- | -------------------------------------------------- |
| `request_secret` | `name`, `purpose`, `delivery?`, `http?`, `helpUrl?` | Environment variable name, private file path or HTTP-injection note, and a status; never the value |
| `secret_request` | `name`, `url`, `method?`, `headers?`, `body?` | Authenticated HTTP status and redacted body; never request headers or the value |
| `request_login`  | `name`, `site`, `purpose`, `extraFields?`, `alsoOn?` | The login name and a status; never the username or password |
| `request_card`   | `name`, `purpose`, `billing?` | Brand, last four digits, expiry and a status; never the number or CVC |
| `request_contact` | `name`, `purpose` | Name and whether an address/phone/email exists; never the field values |
| `request_one_time_code` | `origin`, `purpose` | `status` (`received`/`cancelled`), canonical `origin`, optional `expiresAt`; never the code |
| `browser_handoff` | `reason`, `url?` | `handedBack` (`true`/`false`), optional `origin` and guidance; never pretends a skipped step ran |
| `list_secrets`   | none                      | Name, purpose, kind, scope, delivery, proxy rules, bot grant, source/read-only marker, availability and non-sensitive summaries (never number/CVC or contact field values) |

`name` must match `/^[A-Z][A-Z0-9_]{0,63}$/`. A stored value answers immediately
only when it is readable and its scope covers the session's working directory. A
value stored for other workspaces opens a `kind:"allow"` card: the answer extends
the scope to that workspace without retyping the value. A missing or unreadable
value opens `kind:"fill"`. `delivery` is `"env"` by default; `"file"` is for a
command that takes a path (a certificate, kubeconfig, service-account JSON),
`"http"` keeps the value for `secret_request` header injection only (see below),
and `"proxy"` keeps it for the local credential proxy (a per-grant fake
placeholder in bash; see below).
A stored entry keeps the delivery it was saved with. A card times out as a cancel
after ten minutes. Interactive collection requires a host that implements the
`requestSecret` UI channel (the daemon approval bridge); a headless/TUI host
returns an error telling the user to add the secret from Settings → Vault.

For `delivery: "http"` the request must also pass
`http: { scheme: "bearer" | "header" | "basic", header?, username?, origins }`:
`header` is required and must be a valid HTTP header name for the `header`
scheme, `username` is required and non-empty for `basic`, and `origins` is 1–10
deduplicated exact `https://` origins (scheme + host + port; credentials, paths,
queries, fragments, subdomain wildcards and `http://` are refused). `http` is
rejected for any non-`http` delivery. The card's HTTP footer names the allowed
origins; a stored HTTP entry keeps its delivery and configuration when its value
is replaced, and a later `request_secret` without `delivery`/`http` reports it as
already available through `secret_request`.

`helpUrl` is optional and becomes a "where to get it" link on the card: only an
`https://` URL of at most 500 characters (after trimming) is accepted; `http://`,
other schemes such as `javascript:`, malformed URLs and longer values are
rejected with a `ToolError` before any card opens.

The "use a saved one" alternatives (at most eight, still same kind, usable in
this workspace, never carrying values) are ranked by lexical relevance: the
requested name and each candidate's name/purpose are lower-cased and split on
underscores, hyphens, whitespace and camelCase boundaries, generic words (`token`,
`key`, `secret`, `api`, `my`, `the`, `for` and similar) are dropped, name hits
outweigh purpose hits, and ties sort by name ascending. `request_login`'s
same-site alternatives are ranked the same way over name, username, site and
purpose.

### Per-bot grants

`SecretEntryView.bots` is `SecretBots`: `"all"` or a list of bot ids. It decides
which bots may use an entry. `"all"` allows every bot; a session with no bot
identity (the user's own workbench session) is never restricted by this list; a
bot session is allowed only when its id is listed. Subagents inherit their
parent's bot id, so spawning a task cannot widen the grant.

The grant is enforced wherever a credential is used: `request_secret`,
`request_login`, `secret_request`, `list_secrets` (`usable`), `fill_login`, the
saved-entry alternatives, `agentSecretSnapshot` (bash environment injection) and
`listAvailableAgentSecrets`. Output redaction still covers every readable value
regardless of grant, so a session can never echo a credential it was not
granted.

A readable entry blocked only by workspace scope or the bot grant opens an
`allow` card instead of asking for the value again; allowing it adds the asking
bot to the entry and extends the scope to the asking workspace. A new entry
saved from a bot session's card defaults to that bot (`[botId]`); the user may
choose all bots on the card. On a bot session's new credential request card
(`fill`, `login`, `card` or `contact`) the card shows only that bot-grant
choice and hides the workspace-scope picker, while still recording
`scope: "all"` so the entry is not hidden by the working directory; cards in
the user's own workbench session (no `botId`) keep the scope picker and show no
bot choice. Entries saved from Settings default to
`"all"`. Replacing an existing entry without an explicit `bots` keeps its
stored grant — never silently dropping or widening it. The card payload
carries `botId` and `botName` for display.

### External credential providers

Settings → Vault can connect three read-only external sources: 1Password (`op` CLI with a service account token), Bitwarden (`bw` CLI with server, API key client id/secret and master password), and Bitwarden Secrets Manager (server and access token). Connection credentials live only in the vault's encrypted `agent-secrets/providers.json` envelope under the same master key and passphrase lock; no response or log echoes them, and a failed connection writes nothing. Provider catalogs stay in memory only (10-minute TTL, at most 500 items per provider); item values and login material are fetched at use time and are never cached in the vault or written to disk. The daemon RPCs are `secret.providers`, `secret.provider.connect`, `secret.provider.refresh`, `secret.provider.disconnect` and `secret.provider.setBots`. A locked vault refuses connect, refresh, disconnect and setBots while `providers` and `list` remain readable.

Provider items project into tool-facing names `OP_`/`BW_`/`BWS_` plus a slug (≤63 characters; local secret names win; collisions get a stable item-id suffix). `list_secrets` shows provider entries with their source label, read-only marker and availability (provider ready plus item readable). Entries not granted to the asking bot are hidden; an unavailable provider entry stays listed with `available:false` and `usable:false`, and a provider failure never fails the whole list. `request_secret` answers an exact provider secret without reading a value for `env` delivery and materializes a private `file` only for `file` delivery; provider entries never support `delivery:"http"` or `secret_request`. Allow cards add only the asking bot to the item's bot grant. `request_login` and `fill_login` match provider logins by site/host and read username, password and 2FA code only at fill time. Bash resolves only provider names actually referenced by the command (even with `bashInjection:"all"`), at most once per name per call; an unavailable or locked provider fails before spawn with its fixed error and never leaks provider output. Interactive connections require the `op`/`bw` CLIs on the host; Bitwarden Secrets Manager uses its HTTPS API directly.

### HTTP injection (`secret_request`)

An `http` entry never enters a bash environment, a child process or a file (and
`materializeFile` ignores it): the value is decrypted only inside the local
`secret_request` tool for one request. `values()` omits HTTP entries; the
separate redaction read still covers every readable value, so outputs and
provider requests never carry it. The tool takes
`{ name, url, method?, headers?, body? }`:

- `url` must be `https://` and its exact origin must be in that entry's
  `http.origins`; subdomains, other ports and `http://` are refused. The entry is
  subject to the same workspace scope and bot grant as any other secret.
- The local tool injects `Authorization: Bearer <value>` (`bearer`), the
  configured header name with the raw value (`header`), or
  `Authorization: Basic base64(username:value)` (`basic`). Caller `headers` are
  sent too but cannot override that authentication header in any letter case.
- `method` defaults to GET (GET/POST/PUT/PATCH/DELETE/HEAD); `body` is allowed
  for methods other than GET/HEAD. Requests time out after 30 seconds. Redirects
  are followed manually only on the same initial origin, at most five hops;
  cross-origin redirects, non-HTTPS targets and credentials in redirects are
  refused.
- Response bodies are capped at 1 MiB (a truncation note is included), pass
  through the stored-secret redactor, and the result never contains request
  headers or the value. Non-http, missing, locked, out-of-scope or
  bot-ungranted entries return an explicit `ToolError`. `list_secrets` still
  lists HTTP entries with their delivery, origins, bot grant and usability,
  never the value. Saved-entry alternatives do not offer HTTP entries for
  non-HTTP requests, and an HTTP entry is never returned as an env/file
  delivery.

Settings → Vault adds the `HTTP injection` delivery option with scheme, header
name, username and allowed origins fields; rows show
`HTTP injection (Bearer|Header|Basic)` plus the origins, and the locked state
disables the writers. `secret.set` accepts the same `delivery: "http"` +
`http: SecretHttpConfig` pair (the metadata sidecar stores only the non-secret
scheme/header/username/origins, never the value); `secret.answer` carries the
same optional configuration when a card saves an HTTP entry.

### Local credential proxy (`proxy` delivery)

`proxy` is an explicit opt-in delivery for **local `kind:"secret"` entries only**
(login/card/contact and external-provider projections are refused; `env` stays
the default, so existing entries never migrate automatically). The value stays
in the encrypted vault envelope; a bash child gets only a random per-grant fake
`mspp_…` as `$MUSEPI_SECRET_<NAME>` plus the grant's local proxy/CA env. The
daemon-held real value is substituted into the configured auth header only when
an HTTPS request matches that entry's allowlist, or after the person approves a
card.

Metadata is `SecretProxyConfig { scheme: "bearer" | "header" | "basic",
header?, username?, rules }` on `SecretEntryView.proxy` (only for
`delivery: "proxy"`), stored as non-secret rules in `proxy?` beside `http?`.
Each `SecretProxyRule` is `{ host, pathPrefix?, methods }`: exact lowercase
punycode host (no wildcard/IP/local name/userinfo/port/path/query), default
`pathPrefix "/"` matched on segment boundaries (`/v1` matches `/v1` and
`/v1/x`, not `/v10`/`/v1x`), explicit `GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS`
and 1–20 unique rules. Paths reject `..`, backslashes, control characters and
encoded separators/dots; header schemes reject hop-by-hop/proxy/framing headers.
The same normalizer validates `secret.set`, `secret.update`, `secret.answer`,
approval-proposed rules and stored metadata (malformed stored config is dropped
without crashing the vault). `secret.set` requires `proxy` with
`delivery:"proxy"` (or keeps an existing proxy entry's config when only its
value is replaced); `secret.update` edits `proxy` rules/scheme without touching
the value; `secret.answer` accepts the same pair when a card saves a proxy
entry. `request_secret` reports an existing proxy entry's env placeholder and
never its value; `list_secrets` includes the non-secret rules; provider entries
never support `proxy`.

The proxy server starts lazily only when a bash call includes an allowed proxy
entry (never for env/file/http-only calls), listens on `127.0.0.1:0`, and stores
only the SHA-256 of each random 32-byte grant token. A per-bash-call / per-async
job grant carries one unique fake per included entry and is released in the
tool's `finally` (foreground, auto-background, async job completion), removing
its temporary `.curlrc` directory and invalidating the token (expired/unknown
grants get 407). Child env is host-controlled and merged **last** after
model-supplied env, secret env and GitHub env: `HTTPS_PROXY`/`https_proxy` with
the grant token as userinfo, fixed `NO_PROXY`/`no_proxy`
`localhost,127.0.0.1,::1`, `NODE_USE_ENV_PROXY=1`, CA variables (`NODE_EXTRA_CA_CERTS`,
`SSL_CERT_FILE`, `REQUESTS_CA_BUNDLE`, `CURL_CA_BUNDLE`, `GIT_SSL_CAINFO`,
`PIP_CERT`, `DENO_CERT`, `AWS_CA_BUNDLE`), and `CURL_HOME` pointing at a 0700
per-grant dir whose `.curlrc` names the public CA (Windows Schannel builds also
get `ssl-no-revoke`, since an ephemeral local CA has no CRL; upstream
verification stays strict). `HTTP_PROXY`/`ALL_PROXY` are not set, `process.env`
is unchanged, and system trust stores are never modified. A server/grant start
failure raises a `ToolError` and never falls back to a real env/file value;
`bashInjection:"referenced"` starts a proxy only when the command names a proxy
entry's variable. Output scrubbing covers the real value, fakes and the grant
token (`[secret:<NAME>]` / `[secret:PROXY_GRANT]`).

For each `CONNECT host:443` the server validates the Basic proxy token and a
public DNS host, replies 200, terminates TLS with a per-host leaf signed for
exactly that host by an in-memory one-time ECDSA P-256 CA (private key never on
disk; public PEM is owner-only under `<agentDir>/secrets/proxy/ca.pem`), accepts
only HTTP/1.1 origin-form requests whose Host and SNI equal the tunnel host, and
rejects other ports/plain HTTP/ambiguous credentials. It identifies at most one
entry from the fake in that entry's configured auth header (`Bearer <fake>`,
exact custom header, or `Basic base64(username:fake)`), then re-reads current
metadata on every request: allowlisted host/443/path/method → decrypt that one
entry and replace only its configured auth header (bearer/header/basic), never
another entry's value or rule. Redirects are never followed (the client's next
request is evaluated afresh); private/loopback/link-local/CGNAT/reserved DNS
answers, mixed public+private answers, IP literals, non-443 targets and upstream
certificate failures fail closed (`403`/`502`); the connection is pinned to the
validated globally-routable address with SNI/certificate verification for the
hostname. Injected requests force `Accept-Encoding: identity`, drop
`Range`/`If-Range`, strip hop-by-hop headers, never forward proxy auth headers,
and never modify the body. An injected response removes `Content-Length` and
`Content-Encoding`, returns 502 if an upstream ignores identity and sends a
compressed encoding, and streams response bytes through a byte-safe redactor
(real value forms plus Basic auth encodings, cross-chunk prefixes, UTF-8
boundaries, SSE chunks emitted without extra buffering) with no buffering of
non-injected responses. HTTP/2, gRPC, WebSocket upgrade, mTLS, QUIC, body/query
substitution and decompress/recompress are not supported (fail closed).

A fake matching an entry outside its allowlist triggers
`secret-proxy-approval` (payload `SecretProxyApprovalPayload { requestId,
grantId, sessionId, botId?, botName?, entryName, purpose?, method, host, path,
proposedRule, timeoutMs, createdAt }`; no value/fake/token/body/query) with
`secret-proxy-approval-end` on settlement. The card has three actions answered
through `secret.proxyApprovalAnswer { requestId, decision: "once" | "add" |
"deny", sessionId? }`: `once` injects this one request only (the first requester
if concurrent requests were deduplicated; other waiters are denied), `add`
atomically appends `proposedRule` to that entry's `rules` before injecting
(write failure resolves deny and never injects), `deny`/timeout/cancellation
never injects. The default approval budget is 120 s (setting
`secrets.proxyApprovalTimeoutMs`), absent UI/capability denies immediately, and
`secrets.proxyDenyMode` chooses `"forward"` (default: keep forwarding the fake;
no real value) or `"reject"` (return 403 without contacting upstream). Pending
cards are deduplicated by grant/entry/host/method/path, capped at 3 per grant
and 16 per process, broadcast/replayed in session snapshots/subscriptions and
cancelled when the request aborts. Rule edits/removals in the Vault apply on the
next request of an existing grant.

Every recognized fake pre-writes an `attempt` row and updates it to a terminal
outcome (`injected`, `allowed_once`, `rule_added`, `denied`, `timeout`,
`no_rule_forward_fake`, `unavailable`, `forbidden_destination`,
`response_blocked`, `upstream_error`, `ambiguous`) in the WAL SQLite ledger
`getProxyAuditPath(agentDir)` (default `proxy-audit.db`, 90-day prune, 0600
where supported). Rows contain grant id, session/bot/tool-call context, entry
name, scheme, host, port, method, pathname without query, outcome, approval id,
rule index, status, duration and byte counts — never a value, fake, grant token,
header, body, Cookie or query. If the audit pre-write fails the request is
refused (`503`) and no real value is injected. `secret.proxyUses { entry?, limit? }`
returns `{ uses: SecretProxyUseView[] }` read-only without creating the ledger;
a successful injection best-effort touches the entry's `lastUsedAt`.

Limits/privacy: within an allowed host/path/method the credential can still be
used for any action that API permits; the proxy does not prevent malicious
commands from misusing an allowed API, same-OS-user local processes reading the
agent dir/master key or daemon memory, or users writing real values into
commands/files directly. Because out-of-allowlist requests must be inspected, an
authenticated grant's HTTPS traffic to any host is decrypted in daemon memory
(never logged or written); clients must honour `HTTPS_PROXY` + the injected CA
(or `.curlrc`) and support HTTP/1.1 + CONNECT — on this Windows 11 test host
curl 8.23 (Schannel) works through `CURL_HOME/.curlrc` with `ssl-no-revoke`,
while Node 24.21 `--use-env-proxy`/`NODE_USE_ENV_PROXY=1` was observed to send
CONNECT without the proxy URL's userinfo credentials (407) instead of
authenticating, so such Node fetch clients need a client that sends
`Proxy-Authorization` or curl; Python/Go/Rust/WSL/git with a local CA are not
claimed as verified here. Compressed injected responses are rejected (502) rather
than decompressed; SSE and uncompressed responses are supported; the proxy is
not a substitute for short-lived tokens or HTTP/app-specific tools.

#### Vault UI, usage log and approval card

The Vault offers **Local proxy** as a delivery for locally stored secret-kind entries only — logins, cards, contacts and read-only external-provider rows never show it. The add/replace form and the Edit/authorize panel edit the same `SecretProxyConfig` the daemon validates: `Bearer`, custom `Header` (valid, non-hop-by-hop, non-`Proxy-*`) or `Basic` (non-empty username), plus 1–20 rules of exact public DNS `host` (lower-cased; no wildcard, IP literal, `localhost`, scheme, port or path), optional `pathPrefix` (leading `/`, normalized, boundary-matched, no query/fragment, `..` or encoded separators) and an explicit subset of `GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS`. Invalid fields and rule rows show inline errors and block submission; duplicate `host` + `pathPrefix`, missing methods, more than 20 rules and connection/proxy header names are rejected. The add/replace form validates to `secret.set { delivery: "proxy", proxy }`; the Edit/authorize panel sends `secret.update { name, bots?, proxy }` without the value. Rows show **Local proxy** and `Rules: host /v1/* · GET,POST +N`, never a value. The form states the delivery contract (fake value in the shell, `HTTPS_PROXY` to the local proxy, only allowlisted matching HTTPS requests swap the auth header, deny/timeout/no answer never inject or fall back to the real env, no system trust-store change, no body/query, plain HTTP, HTTP/2, gRPC, compressed responses or mTLS).

**Proxy uses (read-only)** — when `secret.proxyUses { limit: 50 }` returns `{ uses }`, the Vault shows the read-only usage list (time, credential name, `host`, method, outcome, Bot/session/actor summary). The adapter keeps only those columns; value, query, header and body fields never reach the component, and the panel stays hidden when the daemon returns no `uses` array or while a form is open.

**Collision approval card** — `ProxyApprovalCard` (`packages/client-core/src/components/ProxyApprovalCard.tsx`) reuses the ask/secret card family (`gui-approval-wrap` / `gui-ask-card` / `FoldHead`). The title names the Bot (or user), credential and host; the body shows the credential name + purpose, `{METHOD} https://{host}{path}` with any query stripped, the rule `Add to allowlist writes` (`host` + `pathPrefix` + methods), existing rules, the "real value never shown or sent" explanation and the deny/timeout note. Exactly three actions: **Just this once** (primary), **Add to allowlist** and **Deny**, with a live countdown derived from the daemon's `createdAt + timeoutMs` (default 120 s); a timed-out card renders a read-only timed-out state with no actions. Both the main chat and side-session views listen for `secret-proxy-approval` / `secret-proxy-approval-end` on their own session stream, render the card in their approval dock, and answer `secret.proxyApprovalAnswer { requestId, decision: "once" | "add" | "deny", sessionId }`; the daemon owns the timeout. Default, timeout and no-UI remain deny: the request continues with the fake value only and never receives the real value.

### Saved logins

A `kind:"login"` entry holds a website sign-in — site, username, password and an
optional 2FA setup key — and is deliberately not a secret: `getValue` refuses it
and `values()` skips it, so the password never reaches `$MUSEPI_SECRET_*`, a
private file, or the redaction list. The only reader is the fill path.

Settings → Vault can **add a login** directly: name, site, username, a masked
password, an optional 2FA setup key, an optional purpose and "only this exact
address" (`exactHost`). Entries saved from Settings apply to every session (same
as adding a secret); name shape, non-empty site/username and the 4-character
password floor are validated in the page and the daemon, the list refreshes after
saving, and the locked state disables the action like the other writers. The
password and setup key live only in masked inputs and the encrypted envelope and
are dropped with the form on save or cancel — never shown, never retained; a
failed save keeps the daemon's reason for retry. `secret.set` also accepts
`kind: "login"` with `login: { site, username, hosts?, exactHost?, totp?, alsoOn?, extraFields? }`. The
Vault list filters by All / Logins / Secrets with counts, and search matches
name, site, username, purpose, extra origins and extra-field labels; login rows
show site · username plus a `2FA` mark, a `Also on …` / `Extra fields: …` line
when present, and a bot tag when the grant is restricted, while secret rows
show their delivery (environment variable / file / HTTP injection).

A login may also carry **extra fields** (`extraFields`, at most 6; together with
username, password and the optional one-time code at most 8) and **extra
origins** (`alsoOn`, at most 10). An extra field has a label (trimmed,
non-empty, at most 40 characters, unique ignoring case, not username, password
or one-time code), a non-empty value and `hidden` (default true). Values live in
the same encrypted envelope as the password (`extra:0`…), while the metadata
sidecar and `SecretEntryView.login.extraFields` carry only `{ label, hidden }`.
Omitting `extraFields` on a later `set` keeps the stored fields and values;
giving it replaces the list (every item needs a value, and a removed field
leaves no ciphertext behind). `alsoOn` entries must be `https://` origins,
are normalised to `URL.origin`, deduplicated, never include the main site's
host, and match only on the exact origin — scheme, host and port must all be
equal, and a subdomain never matches. Omitting `alsoOn` keeps the stored list.
The add-login form edits both (add/remove rows); the add form and the Edit
access panel are the only writers of this metadata.

The **Edit access** panel on a row sets the bot grant (All bots or Selected
bots, listed from `bot.list`) and, for a login, edits site, username,
exact-host, extra origins and extra fields. An existing extra field may leave
its value blank to keep the stored one; a new field needs a value; a label left
out of the list is deleted together with its value. The password is never
edited there — replacing it stays Replace value. Locked vaults disable the
panel and the add-login entry like every other writer.

`request_login` opens a `kind:"login"` card, prefilling the site the agent is on.
A login for that site, this workspace and the asking bot already existing answers
without a card; a readable login blocked only by scope or the bot grant opens an
allow card instead. `request_login` also takes `extraFields` (labels the card
should collect, same validation as above) and `alsoOn` (extra exact https
origins, shown read-only on the card). Afterwards the agent signs in with the
browser tool's `fill_login` action:

```
browser { action: "fill_login", name: "main", login: "ACME_PORTAL" }
```

The daemon reads the entry, computes a current TOTP code when a setup key is
stored (RFC 6238), and types username, password, code and each extra field it
can match into the page over its own CDP connection — not through `run`, whose
code the model authors and could print. Field roles come from `autocomplete`
hints and field names; an extra field is matched by its label against a visible
input's label, aria-label, aria-labelledby, name, id or placeholder. A page with
no password field is reported instead of having a password typed into it, and
an unmatched extra label is reported as a note. The result names which fields
were filled (`extra:<label>` for extra fields), never a value.

### One-time codes and browser hand-off

`request_one_time_code({ origin, purpose })` asks the person for a one-time
verification code (4–12 ASCII letters/digits; whitespace is removed and
alphanumeric segments may be joined by single hyphens, e.g. `12-34 56`;
hyphens are stripped from the stored/filled value). `origin` must be a strict
`https` URL and is normalized to `URL.origin`; plain `http` (even localhost) and
credentials in the URL are refused. The tool parks on the approval bridge and
pushes `code-request`; the card answers with `code.answer { requestId, action:
"save" | "cancel", value? }`. A saved code is held **only in daemon memory**
for ten minutes, bound to the asking owner (bot id, else session id) and that
exact origin, and is single-use. From the moment it is stored its byte forms are
registered with the live sessions' output obfuscator and exact-value redaction,
so an echo in a tool result, transcript or local sink is scrubbed (spent codes
stay registered). A new request from the same owner cancels any pending request
and replaces its held code; cancel/timeout clears it. The value is never in the
tool result, transcript, logs, vault or any file. `browser` action `fill_code`
(optional tab `name`, default `main`) requires an `https` tab whose exact origin
equals the bound origin; it reads the page's one-time-code input over the
daemon's own CDP connection and submits it. Fill claiming is atomic: concurrent
fills have exactly one winner, and the in-page script re-checks the page's
`https` origin immediately before typing. Success marks the code spent, while
missing/expired/mismatched code, wrong origin or a page with no code field
returns a clear error; a failure that proves the page did not execute (no
matching page, origin changed, no input field) restores the claim for retry,
whereas an uncertain failure (CDP dropped mid-call) keeps the code used and is
never replayed. Events are `code-request` / `code-request-end`; the card is
`OneTimeCodeCard`.

`browser_handoff({ reason, url? })` parks the turn until the person takes over
this bot's browser tab and hands back. The card's takeover action calls the
real managed-tab takeover (not a card-only state change) and focuses the
browser panel; the answer goes through `browser.handoffAnswer { requestId,
decision: "done" | "decline" }`. Events are `browser-handoff` /
`browser-handoff-end`; the card is `BrowserHandoffCard`. `origin` is taken
from an active tab owned/driven by this session when available, else from
`url`'s origin, else omitted. On `done` the tool returns `handedBack: true`
with guidance to continue from the hand-off point and re-check the page first;
on `decline` or the ten-minute timeout it returns `handedBack: false` and tells
the model the step was NOT done — work around it or report the blocker.

### Payment cards and contacts

A `kind:"card"` entry is a payment card and a `kind:"contact"` entry a
contact/address for web forms. Both are browser-only credentials: `getValue`
refuses them, `values()` skips them, and they never reach bash env, a file, the
provider boundary or the redaction list. Only `fill_card` / `fill_contact` read
them — inside the daemon, and only after the person confirms that one use.

**Card input**: `number` (spaces/hyphens stripped, 12–19 digits, Luhn-checked),
`expMonth` 1–12, `expYear` 2000–2100, optional `cvc` (3–4 digits), optional
`name` on card (≤200 characters), optional `billing` that must name an existing
`contact` entry. Brand is detected from the leading digits: `visa`,
`mastercard`, `amex`, `discover`, `unionpay`, `other`. `SecretEntryView.card`
carries only `{ brand, last4, expMonth, expYear, name?, billing? }`; the number
and CVC live in the encrypted envelope. Replacing a card rewrites the envelope,
so an omitted CVC is gone. `secret.update` edits only non-sensitive metadata
(expiry, holder, billing contact; an empty holder clears the name and an empty
billing clears the binding) — the number and CVC change through `secret.set`
(kind `card`) or Replace value.

**Contact input**: the nine optional fields `name`, `line1`, `line2`, `city`,
`region`, `postalCode`, `country`, `phone`, `email` (length limits 200/300/300/
120/120/40/80/60/254), at least one non-empty. `SecretEntryView.contact` carries
only `{ name?, hasAddress, hasPhone, hasEmail }` (`hasAddress` is true when any of
line1/line2/city/region/postalCode/country is set); the field values live in the
encrypted envelope and are never listed. `secret.update` with a `contact` map
sets non-empty values, deletes the fields sent as `""`, keeps omitted fields,
and refuses to empty the whole contact.

`request_card({ name, purpose, billing? })` and `request_contact({ name, purpose })`
open the card/contact collection form on the existing request card channel
(`kind:"card"` / `"contact"`): the card form collects number, expiry, optional
CVC, holder and a billing contact picked from the saved contacts usable in this
session; the contact form collects the nine fields. Values stay masked in the
card and are dropped after the answer. Bot sessions default a new entry to that
bot, `allow` follows the same workspace/bot rules as other kinds, and a saved
entry the session can already use answers without a card. `request_card` sends
the usable billing contacts in the request and refuses a `billing` name that is
not among them. Cards and contacts are never offered as `request_secret`
alternatives.

`fill_card` and `fill_contact` are browser actions (`card` / `contact` names the
saved entry; the existing `name` selects the tab) that type the values into the
current `https` tab over the daemon's own CDP connection. **Every call** first
parks on a one-use confirmation (`credential-use-request` → `CredentialUseCard`;
answered with `credential.useAnswer { requestId, decision: "allow" | "deny" }`;
a ten-minute timeout resolves as deny; there is no "always allow"):
`{ kind, name, origin, summary, fields }` — the exact origin, a non-sensitive
summary ("Visa •••• 4242 · 12/2028" or the contact name and address/phone/email
flags), and the labels of the fields to type, never a value. Deny, timeout or a
missing confirmation channel types nothing and touches no page. After allow,
`fill_card` fills card number, expiry (a combined `MM/YY` field or separate
month/year inputs), the security code when stored, the cardholder when stored
and the bound billing contact's postal code; a missing billing contact or one
without a postal code is refused before asking — the postal code is never
guessed. `fill_contact` fills the name/email/phone/address fields it can match
by autocomplete, input type or label. Neither clicks a submit/pay button or
submits a form; the report lists filled roles and unmatched labels only, never a
value. A non-https tab, wrong bot grant or workspace scope, a non-matching kind
or a missing card/contact field is refused clearly. Events are
`credential-use-request` / `credential-use-request-end`; the card is
`CredentialUseCard`.

### Storage

```
<agentDir>/agent-secrets/
  secrets.json          # AES-256-GCM envelope per name (values only)
  metadata.json         # name, purpose, scope, delivery, http?, proxy?, timestamps (0600, atomic write)
  .master.key           # per-profile master key (0600) — plain form
  .master.key.wrapped   # same key wrapped by a passphrase (0600) — protected form
  mcp-grants.json       # server + endpoint → allowed names (0600)
  providers.json        # encrypted external-provider connection credentials (same master key)
  providers.meta.json   # provider account hints / last-sync metadata (no credentials)
  provider-grants.json  # provider item → bot grants
  providers/            # isolated provider CLI state per source (removed on disconnect)
  files/                # working copies for `file` delivery (0700; each file 0600)
```

The store is always encrypted; there is no plaintext mode. Values are
AES-256-GCM envelopes derived with HKDF from the profile master key, reusing
the connector vault envelope implementation. The metadata sidecar never
contains a value, and the encrypted file never contains one either.

`scope` is `"all"` or a list of absolute workspace roots. A root covers its own
subdirectories; comparison is case-insensitive on Windows. An unrecognized
stored value narrows to an empty list (nobody may use it), never widening to
`"all"`. Replacing a value without a new choice keeps the stored scope.

### Passphrase protection

The master key exists in exactly one of two forms: a plain `0600` file, or the
same key wrapped by a user passphrase. Settings → Vault shows which one is in
use and switches between them; the daemon methods are `secret.encrypt`,
`secret.decrypt` and `secret.unlock`.

`secret.encrypt` derives a key-encryption key with scrypt (N=2^15, r=8, p=1)
over 16 random salt bytes, wraps the 32-byte master key with AES-256-GCM (AAD
`musepi-agent-master-key v1`), writes `.master.key.wrapped` and deletes
`.master.key`. Existing envelopes are not rewritten: the master key itself is
unchanged, only how it is stored.

A wrapped key with no passphrase available leaves the store **locked**. Reads
report no usable value, writes fail, and `secret.status` reports
`protectedBy: "passphrase"`, `locked: true` plus a reason (`missing-passphrase`,
`wrong-passphrase` or `passphrase-source`). Metadata stays readable, so the page
can still list what is stored. Unlocking never writes the key to disk:
`secret.unlock` keeps the unwrapped key in this process's memory, registers the
values it made readable into every live session's obfuscator, and leaves the
wrapped file in place. `secret.decrypt` proves the passphrase, restores
`.master.key` and removes the wrapped file. `secret.rephrase` replaces the
passphrase in one step: it unwraps with the current passphrase and re-wraps the
same key, so the master key never lands in a plain file — removing and adding a
passphrase in two calls would leave it unprotected if the second call never ran.

Unattended starts read the passphrase from `MUSEPI_AGENT_SECRET_PASSPHRASE`, or
from the file named by `MUSEPI_AGENT_SECRET_PASSPHRASE_FILE` (one trailing
newline dropped). `MUSEPI_AGENT_SECRET_KEY` still takes precedence over all
three: a deployment that sets it bypasses the passphrase by design.

### Bash injection

Every bash child process receives `MUSEPI_SECRET_<NAME>`, for every decryptable
**`env`** entry whose scope covers the session's working directory. A `file`
entry is never exported to the environment: it is written to
`agent-secrets/files/<NAME>` (directory 0700, file 0600 where the platform has
POSIX modes) and the tool result names that path. An `http` entry is exported
to neither: the value is only used inside a local `secret_request` header. A
`proxy` entry exports only a per-grant random `mspp_…` fake plus the grant's
proxy/CA env (see the proxy section); its real value never enters the child, and
an `http` or `proxy` value stays inside the daemon. The
value is only in that child's environment:

- `process.env` is never modified.
- A model-supplied `env` entry of the same name is overridden by the stored
  value.
- Tool output (foreground, timeout/cancel errors, streamed chunks, async job
  text, ACP terminal polls) replaces the value with `[secret:NAME]`. The raw
  value, its JSON-escaped form and its URL-encoded form are all replaced, so a
  token inside a query string or a JSON document does not survive. Streamed
  partials are redacted from the accumulated tail, so a value split across two
  chunks is still replaced.
- If a command prints the variable, `[secret:NAME]` is the expected marker, not
  a command failure; the model is told not to retry or report an error for it.
- `secrets.bashInjection` defaults to `"all"`. With `"referenced"`, only the
  names whose `MUSEPI_SECRET_<NAME>` appears in the command text enter the child
  environment; the redactor still covers every stored value, so a command that
  reads another value from a file is still scrubbed.

### Provider boundary

At session start, stored agent secrets join the session's `SecretObfuscator` as
plain obfuscate-mode entries with `friendlyName` = the secret name. Each value
joins as its raw text, its JSON-escaped form and its URL-encoded form, so an
encoded copy never reaches a provider either. Values shorter than 8 characters
join as one-way, word-bounded replacements instead of reversible placeholders. A
save mid-session registers the value into every live session's obfuscator
immediately, including the session that performed the first save when the store
was empty at startup. Provider requests therefore carry a reversible placeholder
such as `#GITHUBTOKEN_AB12:L#`, never the value.

Agent secrets are **always** covered: a value the user explicitly saved in the
safety card is a separate grant from the generic scanning feature. The session
builds an agent-secret obfuscator even when `secrets.enabled` is false. That
toggle only controls the generic sources (environment scanning, `secrets.yml`,
built-in credential patterns); with it off, those sources are not registered,
while agent-card values still are.

### Local sinks

Memory writes persist text verbatim, so every stored agent secret registers its
raw, JSON-escaped and URL-encoded forms with the exact-value guard;
`redactMemorySecrets` replaces them with `[REDACTED]` even when the heuristic
would miss a short or unremarkable value. Registrations last for the process, so
deleting a secret does not stop scrubbing a value that may already sit in a
memory file.

### MCP config reference

An MCP server's `env` or `headers` value may be exactly `${vault:NAME}`. At
connect time the daemon reads that entry for the server's workspace, so the
config file never holds the value; a missing, unreadable or out-of-scope entry
drops that env/header. This is the path that lets MCP use a vault value without
writing it into `mcp.json` or the process environment.

A reference is a request, not a permission. The user grants it per server and
per endpoint — Settings → Vault → MCP on a key records "this server, connecting
to this URL / running this command, may read this name" in
`agent-secrets/mcp-grants.json`. The endpoint is part of the grant (URL for
http/sse, command plus arguments for stdio), so a workspace `.mcp.json` cannot
reuse a grant by declaring a same-named server that points elsewhere; it must
be granted again. An ungranted reference is dropped, so the server starts
without that env/header, and nothing is granted automatically. Removing a
server from the configuration also drops its grant: a grant that no server can
use would otherwise wait for a future same-named entry to inherit it.

### Daemon RPC

| RPC              | Params                                           | Result                                     |
| ---------------- | ------------------------------------------------ | ------------------------------------------ |
| `secret.status`  | `{}`                                             | `{ mode, count, protectedBy?, locked?, reason? }` |
| `secret.list`    | `{}`                                             | `{ entries: SecretEntryView[], count }`    |
| `secret.set`     | `{ name, value?, purpose?, scope?: "all", delivery?: "env" \| "file" \| "http" \| "proxy", http?: { scheme, header?, username?, origins }, proxy?: { scheme, header?, username?, rules }, bots?: "all" \| string[], kind?: "secret" \| "login" \| "card" \| "contact", login?: { site, username, hosts?, exactHost?, totp?, alsoOn?, extraFields?: { label, value, hidden? }[] }, card?: { number, expMonth, expYear, cvc?, name?, billing? }, contact?: { name?, line1?, line2?, city?, region?, postalCode?, country?, phone?, email? } }` | `{ entry }`       |
| `secret.update`  | `{ name, scope?: "all", bots?: "all" \| string[], login?: { site?, username?, hosts?, exactHost?, alsoOn?, extraFields?: { label, value?, hidden? }[], totp?, clearTotp? }, card?: { expMonth?, expYear?, name?, billing? }, contact?: { name? \| "", line1? \| "", … }, proxy?: { scheme, header?, username?, rules } }` | `{ entry }`                                |
| `secret.delete`  | `{ name }`                                       | `{ ok: true }` (idempotent)                |
| `secret.answer`  | `{ requestId, action, value?, scope?: "all" \| "workspace", delivery?: "env" \| "file" \| "http" \| "proxy", http?: { scheme, header?, username?, origins }, proxy?: { scheme, header?, username?, rules }, bots?: "all" \| string[], login?: SecretLoginInput, card?: SecretCardInput, contact?: SecretContactFields }` | `{ ok: true }` |
| `secret.proxyApprovalAnswer` | `{ requestId, decision: "once" \| "add" \| "deny", sessionId? }` | `{ ok: true }` (settles a proxy access card; `add` persists its rule first) |
| `secret.proxyUses` | `{ entry?, limit? }` | `{ uses: SecretProxyUseView[] }` (read-only proxy audit ledger; no values/tokens/query) |
| `credential.useAnswer` | `{ requestId, decision: "allow" \| "deny", sessionId? }` | `{ ok: true }` (settles one per-use card/contact confirmation) |
| `code.answer`    | `{ requestId, action: "save" \| "cancel", value?, sessionId? }` | `{ ok: true }` (saves only in daemon memory; invalid codes keep the card open) |
| `browser.handoffAnswer` | `{ requestId, decision: "done" \| "decline", sessionId? }` | `{ ok: true }` |
| `secret.unlock`  | `{ passphrase }`                                 | `SecretStatus`                             |
| `secret.encrypt` | `{ passphrase }`                                 | `SecretStatus`                             |
| `secret.decrypt` | `{ passphrase }`                                 | `SecretStatus`                             |
| `secret.rephrase`| `{ current, next }`                              | `SecretStatus`                             |
| `secret.mcpGrants` | `{}`                                           | `{ servers: McpGrantView[] }`               |
| `secret.setMcpGrant` | `{ server, target, keys: string[] }`         | `{ servers: McpGrantView[] }`               |

Timestamps in `SecretEntryView` are epoch milliseconds. `secret.answer` saves
the value in the daemon before resolving the tool's promise, so the tool only
sees which action won. `"workspace"` resolves to the pending request's session
directory; `secret.set` refuses it because the settings page has no session
context. `secret.update` needs at least one of `scope`, `bots`, `login`, `card`,
`contact` or `proxy`: it widens a narrowed scope to `"all"`, sets the bot grant
(`"all"` or a non-empty, deduplicated list of at most 100 bot ids), edits a
login's non-secret half, a card's expiry/holder/billing contact, a contact's
fields or a proxy entry's routing rules (without changing its value).
`secret.set` and `secret.update` validate `bots` the same way; a card answer
defaults a new entry in a bot session to that bot, keeps a stored entry's bots
when the answer omits them, and `allow` adds the asking bot to a restricted
entry. A card/contact answer (`action:"save"`) carries `card` / `contact` and
persists through the same validation as `secret.set`; a card or contact can
only be replaced through its own kind, never as a plain secret. Unknown or
expired request ids fail with `Unknown secret request: <id>`.
No response, push, log or transcript contains a value. The passphrase is
equally absent from results and errors: `secret.unlock` reports the same text
for a wrong passphrase and a damaged wrapped key, and requires 8–1024 characters.

### Known limitations

- Values need at least 4 characters. A value shorter than 8 is redacted with a
  one-way marker and only where it stands alone (no letter or digit on either
  side): it is never restored in display context, and a value that appears
  inside a longer word is left intact on purpose. Values below 4 are rejected.
- Scope is `"all"` or workspace directories. A session outside every scoped
  root gets the allow card; narrowing an entry again needs saving it with the
  "this workspace" choice, because the settings page only widens.
- Bot grants are per entry and list bot ids. A deleted bot's id stays in an
  entry's list until someone edits the entry (the Vault shows the stale id so it
  can be removed). Bot names come from `bot.list`; when that read fails or the
  bot is gone, the raw id is shown.
- `alsoOn` matches an exact origin. A bare host argument is treated as
  `https://<host>` (default port), so a non-default port must be given as a
  full URL; an `http://` page never matches an `https://` extra origin.
- `fill_login`'s extra-field matching is lexical (label, aria-label, name, id,
  placeholder), not semantic; a page whose field is worded differently is
  reported as unmatched rather than guessed.
- Payment-card checks are structural only: 12–19 digits passing Luhn, a brand
  inferred from the leading digits, month 1–12 and year 2000–2100. No network
  verification is performed and an already-expired date is not refused locally.
- `fill_card` / `fill_contact` never submit: they fill fields and leave the
  purchase or form submission to the agent/person afterwards. Field matching is
  heuristic (autocomplete, input type, label); an unmatched field is reported,
  never guessed. A card's bound billing contact is read by the daemon when
  filling without re-checking that contact's own bot/scope grant (the card entry
  is checked); deleting it or clearing its postal code makes `fill_card` refuse.
- A `file` delivery's working copy persists until the entry is deleted or
  replaced; there is no per-file TTL yet. It is a plain owner-only file, so an
  administrator or another process running as the same user can read it. Binary
  values are written as UTF-8 text, so certificates and JSON are supported but
  binary blobs are not.
- The vault is outside session export and workspace file operations, but a
  profile backup or folder sync still copies `agent-secrets/` as-is, including
  `.master.key` or `.master.key.wrapped`. A wrapped key is useless without its
  passphrase, so copy the profile and the passphrase separately. There is no
  master-key rotation: changing the passphrase re-wraps the same key, so a key
  that may already be known stays in use, and a forgotten passphrase cannot be
  recovered.
- Unlocking is per process and in memory. Another process using the same agent
  directory (a second daemon, a TUI run) starts locked again, and an application
  restart asks for the passphrase again unless it comes from the environment.
  Bash injection begins as soon as that process unlocks; nothing else needs a
  restart.
- An entry whose envelope cannot be decrypted stays listed as unavailable.
  Save the value again through `request_secret` or Settings → Vault to repair
  it; do not edit the sidecar by hand.
- Deleting a secret removes it from disk and from future bash injection, but an
  obfuscator already live in a running session keeps replacing that old value
  for the session's lifetime. This is intentional: removing coverage could make
  an already-seen value provider-visible again.
- Bash's raw-output artifact is written by the executor before output
  redaction, so a command that echoes a value can leave it in that local
  artifact file. The value never enters the tool result, and the
  provider-boundary obfuscator (always active for agent secrets) still replaces
  it if the artifact is read back into the model context.
- The envelope and metadata writes are separate atomic writes. A crash between
  them can leave an orphaned encrypted value (invisible, harmless) or a listed
  name whose value is missing (reported as unavailable).

## Key files

- `packages/coding-agent/src/secrets/index.ts` -- loading, merging, env var collection
- `packages/coding-agent/src/secrets/obfuscator.ts` -- `SecretObfuscator` class, placeholder generation, message obfuscation
- `packages/coding-agent/src/secrets/regex.ts` -- regex literal parsing and compilation
- `packages/coding-agent/src/secrets/agent-store.ts` -- encrypted agent secret store, metadata sidecar, validation
- `packages/coding-agent/src/secrets/encrypted-store.ts` -- envelope crypto, master key file and passphrase wrapping
- `packages/coding-agent/src/secrets/agent-runtime.ts` -- session loading, dynamic obfuscator registration, bash env and output scrub
- `packages/coding-agent/src/tools/request-secret.ts` -- the interactive secret card tool
- `packages/coding-agent/src/tools/secret-request.ts` -- local HTTPS request tool using a stored HTTP secret
- `packages/coding-agent/src/secrets/http-injection.ts` -- HTTP injection validation, origin allowlist, auth header injection and bounded redirects
- `packages/coding-agent/src/tools/list-secrets.ts` -- metadata-only listing tool
- `packages/coding-agent/src/daemon/services/secret-service.ts` -- `secret.*` RPC implementation
- `packages/coding-agent/src/daemon/approval-bridge.ts` -- secret card pending table, timeout and settlement
- `packages/wire/src/secret.ts` -- daemon/GUI secret contract
- `packages/coding-agent/src/config/settings-schema.ts` -- `secrets.enabled` setting definition

## See also

- [`auth-broker-gateway.md`](./auth-broker-gateway.html) -- remote credential vault and forward-proxy that keep provider OAuth refresh tokens and access tokens off developer hosts entirely (complementary to in-process obfuscation).
