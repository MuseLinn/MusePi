/**
 * Agent-secret wire contract (daemon ↔ GUI).
 *
 * Values travel in exactly one direction: GUI → daemon on `secret.answer` /
 * `secret.set`. No result, push or list shape ever carries a value.
 *
 * Scope is the authorization half: `"all"` means every session, a directory
 * list means only sessions whose working directory sits at or under one of
 * those roots. The GUI never sends a path — it asks for `"workspace"` and the
 * daemon resolves it from the pending request's session.
 */

export type SecretScope = "all" | string[];

/**
 * Which bots a credential is granted to.
 *
 * `"all"` means every bot (and every user session); a list of bot ids means
 * only those bots. A session with no bot identity (the user's own workbench
 * session) may always use the entry — this restricts bots, not the owner.
 */
export type SecretBots = "all" | string[];

/** How a saved value reaches the agent: a bash environment variable, a
 *  private file whose path it is told, an HTTP header injected by the local
 *  tool (`secret_request`), or a local HTTPS credential proxy that gives the
 *  child only a per-grant fake value. `file` values are never exported; `http`
 *  values never leave the store except into a request header made by the
 *  daemon; `proxy` values never leave the daemon proxy and never enter a
 *  child env/file. */
export type SecretDelivery = "env" | "file" | "http" | "proxy";

/** Methods a proxy rule may allow. CONNECT/TRACE are intentionally absent. */
export type SecretProxyMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";

/** One exact host + optional path prefix + explicit methods rule. */
export interface SecretProxyRule {
	/** Exact lowercase DNS host: no wildcard, userinfo, port, path or IP literal. */
	host: string;
	/** Optional path prefix, default "/"; starts with "/", no query/fragment. */
	pathPrefix?: string;
	/** At least one allowed HTTP method. */
	methods: SecretProxyMethod[];
}

/** Non-secret proxy-routing metadata for a `proxy` delivery entry. */
export interface SecretProxyConfig {
	/** Which authentication header shape the proxy injects. */
	scheme: "bearer" | "header" | "basic";
	/** Required for `header`: the exact header name to inject. */
	header?: string;
	/** Required for `basic`: the username half of the Basic credential. */
	username?: string;
	/** Exact HTTPS host/443/path/method allowlist, 1..20 rules. */
	rules: SecretProxyRule[];
}

/** The exact rule a proxy approval card proposes to save for one request. */
export interface SecretProxyProposedRule {
	host: string;
	pathPrefix: string;
	methods: SecretProxyMethod[];
}

/** Non-secret HTTP-injection metadata for an `http` delivery entry. */
export interface SecretHttpConfig {
	/** Which authentication header shape the caller receives. */
	scheme: "bearer" | "header" | "basic";
	/** Required for `header`: the exact header name to inject. */
	header?: string;
	/** Required for `basic`: the username half of the Basic credential. */
	username?: string;
	/** Exact https origins (scheme + host + port), 1..10, deduplicated. */
	origins: string[];
}

/** What the user picked in the card: every session, or the asking workspace. */
export type SecretScopeChoice = "all" | "workspace";

/**
 * What kind of credential an entry holds.
 *
 * The distinction is not cosmetic: a `secret` reaches the agent (as an env var
 * or a private file), while a `login`, a `card` and a `contact` never do — the
 * agent asks for their fields to be typed into a browser form and the store
 * types them. Keeping them one type with no delivery would let a password or
 * a card number be exported by mistake.
 */
export type SecretKind = "secret" | "login" | "card" | "contact";

/** Card networks recognised from the number's leading digits. */
export type SecretCardBrand = "visa" | "mastercard" | "amex" | "discover" | "unionpay" | "other";

/** Non-sensitive card metadata: never the number or the CVC. */
export interface SecretCardView {
	brand: SecretCardBrand;
	/** Last four digits only. */
	last4: string;
	expMonth: number;
	expYear: number;
	/** Name on the card, when recorded. */
	name?: string;
	/** Name of the saved contact used for billing (postal code), when bound. */
	billing?: string;
}

