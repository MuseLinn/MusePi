/**
 * W537 — local proxy delivery: UI-side narrow types, validation and formatting.
 *
 * Backend contract follows W535 §3.2/§3.8 (`proxy` delivery + `secret.proxyUses`).
 * Nothing here talks to the daemon; the Vault page builds the payload and the
 * backend team wires the matching truth. Keeping the types local lets the UI
 * land before the wire package adds `SecretDelivery = … | "proxy"`.
 */

export type SecretProxyMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";

export const PROXY_METHODS: readonly SecretProxyMethod[] = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

export const PROXY_MAX_RULES = 20;
const PROXY_MAX_HOST = 253;
const PROXY_MAX_PATH = 2048;
const PROXY_MAX_HEADER = 128;
const PROXY_MAX_USERNAME = 200;

export type SecretProxyScheme = "bearer" | "header" | "basic";

export interface SecretProxyRule {
	/** Exact lowercase DNS host: no wildcard, scheme, port, path or IP literal. */
	host: string;
	/** Path prefix starting with `/`; absent means `/`. */
	pathPrefix?: string;
	/** One or more HTTP methods; never wildcarded. */
	methods: SecretProxyMethod[];
}

export interface SecretProxyConfig {
	scheme: SecretProxyScheme;
	header?: string;
	username?: string;
	rules: SecretProxyRule[];
}

/** Form-side rule draft: every field is the raw string the input holds. */
export interface ProxyRuleDraft {
	host: string;
	pathPrefix: string;
	methods: SecretProxyMethod[];
}

export interface ProxyFieldDraft {
	scheme: SecretProxyScheme;
	header: string;
	username: string;
	rules: ProxyRuleDraft[];
}

export type ProxyRuleErrorCode = "hostRequired" | "hostInvalid" | "pathInvalid" | "methodsRequired" | "duplicate";
type ProxyFieldErrorCode = "headerRequired" | "headerInvalid" | "usernameRequired" | "usernameInvalid";
type ProxyGeneralErrorCode = "rulesRequired" | "rulesTooMany";

interface ProxyRuleErrors {
	host?: ProxyRuleErrorCode;
	path?: ProxyRuleErrorCode;
	methods?: ProxyRuleErrorCode;
}

export interface ProxyDraftErrors {
	header?: ProxyFieldErrorCode;
	username?: ProxyFieldErrorCode;
	general?: ProxyGeneralErrorCode;
	rules: ProxyRuleErrors[];
}

export interface ProxyValidationResult {
	config?: SecretProxyConfig;
	errors: ProxyDraftErrors;
}

export function emptyProxyRuleDraft(): ProxyRuleDraft {
	return { host: "", pathPrefix: "", methods: ["GET"] };
}

export function emptyProxyFieldDraft(): ProxyFieldDraft {
	return { scheme: "bearer", header: "", username: "", rules: [emptyProxyRuleDraft()] };
}

function proxyRuleDraftFromView(rule: SecretProxyRule): ProxyRuleDraft {
	return {
		host: rule.host,
		pathPrefix: rule.pathPrefix && rule.pathPrefix !== "/" ? rule.pathPrefix : "",
		methods: [...rule.methods],
	};
}

export function proxyFieldDraftFromView(config: SecretProxyConfig | undefined): ProxyFieldDraft {
	if (!config) return emptyProxyFieldDraft();
	return {
		scheme: config.scheme,
		header: config.header ?? "",
		username: config.username ?? "",
		rules: config.rules.length > 0 ? config.rules.map(proxyRuleDraftFromView) : [emptyProxyRuleDraft()],
	};
}

const IPV4_LITERAL = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const FORBIDDEN_HEADERS = new Set([
	"connection",
	"keep-alive",
	"proxy-authenticate",
	"proxy-authorization",
	"proxy-connection",
	"te",
	"trailer",
	"transfer-encoding",
	"upgrade",
	"content-length",
	"host",
]);

function hasControl(value: string): boolean {
	for (let index = 0; index < value.length; index++) {
		const code = value.charCodeAt(index);
		if (code < 0x20 || code === 0x7f) return true;
	}
	return false;
}

