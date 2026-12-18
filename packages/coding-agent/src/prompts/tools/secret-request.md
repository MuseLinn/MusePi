Call an HTTPS endpoint with a stored secret whose delivery is `http`.

The value is decrypted only inside this local tool and placed in the configured authentication header; it is never returned in the result, transcript or provider context.

- `name` is a stored secret from `list_secrets` with `delivery: "http"`. Ask with `request_secret` (and `delivery: "http"` plus its `http` configuration) when the credential is missing.
- `url` must be `https://` and its exact origin must be one of the origins configured on the secret (scheme, host and port all exact; subdomains, `http://` and credentials in the URL are refused).
- `method` defaults to GET; GET, POST, PUT, PATCH, DELETE and HEAD are accepted. `body` is optional for methods other than GET/HEAD.
- The local tool injects the authentication header: `Authorization: Bearer <value>` for `bearer`, the configured header for `header`, or `Authorization: Basic base64(username:value)` for `basic`. Your `headers` are sent too, but must not override that authentication header (case-insensitive); attempting to do so is refused. Request headers and the value are never returned.
- Cross-origin redirects are refused; same-origin redirects are followed at most five times. Requests time out after 30 seconds and response bodies are capped at 1 MiB (a truncation note is included).
- The response shows the status and body, with stored secret values redacted from the body. A non-HTTP, missing, locked, out-of-scope or bot-ungranted secret produces a clear error instead of making a request; ask with `request_secret` to extend scope or the bot grant.

Use this tool instead of asking the user to paste an API key into chat or trying to read the vault value yourself.