/** A card as typed in a form; the number and CVC stay in the encrypted envelope. */
export interface SecretCardInput {
	number: string;
	expMonth: number;
	expYear: number;
	cvc?: string;
	name?: string;
	/** Saved contact name whose postal code is the card's billing postal code. */
	billing?: string;
}

/** Metadata-only edit of a saved card: the number and CVC are never changed here. */
export interface SecretCardUpdate {
	expMonth?: number;
	expYear?: number;
	/** Empty string clears the recorded cardholder name. */
	name?: string;
	/** Empty string or null clears the billing contact binding. */
	billing?: string | null;
}

/** The nine contact/address fields. All optional, at least one non-empty. */
export interface SecretContactFields {
	name?: string;
	line1?: string;
	line2?: string;
	city?: string;
	region?: string;
	postalCode?: string;
	country?: string;
	phone?: string;
	email?: string;
}

/** Contact overview shown in lists: never the field values. */
export interface SecretContactView {
	/** The person's or place's name, when recorded. */
	name?: string;
	hasAddress: boolean;
	hasPhone: boolean;
	hasEmail: boolean;
}

/**
 * Edit a saved contact's fields. A key with a non-empty string sets the field,
 * a key with `""` deletes it, and an omitted key keeps the stored value.
 */
export type SecretContactUpdate = Partial<Record<keyof SecretContactFields, string>>;

/** One extra field a login form collects besides username/password/code. */
export interface SecretLoginFieldView {
	label: string;
	/** Masked in the vault UI; the value is never in this view. */
	hidden: boolean;
}

/** The non-secret half of a saved login, shown in lists and on cards. */
export interface SecretLoginView {
	/** Registrable site, e.g. `example.com`. */
	site: string;
	/** Hosts the sign-in page was seen on. */
	hosts: string[];
	/** Fill only on `hosts`, never elsewhere on the site. */
	exactHost: boolean;
	username: string;
	/** A TOTP setup key is stored, so the one-time code can be typed too. */
	hasTotp: boolean;
	/** Extra exact https origins this login also fills on (never subdomains). */
	alsoOn: string[];
	/** Extra fields the login form collects; labels and masking only, never values. */
	extraFields: SecretLoginFieldView[];
}

/** External credential providers MusePi can project read-only entries from. */
export type SecretProviderKind = "onepassword" | "bitwarden" | "bitwarden-secrets";

/** The read-only source attached to a projected provider entry. */
export interface SecretProviderSource {
	provider: SecretProviderKind;
	label: string;
	vault?: string;
}

/** Metadata the settings page and `secret.list` can show. */
export interface SecretEntryView {
	name: string;
	purpose: string;
	scope: SecretScope;
	/** `secret` for a value the agent uses; `login` for a sign-in it only fills. */
	kind: SecretKind;
	/** Which bots may use this entry; missing on old data reads as `"all"`. */
	bots: SecretBots;
	/** Present when this entry is projected read-only from an external provider. */
	source?: SecretProviderSource;
	readOnly?: boolean;
	/** Provider entries: readable in the last snapshot (provider ready and item readable). */
	readable?: boolean;
	/** Present exactly when `kind` is `login`. */
	login?: SecretLoginView;
	/** Present exactly when `kind` is `card`. Never the number or CVC. */
	card?: SecretCardView;
	/** Present exactly when `kind` is `contact`. Never the field values. */
	contact?: SecretContactView;
	delivery: SecretDelivery;
	/** Present exactly when `delivery` is `http` (never for a login). */
	http?: SecretHttpConfig;
	/** Present exactly when `delivery` is `proxy`; non-secret routing rules. */
	proxy?: SecretProxyConfig;
	/** Epoch ms. */
	createdAt: number;
	/** Epoch ms. */
	updatedAt: number;
	/** Epoch ms; absent until the value was first injected into a bash call. */
	lastUsedAt?: number;
}

/** One configured external provider connection, as the Vault page reads it. */
export interface SecretProviderStatusView {
	kind: SecretProviderKind;
	label: string;
	state: "disconnected" | "connecting" | "ready" | "locked" | "error";
	connected: boolean;
	error?: string;
	accountHint?: string;
	lastSyncAt?: number;
	itemCount?: number;
	vaults?: ReadonlyArray<{ id: string; label: string; count?: number }>;
}

