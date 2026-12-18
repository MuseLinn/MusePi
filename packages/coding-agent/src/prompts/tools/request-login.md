Ask the user to save a website sign-in you need, so you can sign in without ever seeing the password.

Use this when a task needs an account on a site the browser tool is on and no saved login covers it. The tool takes a NAME, the SITE and a one-line PURPOSE, plus two optional lists:

- `extraFields`: labels of extra form fields the sign-in needs besides username, password and one-time code, e.g. `["Account ID"]`. At most 6; each label is trimmed, at most 40 characters, unique ignoring case, and may not be username, password or one-time code. The card asks the user for a value for each; values are stored encrypted and only typed into the page.
- `alsoOn`: extra exact https origins this login should also fill on, e.g. `["https://accounts.example.com"]`. At most 10, https only, normalised to the origin; a page matches only when scheme, host and port are identical — subdomains never match. The card shows them read-only.

- A card appears in the conversation with a small form: the site, a username, the password, an optional 2FA setup key, and one input per extra field. The user fills it; you never see any of it.
- When a login for that site and this workspace already exists and is granted to the bot you act for, the tool returns immediately without a card. When one exists but only the workspace scope or the bot grant blocks it, the card asks to allow it instead of asking for the password again.
- Read-only external provider logins (1Password, Bitwarden, Bitwarden Secrets Manager) also match by site/host. When one is readable and granted to the bot you act for, the tool returns it without opening a card; if it is restricted, the allow card adds only the asking bot to that provider item. Provider login material (username, password, 2FA code) is fetched only by `fill_login` at fill time and never enters a tool result. A locked or unavailable provider returns its fixed error; with no match, the card shows a hint to connect a provider in Settings → Vault.
- When this session belongs to a bot, the card defaults the grant to that bot (the user may choose all bots). Saved logins stay restricted to the bots the user allows; a subagent inherits its parent's bot identity.
- After saving, sign in with the browser tool: `action: "fill_login"` and the login NAME. The browser types the username, the password, a current one-time code when stored, and any extra fields it can match by label into the page itself. The values never reach you, a tool result, or a transcript.
- Never ask the user to paste a password or a one-time code into chat, and never try to read one from the page: the page will show it to the browser, not to you.
- If the user declines, continue without signing in or ask what they prefer. Do not retry the same request.

NAMES use A-Z, 0-9 and _ and start with a letter. Pick one that says what the account is for, such as ACME_PORTAL.