/** Normalize and validate an exact public DNS host. Returns null when invalid. */
export function normalizeProxyHost(raw: string): string | null {
	let value = raw.trim().toLowerCase();
	if (value.endsWith(".")) value = value.slice(0, -1);
	if (value === "" || value.length > PROXY_MAX_HOST) return null;
	if (hasControl(value) || /\s/.test(value)) return null;
	if (/[:/\\@?#*[\]%]/.test(value)) return null;
	if (IPV4_LITERAL.test(value)) return null;
	if (value === "localhost" || value.endsWith(".localhost") || value.endsWith(".local")) return null;
	const labels = value.split(".");
	if (labels.length < 2) return null;
	if (!labels.every(label => DNS_LABEL.test(label))) return null;
	if (!/^[a-z]{2,}$/.test(labels[labels.length - 1] ?? "")) return null;
	return value;
}

/** Normalize a proxy path prefix (leading `/`, no trailing slash except `/`). */
export function normalizeProxyPathPrefix(raw: string): string | null {
	const trimmed = raw.trim();
	if (trimmed === "") return "/";
	if (trimmed.length > PROXY_MAX_PATH) return null;
	if (hasControl(trimmed) || /\s/.test(trimmed)) return null;
	if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return null;
	if (trimmed.includes("\\") || trimmed.includes("?") || trimmed.includes("#")) return null;
	if (/%2f|%5c|%2e/i.test(trimmed)) return null;
	const segments = trimmed.split("/");
	for (const segment of segments) {
		if (segment === "." || segment === "..") return null;
	}
	let normalized = trimmed.replace(/\/+$/, "");
	if (normalized === "") normalized = "/";
	return normalized;
}

export function normalizeProxyMethods(raw: readonly string[]): SecretProxyMethod[] {
	const selected = new Set<SecretProxyMethod>();
	for (const item of raw) {
		const upper = item.trim().toUpperCase() as SecretProxyMethod;
		if (PROXY_METHODS.includes(upper)) selected.add(upper);
	}
	return PROXY_METHODS.filter(method => selected.has(method));
}

export function proxyHostError(raw: string): ProxyRuleErrorCode | undefined {
	const trimmed = raw.trim();
	if (trimmed === "") return "hostRequired";
	if (normalizeProxyHost(trimmed) === null) return "hostInvalid";
	return undefined;
}

export function proxyPathError(raw: string): ProxyRuleErrorCode | undefined {
	if (raw.trim() === "") return undefined;
	return normalizeProxyPathPrefix(raw) === null ? "pathInvalid" : undefined;
}

function proxyMethodsError(methods: readonly SecretProxyMethod[]): ProxyRuleErrorCode | undefined {
	const normalized = normalizeProxyMethods(methods);
	if (normalized.length === 0) return "methodsRequired";
	return undefined;
}

function validateProxyRuleDraft(draft: ProxyRuleDraft): { rule?: SecretProxyRule; errors: ProxyRuleErrors } {
	const host = proxyHostError(draft.host);
	const path = proxyPathError(draft.pathPrefix);
	const methods = proxyMethodsError(draft.methods);
	if (host || path || methods) {
		return {
			errors: {
				...(host ? { host } : {}),
				...(path ? { path } : {}),
				...(methods ? { methods } : {}),
			},
		};
	}
	const pathPrefix = normalizeProxyPathPrefix(draft.pathPrefix) ?? "/";
	return {
		rule: {
			host: normalizeProxyHost(draft.host) ?? "",
			...(pathPrefix !== "/" ? { pathPrefix } : {}),
			methods: normalizeProxyMethods(draft.methods),
		},
		errors: {},
	};
}

function proxyHeaderError(raw: string): ProxyFieldErrorCode | undefined {
	const value = raw.trim();
	if (value === "") return "headerRequired";
	if (value.length > PROXY_MAX_HEADER || !HEADER_NAME.test(value)) return "headerInvalid";
	const lower = value.toLowerCase();
	if (FORBIDDEN_HEADERS.has(lower) || lower.startsWith("proxy-")) return "headerInvalid";
	return undefined;
}

function proxyUsernameError(raw: string): ProxyFieldErrorCode | undefined {
	const value = raw.trim();
	if (value === "") return "usernameRequired";
	if (value.length > PROXY_MAX_USERNAME || hasControl(value) || value.includes(":")) return "usernameInvalid";
	return undefined;
}

/** Validate the full proxy field block into a normalized `proxy` config. */
export function validateProxyDraft(draft: ProxyFieldDraft): ProxyValidationResult {
	const errors: ProxyDraftErrors = { rules: draft.rules.map(() => ({})) };
	let failed = false;
	if (draft.scheme === "header") {
		const error = proxyHeaderError(draft.header);
		if (error) {
			errors.header = error;
			failed = true;
		}
	}
	if (draft.scheme === "basic") {
		const error = proxyUsernameError(draft.username);
		if (error) {
			errors.username = error;
			failed = true;
		}
	}
	if (draft.rules.length === 0) {
		errors.general = "rulesRequired";
		failed = true;
	} else if (draft.rules.length > PROXY_MAX_RULES) {
		errors.general = "rulesTooMany";
		failed = true;
	}
	const seen = new Map<string, number>();
	const rules: SecretProxyRule[] = [];
	for (const [index, row] of draft.rules.entries()) {
		const result = validateProxyRuleDraft(row);
		if (result.errors.host || result.errors.path || result.errors.methods || !result.rule) {
			errors.rules[index] = result.errors;
			failed = true;
			continue;
		}
		const key = `${result.rule.host}|${result.rule.pathPrefix ?? "/"}`;
		const first = seen.get(key);
		if (first !== undefined) {
			errors.rules[index] = { ...errors.rules[index], host: "duplicate" };
			failed = true;
			continue;
		}
		seen.set(key, index);
		rules.push(result.rule);
	}
	if (failed) return { errors };
	return {
		config: {
			scheme: draft.scheme,
			...(draft.scheme === "header" ? { header: draft.header.trim() } : {}),
			...(draft.scheme === "basic" ? { username: draft.username.trim() } : {}),
			rules,
		},
		errors,
	};
}

/** `api.github.com /v1/* · GET,POST` — one rule on one line. */
export function proxyRuleSummary(rule: SecretProxyRule): string {
	const prefix = rule.pathPrefix && rule.pathPrefix !== "/" ? rule.pathPrefix : "";
	const path = prefix === "" ? "" : prefix.endsWith("/") ? ` ${prefix}*` : ` ${prefix}/*`;
	return `${rule.host}${path} · ${rule.methods.join(",")}`;
}

/** First rule summary plus `+N` for the rest (`… +2`). */
export function proxyRulesSummary(rules: readonly SecretProxyRule[] | undefined): string {
	if (!rules || rules.length === 0) return "";
	const first = proxyRuleSummary(rules[0]!);
	return rules.length > 1 ? `${first} +${rules.length - 1}` : first;
}

/** One read-only proxy-audit row, already stripped of anything except the
 *  columns the Vault shows (no value/query/header/body fields exist here). */
export interface SecretProxyUse {
	ts: number;
	entryName: string;
	host: string;
	method: string;
	outcome: string;
	actorKind?: string;
	botId?: string;
	botName?: string;
	sessionId?: string;
	statusCode?: number;
	durationMs?: number;
}

const PROXY_USE_METHODS = new Set<string>(PROXY_METHODS);
const PROXY_USE_OUTCOMES = new Set([
	"attempt",
	"injected",
	"allowed_once",
	"rule_added",
	"denied",
	"timeout",
	"no_rule_forward_fake",
	"ambiguous",
	"unavailable",
	"upstream_error",
	"response_blocked",
	"unsupported_response_encoding",
	"audit_failed",
	"redirected",
]);

function asString(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** Narrow an RPC / fixture payload into display rows. Returns null when the
 *  payload does not carry a `uses` array (older daemon / backend not wired). */
export function proxyUsesFromPayload(raw: unknown): SecretProxyUse[] | null {
	let source: unknown = raw;
	if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
		source = (raw as { uses?: unknown }).uses;
	}
	if (!Array.isArray(source)) return null;
	const out: SecretProxyUse[] = [];
	for (const item of source) {
		if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
		const row = item as Record<string, unknown>;
		const ts = typeof row.ts === "number" && Number.isFinite(row.ts) ? row.ts : undefined;
		const entryName = asString(row.entryName);
		const host = asString(row.host);
		const rawMethod = asString(row.method)?.toUpperCase();
		const rawOutcome = asString(row.outcome);
		if (ts === undefined || !entryName || !host || !rawMethod || !rawOutcome) continue;
		const method = PROXY_USE_METHODS.has(rawMethod) ? rawMethod : "OTHER";
		const outcome = PROXY_USE_OUTCOMES.has(rawOutcome) ? rawOutcome : "other";
		const actorKind = asString(row.actorKind);
		const botId = asString(row.botId);
		const botName = asString(row.botName);
		const sessionId = asString(row.sessionId);
		const statusCode =
			typeof row.statusCode === "number" && Number.isFinite(row.statusCode) ? Math.trunc(row.statusCode) : undefined;
		const durationMs =
			typeof row.durationMs === "number" && Number.isFinite(row.durationMs)
				? Math.max(0, Math.trunc(row.durationMs))
				: undefined;
		out.push({
			ts,
			entryName,
			host,
			method,
			outcome,
			...(actorKind ? { actorKind } : {}),
			...(botId ? { botId } : {}),
			...(botName ? { botName } : {}),
			...(sessionId ? { sessionId } : {}),
			...(statusCode !== undefined ? { statusCode } : {}),
			...(durationMs !== undefined ? { durationMs } : {}),
		});
		if (out.length >= 100) break;
	}
	return out;
}