export interface SecretProvidersResult {
	providers: SecretProviderStatusView[];
}

/** One-way GUI → daemon connection credentials; never echoed in a result. */
export type SecretProviderConnectParams =
	| { kind: "onepassword"; token: string }
	| {
			kind: "bitwarden";
			server: string;
			email?: string;
			clientId: string;
			clientSecret: string;
			masterPassword: string;
	  }
	| { kind: "bitwarden-secrets"; server?: string; accessToken: string };

export interface SecretProviderConnectResult {
	provider: SecretProviderStatusView;
}

export interface SecretProviderRefreshParams {
	kind: SecretProviderKind;
}

export interface SecretProviderRefreshResult {
	provider: SecretProviderStatusView;
}

export interface SecretProviderDisconnectParams {
	kind: SecretProviderKind;
}

export interface SecretProviderDisconnectResult {
	provider: SecretProviderStatusView;
}

export interface SecretProviderSetBotsParams {
	/** Projected read-only provider entry name from `secret.list`. */
	name: string;
	bots: SecretBots;
}

export interface SecretProviderSetBotsResult {
	entry: SecretEntryView;
}

export interface SecretStatus {
	mode: "encrypted";
	count: number;
	/** How the master key is stored: a plain key file, or wrapped by a passphrase. */
	protectedBy?: "key-file" | "passphrase";
	/** True when a passphrase is required and this process has not unlocked the store. */
	locked?: boolean;
	reason?: "missing-passphrase" | "wrong-passphrase" | "passphrase-source";
	/**
	 * The connector token store, which follows the same passphrase as the vault.
	 * A locked vault leaves connector tokens unreadable, so the page can say the
	 * protection covers both instead of implying it covers only one.
	 */
	connectors?: {
		protectedBy: "key-file" | "passphrase";
		locked: boolean;
	};
}

/** Set, unlock, or remove the optional passphrase protection. */
export interface SecretPassphraseParams {
	passphrase: string;
}

/** Replace the passphrase that wraps the master key; the old one proves the change. */
export interface SecretRephraseParams {
	current: string;
	next: string;
}

export interface SecretListResult {
	entries: SecretEntryView[];
	count: number;
}

/** One MCP server's permission to read vault entries. */
export interface McpGrantView {
	server: string;
	/** Fingerprint of the endpoint the user approved; a changed endpoint does not inherit it. */
	target: string;
	keys: string[];
}

export interface SecretMcpGrantsResult {
	servers: McpGrantView[];
}

/** Replace one server's key list; an empty list revokes the server. */
export interface SecretSetMcpGrantParams {
	server: string;
	target: string;
	keys: string[];
}

/** One extra login-form field on its way in; `value` stays in the vault. */
export interface SecretLoginFieldInput {
	label: string;
	/** Required on `secret.set`; on `secret.update` omit to keep the stored value of an existing label. */
	value?: string;
	/** Masked in the vault UI; defaults to true. */
	hidden?: boolean;
}

/** The fields a saved login stores besides its password. */
export interface SecretLoginInput {
	site: string;
	hosts?: string[];
	exactHost?: boolean;
	username: string;
	/** A `otpauth://` URI or a bare base32 setup key. Its code is typed, never returned. */
	totp?: string;
	/** Extra exact https origins this login also fills on (at most 10, never subdomains). */
	alsoOn?: string[];
	/** Extra fields the form collects (at most 6); omitted keeps the stored ones, given replaces them. */
	extraFields?: SecretLoginFieldInput[];
}

/**
 * Metadata-only edit of a saved login (`secret.update`).
 *
 * Omitted fields keep their stored value. `extraFields` is a full replacement
 * list: an existing label may omit `value` to keep the stored one, a new label
 * must carry a value, and a label left out is deleted together with its value.
 * The password is never changed here — that stays `secret.set`.
 */
export interface SecretLoginUpdate {
	site?: string;
	username?: string;
	hosts?: string[];
	exactHost?: boolean;
	alsoOn?: string[];
	extraFields?: SecretLoginFieldInput[];
	/** Replace the stored TOTP setup key. */
	totp?: string;
	/** Remove the stored TOTP setup key. */
	clearTotp?: boolean;
}

export interface SecretSetParams {
	name: string;
	/** The secret value or login password. Not used for `card` / `contact` entries. */
	value?: string;
	purpose?: string;
	/** Omitted keeps the stored scope (or `"all"` for a new entry). */
	scope?: SecretScopeChoice;
	/** Omitted keeps the stored delivery (or `"env"` for a new entry). */
	delivery?: SecretDelivery;
	/** Omitted keeps the stored bots (or `"all"` for a new entry). */
	bots?: SecretBots;
	/** Required for a new `http` delivery; only valid with `delivery: "http"`. */
	http?: SecretHttpConfig;
	/** Required for a new `proxy` delivery; only valid with `delivery: "proxy"`. */
	proxy?: SecretProxyConfig;
	/** `login` / `card` / `contact` entries carry their own payload and ignore `delivery`. */
	kind?: SecretKind;
	login?: SecretLoginInput;
	card?: SecretCardInput;
	contact?: SecretContactFields;
}

export interface SecretSetResult {
	entry: SecretEntryView;
}

/**
 * Change an entry's authorization or non-secret metadata without touching its
 * secret value: widen `scope` to every session, set `bots`, edit a login's
 * non-secret half, a card's expiry/holder/billing contact, or a contact's
 * fields. At least one of `scope`, `bots`, `login`, `card`, `contact` is required.
 */
export interface SecretUpdateParams {
	name: string;
	scope?: "all";
	bots?: SecretBots;
	login?: SecretLoginUpdate;
	card?: SecretCardUpdate;
	contact?: SecretContactUpdate;
	/** Replace proxy routing metadata without touching the stored value. */
	proxy?: SecretProxyConfig;
}

export interface SecretUpdateResult {
	entry: SecretEntryView;
}

export interface SecretDeleteParams {
	name: string;
}

export interface SecretDeleteResult {
	ok: true;
}

/** Push while a `request_secret` tool call is parked on user input. */
export interface SecretRequestPayload {
	requestId: string;
	name: string;
	purpose: string;
	/** `fill` asks for a value; `allow` extends scope; `login` asks for a sign-in; `card` / `contact` collect one. */
	kind: "fill" | "allow" | "login" | "card" | "contact";
	delivery: SecretDelivery;
	/** HTTP-injection configuration for an `http` request (origins shown on the card). */
	http?: SecretHttpConfig;
	/** Proxy routing metadata for a `proxy` request proposal. */
	proxy?: SecretProxyConfig;
	/** For `login`: the site the agent is on, so the card can prefill it. */
	site?: string;
	/** Optional https:// page where the user can obtain the credential. */
	helpUrl?: string;
	/** For `login`: extra field labels the form should collect (labels only, no values). */
	extraFields?: Array<{ label: string; hidden?: boolean }>;
	/** For `login`: extra exact origins this login also fills on (shown read-only on the card). */
	alsoOn?: string[];
	/** For `card`: saved contacts the card may bind as its billing contact. */
	billingContacts?: string[];
	/** For `card`: a billing contact the request proposes to preselect. */
	billing?: string;
	/** The asking session's bot, when it is a bot: the card defaults the grant to this bot. */
	botId?: string;
	botName?: string;
	/** Optional empty-state hint when no external provider entry is available. */
	providerHint?: string;
	/** Saved entries the user may pick instead of typing a new value. */
	alternatives?: SecretAlternativeView[];
}

/** One reusable entry a card offers under "Use a saved one". Never a value. */
export interface SecretAlternativeView {
	name: string;
	purpose: string;
	/** For a login: its site. */
	site?: string;
	username?: string;
	/** Present when the alternative is a read-only external provider entry. */
	source?: SecretProviderSource;
	readOnly?: boolean;
}

/** Settlement broadcast so other cards clear after the first answer. */
export interface SecretRequestEndPayload {
	requestId: string;
}

export interface SecretAnswerParams {
	requestId: string;
	action: "save" | "allow" | "cancel";
	/** Required for `save`; never echoed back. */
	value?: string;
	/** `save` records this scope; `allow` ignores it and uses the request's workspace. */
	scope?: SecretScopeChoice;
	/** `save` records this delivery; `allow` keeps the entry's own. */
	delivery?: SecretDelivery;
	/** HTTP-injection configuration for an `http` save; omitted keeps the pending request's. */
	http?: SecretHttpConfig;
	/** Proxy configuration for a `proxy` save; only valid with delivery `proxy`. */
	proxy?: SecretProxyConfig;
	/** For a login card: the sign-in the form collected. */
	login?: SecretLoginInput;
	/** For a card card: the payment card the form collected. */
	card?: SecretCardInput;
	/** For a contact card: the contact fields the form collected. */
	contact?: SecretContactFields;
	/** `save` records this grant; omitted keeps a stored entry's bots, or defaults a bot session's new entry to that bot. */
	bots?: SecretBots;
	/** With `allow`: the saved entry the user picked instead of typing a value. */
	picked?: string;
	/** Optional when request ids are already unique across live sessions. */
	sessionId?: string;
}

export interface SecretAnswerResult {
	ok: true;
}

/**
 * Push while a local credential proxy is about to forward a request whose
 * configured auth header carries one grant's fake value to a destination
 * outside that entry's allowlist. Answer via `secret.proxyApprovalAnswer`.
 * Carries no secret value, fake value, grant token or request body.
 */
export interface SecretProxyApprovalPayload {
	requestId: string;
	grantId: string;
	sessionId: string;
	botId?: string;
	botName?: string;
	entryName: string;
	/** Non-sensitive purpose summary of the entry, for the card. */
	purpose?: string;
	method: SecretProxyMethod;
	host: string;
	/** Pathname without query or fragment, at most 2048 chars. */
	path: string;
	proposedRule: SecretProxyProposedRule;
	timeoutMs: number;
	createdAt: number;
}

/** Settlement broadcast so other proxy approval cards clear after one answer. */
export interface SecretProxyApprovalEndPayload {
	requestId: string;
}

export interface SecretProxyApprovalAnswerParams {
	requestId: string;
	decision: "once" | "add" | "deny";
	/** Optional when request ids are already unique across live sessions. */
	sessionId?: string;
}

export interface SecretProxyApprovalAnswerResult {
	ok: true;
}

/** One row of the read-only proxy usage ledger (`secret.proxyUses`). */
export interface SecretProxyUseView {
	id: number;
	ts: number;
	grantId: string;
	sessionId?: string;
	botId?: string;
	botName?: string;
	toolCallId?: string;
	actorKind: "user" | "bot" | "subagent" | "unknown";
	entryName: string;
	scheme?: string;
	host?: string;
	port?: number;
	method?: string;
	/** Pathname only: never a query, fragment or secret value. */
	path?: string;
	outcome: string;
	approvalId?: string;
	ruleIndex?: number;
	statusCode?: number;
	durationMs?: number;
	bytesOut?: number;
	bytesIn?: number;
}

export interface SecretProxyUsesParams {
	entry?: string;
	limit?: number;
}

export interface SecretProxyUsesResult {
	uses: SecretProxyUseView[];
}

/**
 * A `connector_catalog` action `request`, pushed while the tool call waits.
 *
 * The card decides only whether to connect: enabling runs the same
 * `connectors.connect` the settings page uses, inside the parked tool call, so
 * a card can never put the session in a state the UI could not reach.
 */
export interface ConnectorRequestPayload {
	requestId: string;
	/** Catalog id, exactly as the catalog reports it. */
	id: string;
	name: string;
	/** Why the agent wants it, in its own words. */
	purpose: string;
	authMode: "oauth" | "none" | "token";
}

/** Settlement broadcast so other cards clear after the first answer. */
export interface ConnectorRequestEndPayload {
	requestId: string;
}

export interface ConnectorRequestAnswerParams {
	requestId: string;
	decision: "connect" | "decline";
	/** Optional when request ids are already unique across live sessions. */
	sessionId?: string;
}

export interface ConnectorRequestAnswerResult {
	ok: true;
}
