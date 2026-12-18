/**
 * Agent secret store: user-supplied credentials the agent can only reach as
 * `$MUSEPI_SECRET_<NAME>` (an `env` delivery) or as the path of a private
 * owner-only file (a `file` delivery). The value itself is never returned.
 *
 * Values reuse the per-profile AES-256-GCM envelope in `encrypted-store`; the
 * descriptive metadata (name, purpose, scope, timestamps) lives in a 0600
 * sidecar written atomically. There is no plaintext mode: the encrypted file
 * and the master key are the only representations of a value at rest.
 *
 * Names are the public identity and the environment-variable suffix at once,
 * so they are validated in one place and never accept lowercase or `$`.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { isEnoent, logger } from "@musepi/pi-utils";
import type {
	SecretBots,
	SecretCardBrand,
	SecretCardInput,
	SecretCardUpdate,
	SecretCardView,
	SecretContactFields,
	SecretContactUpdate,
	SecretContactView,
	SecretDelivery,
	SecretEntryView,
	SecretHttpConfig,
	SecretKind,
	SecretLoginFieldInput,
	SecretLoginFieldView,
	SecretLoginInput,
	SecretLoginUpdate,
	SecretLoginView,
	SecretProviderSource,
	SecretProxyConfig,
	SecretProxyRule,
	SecretScope,
	SecretStatus,
} from "@musepi/pi-wire";
import { writeFileAtomically } from "../utils/atomic-file";
import {
	decryptMasterKey,
	deleteSecret as deleteEnvelope,
	encryptedStore,
	encryptMasterKey,
	masterKeyState,
	mergeSecret,
	readSecret,
	rephraseMasterKey,
	replaceSecret,
	unlockMasterKey,
} from "./encrypted-store";
import { normalizeSecretHttpConfig } from "./http-injection";
import { normalizeProposedProxyRule, normalizeSecretProxyConfig } from "./proxy/config";
import { parseTotpKey, totpCode } from "./totp";

export type {
	SecretBots,
	SecretCardBrand,
	SecretCardView,
	SecretContactFields,
	SecretContactView,
	SecretDelivery,
	SecretEntryView,
	SecretHttpConfig,
	SecretKind,
	SecretLoginView,
	SecretProxyConfig,
	SecretScope,
	SecretStatus,
};

export const AGENT_SECRET_DIR = "agent-secrets";
export const AGENT_SECRET_FILES_DIR = "files";
export const AGENT_SECRET_NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
export const AGENT_SECRET_ENV_PREFIX = "MUSEPI_SECRET_";
/** The shortest value the store accepts. Values this short are redacted only
 *  where they stand alone, so a PIN is usable without redacting inside words. */
export const MIN_AGENT_SECRET_VALUE_LENGTH = 4;

/** Upper bound on bot ids one entry may name. */
export const MAX_SECRET_BOTS = 100;
/** Extra login-form fields beyond username/password/code. */
export const MAX_LOGIN_EXTRA_FIELDS = 6;
/** Username + password + optional one-time code + extra fields. */
export const MAX_LOGIN_TOTAL_FIELDS = 8;
/** Extra exact origins a login may also fill on. */
export const MAX_LOGIN_ALSO_ON = 10;
export const MAX_LOGIN_FIELD_LABEL_LENGTH = 40;

const METADATA_FILE = "metadata.json";
const METADATA_VERSION = 1;
const VALUE_KEY = "value";
/** A login's TOTP setup key, in the same envelope as its password. */
const TOTP_KEY = "totp";
/** Envelope key prefix for a login's extra fields; the index matches metadata order. */
const EXTRA_KEY_PREFIX = "extra:";

/**
 * `"all"` or a non-empty, deduplicated list of bot ids. Throws on anything
 * else so a malformed grant can never silently widen to every bot.
 */
export function validateSecretBots(input: unknown): SecretBots {
	if (input === "all") return "all";
	if (!Array.isArray(input)) {
		throw new Error('Invalid secret bots: must be "all" or a non-empty list of bot ids');
	}
	const ids: string[] = [];
	for (const raw of input) {
		if (typeof raw !== "string") throw new Error("Invalid secret bots: every bot id must be a string");
		const id = raw.trim();
		if (id === "") throw new Error("Invalid secret bots: bot ids must not be empty");
		if (!ids.includes(id)) ids.push(id);
	}
	if (ids.length === 0) throw new Error("Invalid secret bots: the list must not be empty");
	if (ids.length > MAX_SECRET_BOTS) throw new Error(`Invalid secret bots: at most ${MAX_SECRET_BOTS} bot ids`);
	return ids;
}

/** Stored bots: missing reads as `"all"` (legacy data); a malformed value narrows to nobody. */
export function parseStoredSecretBots(value: unknown): SecretBots {
	if (value === undefined || value === null) return "all";
	if (value === "all") return "all";
	if (Array.isArray(value)) {
		const ids: string[] = [];
		for (const raw of value) {
			if (typeof raw !== "string") continue;
			const id = raw.trim();
			if (id !== "" && !ids.includes(id)) ids.push(id);
		}
		return ids.slice(0, MAX_SECRET_BOTS);
	}
	logger.warn("Unrecognized stored agent secret bots; treating it as nobody", { bots: String(value) });
	return [];
}

/**
 * Whether a session acting as `botId` may use an entry granted to `bots`.
 *
 * `"all"` allows every bot; a session with no bot identity is the user's own
 * workbench session and is never restricted by this list. A bot is allowed
 * only when it is named explicitly.
 */
export function secretBotIncludes(bots: SecretBots, botId?: string | null): boolean {
	if (bots === "all") return true;
	if (typeof botId !== "string" || botId.trim() === "") return true;
	return bots.includes(botId.trim());
}

// ---------------------------------------------------------------------------
// Payment cards and contacts (W510)
//
// A card's number and CVC and a contact's nine fields live only in the
// encrypted envelope. Metadata and `SecretEntryView` carry non-sensitive
// summaries: brand/last4/expiry/holder/billing for a card, and
// name + has-address/phone/email flags for a contact. `getValue`, `values()`
// and bash injection never touch either kind.
// ---------------------------------------------------------------------------

export const CARD_MIN_DIGITS = 12;
export const CARD_MAX_DIGITS = 19;
export const MAX_CARD_NAME_LENGTH = 200;

/** Upper bounds for the nine contact fields; longer values are refused. */
export const MAX_CONTACT_FIELD_LENGTHS: Readonly<Record<keyof SecretContactFields, number>> = {
	name: 200,
	line1: 300,
	line2: 300,
	city: 120,
	region: 120,
	postalCode: 40,
	country: 80,
	phone: 60,
	email: 254,
};

export const CONTACT_FIELD_KEYS: ReadonlyArray<keyof SecretContactFields> = [
	"name",
	"line1",
	"line2",
	"city",
	"region",
	"postalCode",
	"country",
	"phone",
	"email",
];

const CARD_BRANDS: ReadonlySet<string> = new Set(["visa", "mastercard", "amex", "discover", "unionpay", "other"]);

/** Luhn checksum over a digit-only string. */
export function luhnValid(digits: string): boolean {
	if (!/^\d+$/.test(digits)) return false;
	let sum = 0;
	let double = false;
	for (let i = digits.length - 1; i >= 0; i--) {
		let digit = digits.charCodeAt(i) - 48;
		if (double) {
			digit *= 2;
			if (digit > 9) digit -= 9;
		}
		sum += digit;
		double = !double;
	}
	return sum % 10 === 0;
}

/** Brand from the leading digits (unionpay before discover: 62 overlaps 622). */
export function detectCardBrand(digits: string): SecretCardBrand {
	if (/^4/.test(digits)) return "visa";
	if (/^(5[1-5]|2[2-7])/.test(digits)) return "mastercard";
	if (/^3[47]/.test(digits)) return "amex";
	if (/^62/.test(digits)) return "unionpay";
	if (/^(6011|64[4-9]|65)/.test(digits)) return "discover";
	return "other";
}

/** Strip spaces and hyphens, require 12–19 digits and a valid Luhn check. */
export function normalizeCardNumber(raw: unknown): string {
	if (typeof raw !== "string") throw new Error("Card number must be a string");
	const digits = raw.replace(/[\s-]/g, "");
	if (!/^\d{12,19}$/.test(digits)) {
		throw new Error(`Card number must be ${CARD_MIN_DIGITS}–${CARD_MAX_DIGITS} digits (spaces and hyphens allowed)`);
	}
	if (!luhnValid(digits)) throw new Error("Card number is not valid (failed the Luhn check)");
	return digits;
}

function cardExpiryMonth(raw: unknown): number {
	const month = typeof raw === "number" ? raw : Number(raw);
	if (!Number.isInteger(month) || month < 1 || month > 12) throw new Error("Card expiry month must be 1–12");
	return month;
}

function cardExpiryYear(raw: unknown): number {
	const year = typeof raw === "number" ? raw : Number(raw);
	if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new Error("Card expiry year must be 2000–2100");
	return year;
}

function cardHolderName(raw: unknown): string | undefined {
	if (raw === undefined || raw === null) return undefined;
	if (typeof raw !== "string") throw new Error("Cardholder name must be a string");
	const name = raw.trim().replace(/\s+/g, " ");
	if (name.length > MAX_CARD_NAME_LENGTH) {
		throw new Error(`Cardholder name must be at most ${MAX_CARD_NAME_LENGTH} characters`);
	}
	return name === "" ? undefined : name;
}

/** Validate card input and split it into the non-secret view and the sealed record. */
export function normalizeCardInput(input: unknown): {
	view: SecretCardView;
	number: string;
	cvc?: string;
} {
	if (!isRecord(input)) throw new Error("Card details are required");
	const number = normalizeCardNumber(input.number);
	const expMonth = cardExpiryMonth(input.expMonth);
	const expYear = cardExpiryYear(input.expYear);
	let cvc: string | undefined;
	if (input.cvc !== undefined && input.cvc !== null && input.cvc !== "") {
		if (typeof input.cvc !== "string") throw new Error("Card security code must be a string");
		const trimmed = input.cvc.trim();
		if (!/^\d{3,4}$/.test(trimmed)) throw new Error("Card security code must be 3 or 4 digits");
		cvc = trimmed;
	}
	const name = cardHolderName(input.name);
	let billing: string | undefined;
	if (input.billing !== undefined && input.billing !== null && input.billing !== "") {
		if (typeof input.billing !== "string") throw new Error("Billing contact must be a contact name");
		const trimmed = input.billing.trim();
		if (trimmed !== "") billing = trimmed;
	}
	return {
		view: {
			brand: detectCardBrand(number),
			last4: number.slice(-4),
			expMonth,
			expYear,
			...(name ? { name } : {}),
			...(billing ? { billing } : {}),
		},
		number,
		...(cvc ? { cvc } : {}),
	};
}

function normalizeContactField(key: keyof SecretContactFields, raw: unknown): string | undefined {
	if (raw === undefined || raw === null) return undefined;
	if (typeof raw !== "string") throw new Error(`Contact field ${key} must be a string`);
	const value = raw.trim().replace(/\s+/g, " ");
	if (value === "") return undefined;
	const max = MAX_CONTACT_FIELD_LENGTHS[key];
	if (value.length > max) throw new Error(`Contact field ${key} must be at most ${max} characters`);
	return value;
}

/** The non-sensitive overview of a contact's fields. */
export function contactViewOf(fields: SecretContactFields): SecretContactView {
	return {
		...(fields.name ? { name: fields.name } : {}),
		hasAddress: Boolean(
			fields.line1 || fields.line2 || fields.city || fields.region || fields.postalCode || fields.country,
		),
		hasPhone: Boolean(fields.phone),
		hasEmail: Boolean(fields.email),
	};
}

/** Validate the nine contact fields; at least one must be non-empty. */
export function normalizeContactFields(input: unknown): {
	fields: SecretContactFields;
	view: SecretContactView;
} {
	if (!isRecord(input)) throw new Error("Contact fields are required");
	const fields: SecretContactFields = {};
	for (const key of CONTACT_FIELD_KEYS) {
		const value = normalizeContactField(key, input[key]);
		if (value !== undefined) fields[key] = value;
	}
	if (Object.keys(fields).length === 0) throw new Error("A contact needs at least one non-empty field");
	return { fields, view: contactViewOf(fields) };
}

function parseStoredCard(card: unknown): SecretCardView {
	if (!isRecord(card)) return { brand: "other", last4: "", expMonth: 0, expYear: 0 };
	return {
		brand: typeof card.brand === "string" && CARD_BRANDS.has(card.brand) ? (card.brand as SecretCardBrand) : "other",
		last4: typeof card.last4 === "string" && /^\d{4}$/.test(card.last4) ? card.last4 : "",
		expMonth: typeof card.expMonth === "number" ? card.expMonth : 0,
		expYear: typeof card.expYear === "number" ? card.expYear : 0,
		...(typeof card.name === "string" && card.name !== "" ? { name: card.name } : {}),
		...(typeof card.billing === "string" && card.billing !== "" ? { billing: card.billing } : {}),
	};
}

function parseStoredContact(contact: unknown): SecretContactView {
	if (!isRecord(contact)) return { hasAddress: false, hasPhone: false, hasEmail: false };
	return {
		...(typeof contact.name === "string" && contact.name !== "" ? { name: contact.name } : {}),
		hasAddress: contact.hasAddress === true,
		hasPhone: contact.hasPhone === true,
		hasEmail: contact.hasEmail === true,
	};
}

/** Labels the built-in fill heuristic already owns; an extra field may not reuse one. */
const RESERVED_LOGIN_LABELS: ReadonlySet<string> = new Set([
	"username",
	"user name",
	"password",
	"passcode",
	"code",
	"otp",
	"totp",
	"2fa",
	"mfa",
	"one time code",
	"one time password",
	"用户名",
	"密码",
	"验证码",
	"一次性验证码",
	"动态码",
]);

function normalizedLabelKey(label: string): string {
	return label
		.trim()
		.toLowerCase()
		.replace(/[\s_-]+/g, " ")
		.trim();
}

/** Validate and normalise one extra-field label (trimmed, collapsed spaces). */
export function validateLoginFieldLabel(raw: unknown): string {
	if (typeof raw !== "string") throw new Error("Login extra field label must be a string");
	const label = raw.trim().replace(/\s+/g, " ");
	if (label === "") throw new Error("Login extra field label must not be empty");
	if (label.length > MAX_LOGIN_FIELD_LABEL_LENGTH) {
		throw new Error(`Login extra field label must be at most ${MAX_LOGIN_FIELD_LABEL_LENGTH} characters`);
	}
	if (RESERVED_LOGIN_LABELS.has(normalizedLabelKey(label))) {
		throw new Error(`Login extra field label "${label}" is reserved for a built-in field`);
	}
	return label;
}

/** The host half of a site value (a bare host or a full URL). */
function siteHostOf(site: string): string {
	const trimmed = site.trim().toLowerCase();
	if (trimmed === "") return "";
	if (trimmed.includes("://")) {
		try {
			return new URL(trimmed).hostname.toLowerCase();
		} catch {
			return "";
		}
	}
	return trimmed.split("/")[0] ?? trimmed;
}

/**
 * Normalise `alsoOn` to exact https origins: at most 10, scheme https,
 * no credentials, deduplicated, and never the entry's own main site.
 */
export function normalizeLoginAlsoOn(input: unknown, site = ""): string[] {
	if (input === undefined || input === null) return [];
	if (!Array.isArray(input)) throw new Error("alsoOn must be a list of https origins");
	const origins: string[] = [];
	const siteHost = siteHostOf(site);
	for (const raw of input) {
		if (typeof raw !== "string") throw new Error("alsoOn entries must be strings");
		const trimmed = raw.trim();
		if (trimmed === "") continue;
		let parsed: URL;
		try {
			parsed = new URL(trimmed);
		} catch {
			throw new Error(`alsoOn entry "${trimmed}" is not a valid URL`);
		}
		if (parsed.protocol !== "https:") throw new Error(`alsoOn entry "${trimmed}" must use https`);
		if (parsed.username !== "" || parsed.password !== "") {
			throw new Error(`alsoOn entry "${trimmed}" must not carry credentials`);
		}
		const origin = parsed.origin;
		if (siteHost !== "" && parsed.hostname.toLowerCase() === siteHost) continue;
		if (!origins.includes(origin)) origins.push(origin);
	}
	if (origins.length > MAX_LOGIN_ALSO_ON) {
		throw new Error(`alsoOn accepts at most ${MAX_LOGIN_ALSO_ON} origins`);
	}
	return origins;
}

/** Validate a login's extra fields; returns the metadata view and the per-field values to store. */
function normalizeLoginExtraFields(
	input: unknown,
	previous: readonly SecretLoginFieldView[] | undefined,
	previousValues: Readonly<Record<string, string>> | undefined,
	hasTotp: boolean,
	mode: "set" | "update",
): { view: SecretLoginFieldView[]; values: Array<string | null> } {
	if (!Array.isArray(input)) throw new Error("Login extraFields must be a list");
	const prev = previous ?? [];
	const seen = new Set<string>();
	const view: SecretLoginFieldView[] = [];
	const values: Array<string | null> = [];
	for (const raw of input) {
		if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
			throw new Error("Each login extra field must be an object with a label");
		}
		const item = raw as Partial<SecretLoginFieldInput>;
		const label = validateLoginFieldLabel(item.label);
		const key = label.toLowerCase();
		if (seen.has(key)) throw new Error(`Duplicate login extra field label "${label}"`);
		seen.add(key);
		const hidden = typeof item.hidden === "boolean" ? item.hidden : true;
		let value: string | null;
		if (item.value !== undefined && item.value !== null) {
			if (typeof item.value !== "string" || item.value === "") {
				throw new Error(`Login extra field "${label}" needs a non-empty value`);
			}
			value = item.value;
		} else if (mode === "set") {
			throw new Error(`Login extra field "${label}" needs a value`);
		} else {
			const index = prev.findIndex(field => field.label.toLowerCase() === key);
			const kept = index >= 0 ? previousValues?.[`${EXTRA_KEY_PREFIX}${index}`] : undefined;
			if (kept === undefined) throw new Error(`New login extra field "${label}" needs a value`);
			// Null means "keep the stored value for this label".
			value = null;
		}
		view.push({ label, hidden });
		values.push(value);
	}
	if (view.length > MAX_LOGIN_EXTRA_FIELDS) {
		throw new Error(`A login accepts at most ${MAX_LOGIN_EXTRA_FIELDS} extra fields`);
	}
	if (2 + (hasTotp ? 1 : 0) + view.length > MAX_LOGIN_TOTAL_FIELDS) {
		throw new Error(`A login accepts at most ${MAX_LOGIN_TOTAL_FIELDS} fields in total`);
	}
	return { view, values };
}

/** Merge a login's non-secret half, keeping what the form left blank. */
function normalizeLogin(
	input: SecretLoginInput | undefined,
	previous: SecretLoginView | undefined,
	hasTotp: string | undefined,
): { login: SecretLoginView; extraValues: string[] | null } {
	const site =
		typeof input?.site === "string" && input.site.trim() !== ""
			? input.site.trim().toLowerCase()
			: (previous?.site ?? "");
	const hosts = Array.isArray(input?.hosts)
		? [
				...new Set(
					input.hosts
						.filter(host => typeof host === "string" && host.trim() !== "")
						.map(host => host.trim().toLowerCase()),
				),
			]
		: (previous?.hosts ?? []);
	const alsoOn = input?.alsoOn !== undefined ? normalizeLoginAlsoOn(input.alsoOn, site) : (previous?.alsoOn ?? []);
	const hasTotpNow = typeof hasTotp === "string" && hasTotp.trim() !== "" ? true : (previous?.hasTotp ?? false);
	let extraFields: SecretLoginFieldView[] = previous?.extraFields ?? [];
	let extraValues: string[] | null = null;
	if (input?.extraFields !== undefined) {
		const normalized = normalizeLoginExtraFields(
			input.extraFields,
			previous?.extraFields,
			undefined,
			hasTotpNow,
			"set",
		);
		extraFields = normalized.view;
		extraValues = normalized.values as string[];
	}
	return {
		login: {
			site,
			hosts,
			exactHost: typeof input?.exactHost === "boolean" ? input.exactHost : (previous?.exactHost ?? false),
			username:
				typeof input?.username === "string" && input.username !== "" ? input.username : (previous?.username ?? ""),
			// A blank TOTP field keeps the stored key: the form cannot show what it
			// already holds, and clearing it would silently stop codes working.
			hasTotp: hasTotpNow,
			alsoOn,
			extraFields,
		},
		extraValues,
	};
}

interface SecretMetadata {
	version: 1;
	entries: Record<
		string,
		{
			purpose: string;
			scope: SecretScope;
			kind: SecretKind;
			/** Which bots may use the entry; old metadata without it reads as `"all"`. */
			bots: SecretBots;
			/** Present exactly when `kind` is `login`; the password stays in the envelope. */
			login?: SecretLoginView;
			/** Present exactly when `kind` is `card`; number and CVC stay in the envelope. */
			card?: SecretCardView;
			/** Present exactly when `kind` is `contact`; the nine fields stay in the envelope. */
			contact?: SecretContactView;
			delivery: SecretDelivery;
			/** Present exactly when `delivery` is `http`; non-secret metadata. */
			http?: SecretHttpConfig;
			/** Present exactly when `delivery` is `proxy`; non-secret routing rules. */
			proxy?: SecretProxyConfig;
			createdAt: number;
			updatedAt: number;
			lastUsedAt?: number;
		}
	>;
}

export function validateSecretName(name: unknown): string {
	if (typeof name !== "string" || !AGENT_SECRET_NAME_RE.test(name)) {
		throw new Error("Invalid secret name: must match /^[A-Z][A-Z0-9_]{0,63}$/");
	}
	return name;
}

export function validateSecretValue(value: unknown): string {
	if (typeof value !== "string" || value.length === 0) {
		throw new Error("Secret value must not be empty");
	}
	if (value.length < MIN_AGENT_SECRET_VALUE_LENGTH) {
		throw new Error(`Secret value must be at least ${MIN_AGENT_SECRET_VALUE_LENGTH} characters`);
	}
	return value;
}

/** Delivery from a card/page value. Omitted keeps the previous delivery. */
export function normalizeSecretDelivery(delivery: unknown, fallback: SecretDelivery = "env"): SecretDelivery {
	if (delivery === "env" || delivery === "file" || delivery === "http" || delivery === "proxy") return delivery;
	if (delivery !== undefined && delivery !== null) {
		logger.warn("Unknown agent secret delivery; keeping the previous value", { delivery: String(delivery) });
	}
	return fallback;
}

/** Stored proxy metadata: malformed records drop the config instead of crashing the vault. */
function parseStoredProxy(raw: unknown): SecretProxyConfig | undefined {
	if (raw === undefined || raw === null) return undefined;
	try {
		return normalizeSecretProxyConfig(raw);
	} catch (error) {
		logger.warn("Stored proxy secret metadata is invalid; ignoring it", {
			error: error instanceof Error ? error.message : String(error),
		});
		return undefined;
	}
}

/** Stored HTTP metadata: malformed records drop the config instead of crashing the vault. */
function parseStoredHttp(raw: unknown): SecretHttpConfig | undefined {
	if (raw === undefined || raw === null) return undefined;
	try {
		return normalizeSecretHttpConfig(raw);
	} catch (error) {
		logger.warn("Stored HTTP secret metadata is invalid; ignoring it", {
			error: error instanceof Error ? error.message : String(error),
		});
		return undefined;
	}
}

const MAX_SCOPE_ROOTS = 32;

function scopeRoot(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	if (trimmed === "" || !path.isAbsolute(trimmed)) return undefined;
	return path.resolve(trimmed);
}

function uniqueScopeRoots(scope: readonly unknown[]): string[] {
	const roots = new Set<string>();
	for (const value of scope) {
		const root = scopeRoot(value);
		if (root === undefined) continue;
		roots.add(root);
		if (roots.size >= MAX_SCOPE_ROOTS) break;
	}
	return [...roots];
}

/**
 * Scope from a card/page choice. Omitted keeps `fallback`, so replacing a value
 * never widens what it was narrowed to. An unrecognized shape also keeps the
 * previous scope rather than granting every session.
 */
export function normalizeSecretScope(scope: unknown, fallback: SecretScope = "all"): SecretScope {
	if (scope === undefined || scope === null) return fallback;
	if (scope === "all") return "all";
	if (Array.isArray(scope)) return uniqueScopeRoots(scope);
	logger.warn("Unknown agent secret scope; keeping the previous value", { scope: String(scope) });
	return fallback;
}

/** Metadata read: an unrecognized stored scope narrows to nobody, never widens. */
export function parseStoredSecretScope(scope: unknown): SecretScope {
	if (scope === "all") return "all";
	if (Array.isArray(scope)) return uniqueScopeRoots(scope);
	logger.warn("Unrecognized stored agent secret scope; treating it as no workspace", {
		scope: String(scope),
	});
	return [];
}

/** A stored login's non-secret half; a malformed record yields a fillable empty site. */
function parseStoredLogin(login: unknown): SecretLoginView {
	if (!isRecord(login)) {
		return { site: "", hosts: [], exactHost: false, username: "", hasTotp: false, alsoOn: [], extraFields: [] };
	}
	const hosts = Array.isArray(login.hosts)
		? login.hosts
				.filter((host): host is string => typeof host === "string" && host.trim() !== "")
				.map(host => host.trim())
		: [];
	const alsoOn = Array.isArray(login.alsoOn)
		? [
				...new Set(
					login.alsoOn
						.filter((origin): origin is string => typeof origin === "string" && origin.trim() !== "")
						.map(origin => origin.trim()),
				),
			].slice(0, MAX_LOGIN_ALSO_ON)
		: [];
	const extraFields: SecretLoginFieldView[] = Array.isArray(login.extraFields)
		? login.extraFields
				.filter((field): field is Record<string, unknown> => isRecord(field) && typeof field.label === "string")
				.map(field => ({
					label: (field.label as string).trim(),
					hidden: field.hidden !== false,
				}))
				.filter(field => field.label !== "")
				.slice(0, MAX_LOGIN_EXTRA_FIELDS)
		: [];
	return {
		site: typeof login.site === "string" ? login.site.trim().toLowerCase() : "",
		hosts: [...new Set(hosts.map(host => host.toLowerCase()))],
		exactHost: login.exactHost === true,
		username: typeof login.username === "string" ? login.username : "",
		hasTotp: login.hasTotp === true,
		alsoOn,
		extraFields,
	};
}

/**
 * Whether a session working in `cwd` may use this secret. A directory scope
 * covers its own subdirectories; comparison is case-insensitive on Windows.
 */
export function secretScopeIncludes(scope: SecretScope, cwd: string): boolean {
	if (scope === "all") return true;
	if (typeof cwd !== "string" || cwd.length === 0) return false;
	const fold = (value: string): string => (process.platform === "win32" ? value.toLowerCase() : value);
	const target = path.resolve(cwd);
	for (const root of scope) {
		const resolvedRoot = path.resolve(root);
		if (fold(resolvedRoot) === fold(target)) return true;
		const relative = path.relative(fold(resolvedRoot), fold(target));
		if (relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)) return true;
	}
	return false;
}

export function agentSecretEnvName(name: string): string {
	return `${AGENT_SECRET_ENV_PREFIX}${name}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function emptyMetadata(): SecretMetadata {
	return { version: METADATA_VERSION, entries: {} };
}

const writes = new Map<string, Promise<unknown>>();

async function withWriteLock<T>(file: string, action: () => Promise<T>): Promise<T> {
	const previous = writes.get(file) ?? Promise.resolve();
	const run = previous.then(action, action);
	writes.set(
		file,
		run.then(
			() => undefined,
			() => undefined,
		),
	);
	try {
		return await run;
	} finally {
		if (writes.get(file) === run) writes.delete(file);
	}
}

export class AgentSecretStore {
	readonly agentDir: string;
	readonly dir: string;
	readonly filesDir: string;
	readonly metadataFile: string;
	readonly #values;

	constructor(agentDir: string) {
		this.agentDir = path.resolve(agentDir);
		this.dir = path.join(this.agentDir, AGENT_SECRET_DIR);
		this.filesDir = path.join(this.dir, AGENT_SECRET_FILES_DIR);
		this.metadataFile = path.join(this.dir, METADATA_FILE);
		this.#values = encryptedStore(this.dir, {
			file: "secrets.json",
			masterKeyFile: ".master.key",
			masterKeyEnv: "MUSEPI_AGENT_SECRET_KEY",
			// The vault owns the shared key: it is the store the passphrase UI
			// has always driven, and every other store adopts from it.
			sharedKeyAgentDir: this.agentDir,
		});
	}

	async #readMetadata(): Promise<SecretMetadata> {
		let text: string;
		try {
			text = await fs.promises.readFile(this.metadataFile, "utf8");
		} catch (error) {
			if (isEnoent(error)) return emptyMetadata();
			throw error;
		}
		try {
			const raw: unknown = JSON.parse(text);
			if (!isRecord(raw) || raw.version !== METADATA_VERSION || !isRecord(raw.entries)) {
				logger.warn("Agent secret metadata has an unsupported shape", { path: this.metadataFile });
				return emptyMetadata();
			}
			const entries: SecretMetadata["entries"] = {};
			for (const [name, value] of Object.entries(raw.entries)) {
				if (!AGENT_SECRET_NAME_RE.test(name) || !isRecord(value)) continue;
				if (
					typeof value.createdAt !== "number" ||
					typeof value.updatedAt !== "number" ||
					(typeof value.purpose !== "string" && value.purpose !== undefined)
				) {
					continue;
				}
				const kind: SecretKind =
					value.kind === "login"
						? "login"
						: value.kind === "card"
							? "card"
							: value.kind === "contact"
								? "contact"
								: "secret";
				const delivery = normalizeSecretDelivery(value.delivery, "env");
				const http = kind === "secret" && delivery === "http" ? parseStoredHttp(value.http) : undefined;
				const proxy = kind === "secret" && delivery === "proxy" ? parseStoredProxy(value.proxy) : undefined;
				entries[name] = {
					purpose: typeof value.purpose === "string" ? value.purpose : "",
					scope: parseStoredSecretScope(value.scope),
					kind,
					bots: parseStoredSecretBots(value.bots),
					...(kind === "login" ? { login: parseStoredLogin(value.login) } : {}),
					...(kind === "card" ? { card: parseStoredCard(value.card) } : {}),
					...(kind === "contact" ? { contact: parseStoredContact(value.contact) } : {}),
					delivery,
					...(http ? { http } : {}),
					...(proxy ? { proxy } : {}),
					createdAt: value.createdAt,
					updatedAt: value.updatedAt,
					...(typeof value.lastUsedAt === "number" ? { lastUsedAt: value.lastUsedAt } : {}),
				};
			}
			return { version: METADATA_VERSION, entries };
		} catch (error) {
			logger.warn("Agent secret metadata is not valid JSON", {
				path: this.metadataFile,
				error: error instanceof Error ? error.message : String(error),
			});
			return emptyMetadata();
		}
	}

	async #writeMetadata(metadata: SecretMetadata): Promise<void> {
		await fs.promises.mkdir(this.dir, { recursive: true });
		await writeFileAtomically(this.metadataFile, `${JSON.stringify(metadata, null, 2)}\n`, 0o600);
	}

	async list(): Promise<SecretEntryView[]> {
		const metadata = await this.#readMetadata();
		return Object.entries(metadata.entries)
			.map(([name, entry]) => this.#toView(name, entry))
			.sort((a, b) => a.name.localeCompare(b.name));
	}

	async status(): Promise<SecretStatus> {
		const state = await masterKeyState(this.#values);
		return {
			mode: "encrypted",
			count: Object.keys((await this.#readMetadata()).entries).length,
			protectedBy: state.protectedBy,
			locked: state.mode === "passphrase" ? state.locked : false,
			...(state.mode === "passphrase" && state.reason ? { reason: state.reason } : {}),
		};
	}

	/** Unlock a passphrase-protected store for this process; nothing is written to disk. */
	async unlock(passphrase: string): Promise<void> {
		await unlockMasterKey(this.#values, passphrase);
	}

	/** Protect the current key with a passphrase and remove the plain key file. */
	async encrypt(passphrase: string): Promise<void> {
		await encryptMasterKey(this.#values, passphrase);
	}

	/** Remove passphrase protection after proving it; the plain key file returns. */
	async decrypt(passphrase: string): Promise<void> {
		await decryptMasterKey(this.#values, passphrase);
	}

	/** Replace the passphrase that wraps the same master key. */
	async rephrase(current: string, next: string): Promise<void> {
		await rephraseMasterKey(this.#values, current, next);
	}

	async getEntry(name: string): Promise<SecretEntryView | undefined> {
		const metadata = await this.#readMetadata();
		const entry = metadata.entries[name];
		return entry ? this.#toView(name, entry) : undefined;
	}

	/** Decrypted value, or undefined when the entry is missing, unreadable, or not a plain secret. */
	async getValue(name: string): Promise<string | undefined> {
		// A login, card or contact is never a value the agent may use: they belong
		// to browser forms, and their own fill readers are the only way out.
		const entry = await this.getEntry(name);
		if (entry && entry.kind !== "secret") return undefined;
		const values = await readSecret(this.#values, name);
		return values?.[VALUE_KEY];
	}

	async set(
		name: string,
		value: string,
		purpose?: string,
		scope?: unknown,
		delivery?: unknown,
		identity?: {
			kind?: SecretKind;
			login?: SecretLoginInput;
			bots?: SecretBots;
			http?: SecretHttpConfig;
			proxy?: SecretProxyConfig;
		},
	): Promise<SecretEntryView> {
		validateSecretName(name);
		validateSecretValue(value);
		const requestedBots = identity?.bots !== undefined ? validateSecretBots(identity.bots) : undefined;
		return await withWriteLock(this.metadataFile, async () => {
			const metadata = await this.#readMetadata();
			const previous = metadata.entries[name];
			if (previous && (previous.kind === "card" || previous.kind === "contact")) {
				throw new Error(`${name} is a saved ${previous.kind}; replace it through its own ${previous.kind} form.`);
			}
			const now = Date.now();
			const kind: SecretKind = identity?.kind === "login" || previous?.kind === "login" ? "login" : "secret";
			// A login never leaves the store as a value: no env var, no file, no
			// HTTP header. Its delivery is normalized to `env` only to keep one
			// field non-optional; `getValue` refuses to hand a login out.
			const normalized =
				kind === "login" ? normalizeLogin(identity?.login, previous?.login, identity?.login?.totp) : undefined;
			const login = normalized?.login;
			const resolvedDelivery: SecretDelivery =
				kind === "login" ? "env" : normalizeSecretDelivery(delivery, previous?.delivery ?? "env");
			if (kind === "login" && (delivery === "proxy" || identity?.proxy !== undefined)) {
				throw new Error("Proxy delivery is only available for plain secret entries.");
			}
			let http: SecretHttpConfig | undefined;
			if (resolvedDelivery === "http" && kind !== "login") {
				if (identity?.http !== undefined) {
					http = normalizeSecretHttpConfig(identity.http);
				} else if (previous?.delivery === "http" && previous.http) {
					// Replacing only the value keeps the stored origins and scheme.
					http = normalizeSecretHttpConfig(previous.http);
				} else {
					throw new Error("HTTP delivery requires an http configuration with scheme and origins");
				}
			} else if (identity?.http !== undefined) {
				throw new Error('http configuration is only valid for delivery "http"');
			}
			let proxy: SecretProxyConfig | undefined;
			if (resolvedDelivery === "proxy") {
				if (identity?.proxy !== undefined) {
					proxy = normalizeSecretProxyConfig(identity.proxy);
				} else if (previous?.delivery === "proxy" && previous.proxy) {
					proxy = normalizeSecretProxyConfig(previous.proxy);
				} else {
					throw new Error("Proxy delivery requires a proxy configuration with scheme and rules");
				}
			} else if (identity?.proxy !== undefined) {
				throw new Error('proxy configuration is only valid for delivery "proxy"');
			}
			const next = {
				purpose: typeof purpose === "string" ? purpose : (previous?.purpose ?? ""),
				// Replacing a value must not widen an entry the user narrowed.
				scope: normalizeSecretScope(scope, previous?.scope ?? "all"),
				kind,
				// Omitting bots keeps the stored grant (or `"all"` for a new entry).
				bots: requestedBots ?? previous?.bots ?? "all",
				...(login ? { login } : {}),
				delivery: resolvedDelivery,
				...(http ? { http } : {}),
				...(proxy ? { proxy } : {}),
				createdAt: previous?.createdAt ?? now,
				updatedAt: now,
				...(previous?.lastUsedAt !== undefined ? { lastUsedAt: previous.lastUsedAt } : {}),
			};
			// A login's password and its TOTP key ride in the same envelope, so a
			// single read gets both and the whole record is one atomic write.
			const totp = kind === "login" && typeof identity?.login?.totp === "string" ? identity.login.totp.trim() : "";
			if (kind === "login" && normalized?.extraValues !== null && normalized?.extraValues !== undefined) {
				// Extra fields were given: the list replaces the old one, so removed
				// fields must leave no ciphertext behind — rewrite the whole record.
				const existing = await readSecret(this.#values, name);
				// A brand-new login has no envelope yet; an existing entry that cannot
				// be read means the vault is locked or the record is corrupt, and
				// overwriting it would silently drop the stored TOTP key.
				if (existing === undefined && previous !== undefined) {
					throw new Error("The saved login could not be read; unlock the vault and try again.");
				}
				const record: Record<string, string> = { ...(existing ?? {}), [VALUE_KEY]: value };
				for (const key of Object.keys(record)) {
					if (key.startsWith(EXTRA_KEY_PREFIX)) delete record[key];
				}
				if (totp !== "") record[TOTP_KEY] = totp;
				normalized.extraValues.forEach((extra, index) => {
					record[`${EXTRA_KEY_PREFIX}${index}`] = extra;
				});
				await replaceSecret(this.#values, name, record);
			} else {
				const entryValues: Record<string, string> = { [VALUE_KEY]: value };
				if (totp !== "") entryValues[TOTP_KEY] = totp;
				await mergeSecret(this.#values, name, entryValues);
			}
			metadata.entries[name] = next;
			await this.#writeMetadata(metadata);
			// Only `file` materializes a working copy; http/proxy values must never
			// exist as plaintext files or child-process environment entries.
			if (next.kind === "login" || next.delivery === "http" || next.delivery === "proxy") {
				await this.removeDeliveryFile(name);
			} else if (next.delivery === "file") await this.#writeDeliveryFile(name, value);
			else await this.removeDeliveryFile(name);
			return this.#toView(name, next);
		});
	}

	/** Replace proxy routing metadata without touching the encrypted value. */
	async updateProxy(name: string, proxy: unknown): Promise<SecretEntryView> {
		validateSecretName(name);
		const normalized = normalizeSecretProxyConfig(proxy);
		return await withWriteLock(this.metadataFile, async () => {
			const metadata = await this.#readMetadata();
			const entry = metadata.entries[name];
			if (!entry) throw new Error(`Secret ${name} is not stored`);
			if (entry.kind !== "secret" || entry.delivery !== "proxy") {
				throw new Error(`Secret ${name} is not a proxy-delivery entry`);
			}
			entry.proxy = normalized;
			entry.updatedAt = Date.now();
			await this.#writeMetadata(metadata);
			return this.#toView(name, entry);
		});
	}

	/** Atomically append one allowlist rule to a proxy entry (approval card `add`). */
	async addProxyRule(name: string, rule: SecretProxyRule): Promise<SecretEntryView> {
		validateSecretName(name);
		const proposed = normalizeProposedProxyRule(rule);
		return await withWriteLock(this.metadataFile, async () => {
			const metadata = await this.#readMetadata();
			const entry = metadata.entries[name];
			if (!entry) throw new Error(`Secret ${name} is not stored`);
			if (entry.kind !== "secret" || entry.delivery !== "proxy" || !entry.proxy) {
				throw new Error(`Secret ${name} is not a proxy-delivery entry`);
			}
			const next = normalizeSecretProxyConfig({
				...entry.proxy,
				rules: [...entry.proxy.rules, proposed],
			});
			entry.proxy = next;
			entry.updatedAt = Date.now();
			await this.#writeMetadata(metadata);
			return this.#toView(name, entry);
		});
	}

	/**
	 * The password and TOTP key of one saved login, for the browser tool to type.
	 *
	 * Refuses anything that is not a `login` entry: a plain secret's value must
	 * never travel this path, because this one hands the value to a caller
	 * rather than placing it in a child process's environment.
	 */
	async loginCredentials(name: string): Promise<{ password: string; totp?: string } | undefined> {
		validateSecretName(name);
		const entry = await this.getEntry(name);
		if (entry?.kind !== "login") return undefined;
		const values = await readSecret(this.#values, name);
		const password = values?.[VALUE_KEY];
		if (password === undefined) return undefined;
		const totp = values?.[TOTP_KEY];
		return { password, ...(totp ? { totp } : {}) };
	}

	/**
	 * Everything one login needs to fill a form: username, password, and a
	 * current one-time code when a TOTP key is stored.
	 *
	 * The codes are computed here, in the daemon's process, and handed to the
	 * browser tool that will type them. Neither the password nor a code ever
	 * travels back through a tool result.
	 */
	async loginFill(
		name: string,
		now: number = Date.now(),
	): Promise<
		| {
				username: string;
				password: string;
				code?: string;
				extraFields: Array<{ label: string; value: string; hidden: boolean }>;
				site: string;
				alsoOn: string[];
				hosts: string[];
				exactHost: boolean;
		  }
		| undefined
	> {
		const entry = await this.getEntry(name);
		if (entry?.kind !== "login") return undefined;
		const record = await readSecret(this.#values, name);
		const password = record?.[VALUE_KEY];
		if (password === undefined) return undefined;
		const totp = record?.[TOTP_KEY];
		let code: string | undefined;
		if (totp) {
			try {
				code = totpCode(parseTotpKey(totp), now);
			} catch (error) {
				// A malformed setup key means no code, not a failed sign-in: the form
				// can still take the password and the person finishes the step.
				logger.warn("Stored 2FA setup key could not be read", {
					name,
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}
		const extraFields = (entry.login?.extraFields ?? []).flatMap((field, index) => {
			const value = record?.[`${EXTRA_KEY_PREFIX}${index}`];
			return value === undefined ? [] : [{ label: field.label, value, hidden: field.hidden }];
		});
		return {
			username: entry.login?.username ?? "",
			password,
			...(code ? { code } : {}),
			extraFields,
			site: entry.login?.site ?? "",
			alsoOn: entry.login?.alsoOn ?? [],
			hosts: entry.login?.hosts ?? [],
			exactHost: entry.login?.exactHost ?? false,
		};
	}

	/**
	 * Saved logins whose site or host matches `host`, narrowest-first.
	 *
	 * `host` may be a bare host (`example.com` — treated as the default https
	 * origin) or a full page URL. `alsoOn` only matches an exact origin: scheme,
	 * host and port must all be equal, and a subdomain never matches.
	 */
	async loginsForHost(host: string): Promise<SecretEntryView[]> {
		const raw = host.trim().toLowerCase();
		if (raw === "") return [];
		let targetHost = raw;
		let pageOrigin: string | undefined;
		if (raw.includes("://")) {
			let parsed: URL;
			try {
				parsed = new URL(raw);
			} catch {
				return [];
			}
			if (parsed.username !== "" || parsed.password !== "") return [];
			targetHost = parsed.hostname.toLowerCase();
			pageOrigin = parsed.protocol === "https:" ? parsed.origin : undefined;
		} else {
			targetHost = raw.split("/")[0] ?? raw;
			pageOrigin = `https://${targetHost}`;
		}
		if (targetHost === "") return [];
		const entries = await this.list();
		const matches = entries.filter(entry => {
			if (entry.kind !== "login" || !entry.login) return false;
			const { site, hosts, exactHost, alsoOn } = entry.login;
			// `exactHost` is the user saying "only on these hosts": a bare site
			// match must not widen it back to the whole site.
			if (hosts.includes(targetHost)) return true;
			if (!exactHost && site !== "" && (targetHost === site || targetHost.endsWith(`.${site}`))) return true;
			// An extra origin answers only on that exact origin, never a subdomain.
			if (pageOrigin !== undefined && alsoOn.includes(pageOrigin)) return true;
			return false;
		});
		return matches;
	}

	/** Rewrite a `file` delivery's working copy from the stored value; idempotent. */
	async materializeFile(name: string): Promise<void> {
		validateSecretName(name);
		const entry = await this.getEntry(name);
		if (entry?.kind === "login" || entry?.delivery !== "file") return;
		const value = await this.getValue(name);
		if (value !== undefined) await this.#writeDeliveryFile(name, value);
	}

	/**
	 * Write a fetched provider value as a `file` delivery working copy under the
	 * private files dir. The value itself is never stored in the vault; only the
	 * caller's fetched material lands in this owner-only file, as with a local
	 * file-delivery entry.
	 */
	async writeProviderFile(name: string, value: string): Promise<void> {
		validateSecretName(name);
		await this.#writeDeliveryFile(name, value);
	}

	/** The private working copy's path for a `file` delivery entry. */
	filePath(name: string): string {
		return path.join(this.filesDir, validateSecretName(name));
	}

	/** Remove a `file` working copy; idempotent. */
	async removeDeliveryFile(name: string): Promise<void> {
		await fs.promises.rm(this.filePath(name), { force: true }).catch(() => {});
	}

	async #writeDeliveryFile(name: string, value: string): Promise<void> {
		await fs.promises.mkdir(this.filesDir, { recursive: true, mode: 0o700 });
		// The umask may narrow the directory mode; restore the owner-only bits.
		await fs.promises.chmod(this.filesDir, 0o700).catch(() => {});
		await writeFileAtomically(this.filePath(name), value, 0o600);
	}

	/** Change who may use a stored value without touching the value itself. */
	async setScope(name: string, scope: SecretScope): Promise<SecretEntryView> {
		validateSecretName(name);
		return await withWriteLock(this.metadataFile, async () => {
			const metadata = await this.#readMetadata();
			const entry = metadata.entries[name];
			if (!entry) throw new Error(`Secret ${name} is not stored`);
			entry.scope = normalizeSecretScope(scope, entry.scope);
			entry.updatedAt = Date.now();
			await this.#writeMetadata(metadata);
			return this.#toView(name, entry);
		});
	}

	/** Change which bots may use a stored entry; the value and scope are untouched. */
	async setBots(name: string, bots: SecretBots): Promise<SecretEntryView> {
		validateSecretName(name);
		const next = validateSecretBots(bots);
		return await withWriteLock(this.metadataFile, async () => {
			const metadata = await this.#readMetadata();
			const entry = metadata.entries[name];
			if (!entry) throw new Error(`Secret ${name} is not stored`);
			entry.bots = next;
			entry.updatedAt = Date.now();
			await this.#writeMetadata(metadata);
			return this.#toView(name, entry);
		});
	}

	/**
	 * Edit a saved login's non-secret half and extra-field list without
	 * touching its password. Omitted fields keep their stored value. Extra
	 * fields are a full replacement list: an existing label may omit its value
	 * (the stored one is kept), a new label must carry one, and a label left
	 * out is removed from metadata and from the encrypted envelope.
	 */
	async updateLogin(name: string, update: SecretLoginUpdate): Promise<SecretEntryView> {
		validateSecretName(name);
		if (typeof update !== "object" || update === null) throw new Error("Login update must be an object");
		return await withWriteLock(this.metadataFile, async () => {
			const metadata = await this.#readMetadata();
			const entry = metadata.entries[name];
			if (!entry) throw new Error(`Secret ${name} is not stored`);
			if (entry.kind !== "login" || !entry.login) throw new Error(`Secret ${name} is not a saved login`);
			const previous = entry.login;
			const site =
				update.site !== undefined
					? typeof update.site === "string"
						? update.site.trim().toLowerCase()
						: ""
					: previous.site;
			if (site === "") throw new Error("Login site must not be empty");
			let username = previous.username;
			if (update.username !== undefined) {
				username = typeof update.username === "string" ? update.username.trim() : "";
				if (username === "") throw new Error("Login username must not be empty");
			}
			const hosts = Array.isArray(update.hosts)
				? [
						...new Set(
							update.hosts
								.filter(host => typeof host === "string" && host.trim() !== "")
								.map(host => host.trim().toLowerCase()),
						),
					]
				: previous.hosts;
			const exactHost = typeof update.exactHost === "boolean" ? update.exactHost : previous.exactHost;
			const alsoOn = update.alsoOn !== undefined ? normalizeLoginAlsoOn(update.alsoOn, site) : previous.alsoOn;
			if (update.totp !== undefined && update.clearTotp === true) {
				throw new Error("Give either totp or clearTotp, not both");
			}
			const newTotp = typeof update.totp === "string" ? update.totp.trim() : "";
			if (update.totp !== undefined && typeof update.totp !== "string") {
				throw new Error("Login totp must be a string");
			}
			const touchesEnvelope = update.extraFields !== undefined || newTotp !== "" || update.clearTotp === true;
			let record: Record<string, string> | undefined;
			if (touchesEnvelope) {
				record = await readSecret(this.#values, name);
				if (record === undefined) {
					throw new Error("The saved login could not be read; unlock the vault and try again.");
				}
			}
			let extraFields = previous.extraFields;
			if (update.extraFields !== undefined) {
				const hasTotpNow = newTotp !== "" ? true : update.clearTotp === true ? false : previous.hasTotp;
				const normalized = normalizeLoginExtraFields(
					update.extraFields,
					previous.extraFields,
					record,
					hasTotpNow,
					"update",
				);
				extraFields = normalized.view;
				const oldRecord = record ?? {};
				const nextRecord: Record<string, string> = { ...oldRecord };
				for (const key of Object.keys(nextRecord)) {
					if (key.startsWith(EXTRA_KEY_PREFIX)) delete nextRecord[key];
				}
				normalized.values.forEach((value, index) => {
					if (value !== null) {
						nextRecord[`${EXTRA_KEY_PREFIX}${index}`] = value;
						return;
					}
					// Null means "keep the stored value" for this label: find its old
					// slot in the previous field order and carry the ciphertext over.
					const label = normalized.view[index]?.label.toLowerCase() ?? "";
					const oldIndex = previous.extraFields.findIndex(field => field.label.toLowerCase() === label);
					const kept = oldIndex >= 0 ? oldRecord[`${EXTRA_KEY_PREFIX}${oldIndex}`] : undefined;
					if (kept !== undefined) nextRecord[`${EXTRA_KEY_PREFIX}${index}`] = kept;
				});
				record = nextRecord;
			}
			if (touchesEnvelope && record !== undefined) {
				if (newTotp !== "") record[TOTP_KEY] = newTotp;
				else if (update.clearTotp === true) delete record[TOTP_KEY];
				await replaceSecret(this.#values, name, record);
			}
			entry.login = {
				site,
				hosts,
				exactHost,
				username,
				hasTotp: newTotp !== "" ? true : update.clearTotp === true ? false : previous.hasTotp,
				alsoOn,
				extraFields,
			};
			entry.updatedAt = Date.now();
			await this.#writeMetadata(metadata);
			return this.#toView(name, entry);
		});
	}

	/**
	 * Save (or replace) a payment card. The number and CVC go into the encrypted
	 * envelope; metadata keeps only brand/last4/expiry/holder/billing. A billing
	 * contact must already exist as a saved `contact`.
	 */
	async setCard(
		name: string,
		input: SecretCardInput,
		purpose?: string,
		scope?: unknown,
		bots?: SecretBots,
	): Promise<SecretEntryView> {
		validateSecretName(name);
		const normalized = normalizeCardInput(input);
		const requestedBots = bots !== undefined ? validateSecretBots(bots) : undefined;
		return await withWriteLock(this.metadataFile, async () => {
			const metadata = await this.#readMetadata();
			const previous = metadata.entries[name];
			if (normalized.view.billing !== undefined) {
				const billing = metadata.entries[normalized.view.billing];
				if (!billing || billing.kind !== "contact") {
					throw new Error(
						`Billing contact "${normalized.view.billing}" does not exist; save it as a contact first.`,
					);
				}
			}
			const now = Date.now();
			const next: SecretMetadata["entries"][string] = {
				purpose: typeof purpose === "string" ? purpose : (previous?.purpose ?? ""),
				scope: normalizeSecretScope(scope, previous?.scope ?? "all"),
				kind: "card",
				bots: requestedBots ?? previous?.bots ?? "all",
				card: normalized.view,
				delivery: "env",
				createdAt: previous?.createdAt ?? now,
				updatedAt: now,
				...(previous?.lastUsedAt !== undefined ? { lastUsedAt: previous.lastUsedAt } : {}),
			};
			// Whole-record rewrite: a replaced card never keeps the old number/CVC.
			await replaceSecret(this.#values, name, {
				number: normalized.number,
				...(normalized.cvc ? { cvc: normalized.cvc } : {}),
			});
			metadata.entries[name] = next;
			await this.#writeMetadata(metadata);
			await this.removeDeliveryFile(name);
			return this.#toView(name, next);
		});
	}

	/** Save (or replace) a contact. The nine fields go into the encrypted envelope. */
	async setContact(
		name: string,
		input: SecretContactFields,
		purpose?: string,
		scope?: unknown,
		bots?: SecretBots,
	): Promise<SecretEntryView> {
		validateSecretName(name);
		const normalized = normalizeContactFields(input);
		const requestedBots = bots !== undefined ? validateSecretBots(bots) : undefined;
		return await withWriteLock(this.metadataFile, async () => {
			const metadata = await this.#readMetadata();
			const previous = metadata.entries[name];
			const now = Date.now();
			const next: SecretMetadata["entries"][string] = {
				purpose: typeof purpose === "string" ? purpose : (previous?.purpose ?? ""),
				scope: normalizeSecretScope(scope, previous?.scope ?? "all"),
				kind: "contact",
				bots: requestedBots ?? previous?.bots ?? "all",
				contact: normalized.view,
				delivery: "env",
				createdAt: previous?.createdAt ?? now,
				updatedAt: now,
				...(previous?.lastUsedAt !== undefined ? { lastUsedAt: previous.lastUsedAt } : {}),
			};
			await replaceSecret(this.#values, name, { ...normalized.fields });
			metadata.entries[name] = next;
			await this.#writeMetadata(metadata);
			await this.removeDeliveryFile(name);
			return this.#toView(name, next);
		});
	}

	/**
	 * Edit a saved card's non-secret metadata (expiry, holder, billing contact).
	 * The number and CVC are never changed here — replacing the card is `setCard`.
	 */
	async updateCard(name: string, update: SecretCardUpdate): Promise<SecretEntryView> {
		validateSecretName(name);
		if (!isRecord(update)) throw new Error("Card update must be an object");
		return await withWriteLock(this.metadataFile, async () => {
			const metadata = await this.#readMetadata();
			const entry = metadata.entries[name];
			if (!entry) throw new Error(`Secret ${name} is not stored`);
			if (entry.kind !== "card" || !entry.card) throw new Error(`Secret ${name} is not a saved card`);
			const previous = entry.card;
			const expMonth = update.expMonth !== undefined ? cardExpiryMonth(update.expMonth) : previous.expMonth;
			const expYear = update.expYear !== undefined ? cardExpiryYear(update.expYear) : previous.expYear;
			const nameOnCard = update.name !== undefined ? cardHolderName(update.name) : previous.name;
			let billing = previous.billing;
			if (update.billing !== undefined) {
				if (update.billing === null || update.billing === "") {
					billing = undefined;
				} else if (typeof update.billing !== "string") {
					throw new Error("Billing contact must be a contact name");
				} else {
					const trimmed = update.billing.trim();
					if (trimmed === "") {
						billing = undefined;
					} else {
						const contact = metadata.entries[trimmed];
						if (!contact || contact.kind !== "contact") {
							throw new Error(`Billing contact "${trimmed}" does not exist; save it as a contact first.`);
						}
						billing = trimmed;
					}
				}
			}
			entry.card = {
				brand: previous.brand,
				last4: previous.last4,
				expMonth,
				expYear,
				...(nameOnCard ? { name: nameOnCard } : {}),
				...(billing ? { billing } : {}),
			};
			entry.updatedAt = Date.now();
			await this.#writeMetadata(metadata);
			return this.#toView(name, entry);
		});
	}

	/**
	 * Edit a saved contact's fields. A non-empty value sets the field, `""`
	 * deletes it, and an omitted key keeps the stored value. The nine fields are
	 * read and rewritten in the encrypted envelope; at least one must remain.
	 */
	async updateContact(name: string, update: SecretContactUpdate): Promise<SecretEntryView> {
		validateSecretName(name);
		if (!isRecord(update)) throw new Error("Contact update must be an object");
		return await withWriteLock(this.metadataFile, async () => {
			const metadata = await this.#readMetadata();
			const entry = metadata.entries[name];
			if (!entry) throw new Error(`Secret ${name} is not stored`);
			if (entry.kind !== "contact" || !entry.contact) throw new Error(`Secret ${name} is not a saved contact`);
			const record = await readSecret(this.#values, name);
			if (record === undefined) {
				throw new Error("The saved contact could not be read; unlock the vault and try again.");
			}
			const next: Record<string, string> = { ...record };
			for (const key of CONTACT_FIELD_KEYS) {
				const raw = (update as Record<string, unknown>)[key];
				if (raw === undefined) continue;
				if (raw === null || raw === "") {
					delete next[key];
					continue;
				}
				const value = normalizeContactField(key, raw);
				if (value === undefined) delete next[key];
				else next[key] = value;
			}
			const fields: SecretContactFields = {};
			for (const key of CONTACT_FIELD_KEYS) {
				const value = next[key];
				if (typeof value === "string" && value !== "") fields[key] = value;
			}
			if (Object.keys(fields).length === 0) throw new Error("A contact needs at least one non-empty field");
			await replaceSecret(this.#values, name, next);
			entry.contact = contactViewOf(fields);
			entry.updatedAt = Date.now();
			await this.#writeMetadata(metadata);
			return this.#toView(name, entry);
		});
	}

	/**
	 * Everything one card fill needs, for the daemon's own CDP typing. Never
	 * returned through a tool result. A bound billing contact must still exist,
	 * be a contact and carry a postal code — the fill refuses rather than guess.
	 */
	async cardFill(name: string): Promise<
		| {
				brand: SecretCardBrand;
				last4: string;
				expMonth: number;
				expYear: number;
				number: string;
				cvc?: string;
				name?: string;
				billing?: string;
				postalCode?: string;
		  }
		| undefined
	> {
		validateSecretName(name);
		const entry = await this.getEntry(name);
		if (entry?.kind !== "card" || !entry.card) return undefined;
		const record = await readSecret(this.#values, name);
		const number = record?.number;
		if (number === undefined) return undefined;
		const card = entry.card;
		let postalCode: string | undefined;
		if (card.billing !== undefined) {
			const billingEntry = await this.getEntry(card.billing);
			if (!billingEntry || billingEntry.kind !== "contact") {
				throw new Error(
					`Billing contact "${card.billing}" is no longer available; update the card's billing contact before filling.`,
				);
			}
			const billingRecord = await readSecret(this.#values, card.billing);
			const code = billingRecord?.postalCode;
			if (typeof code !== "string" || code === "") {
				throw new Error(
					`Billing contact "${card.billing}" has no postal code; update it before filling this card.`,
				);
			}
			postalCode = code;
		}
		return {
			brand: card.brand,
			last4: card.last4,
			expMonth: card.expMonth,
			expYear: card.expYear,
			number,
			...(record?.cvc ? { cvc: record.cvc } : {}),
			...(card.name ? { name: card.name } : {}),
			...(card.billing ? { billing: card.billing } : {}),
			...(postalCode ? { postalCode } : {}),
		};
	}

	/** The stored fields of one saved contact, for the daemon's own CDP typing. */
	async contactFill(name: string): Promise<SecretContactFields | undefined> {
		validateSecretName(name);
		const entry = await this.getEntry(name);
		if (entry?.kind !== "contact") return undefined;
		const record = await readSecret(this.#values, name);
		if (!record) return undefined;
		const fields: SecretContactFields = {};
		for (const key of CONTACT_FIELD_KEYS) {
			const value = record[key];
			if (typeof value === "string" && value !== "") fields[key] = value;
		}
		return Object.keys(fields).length > 0 ? fields : undefined;
	}

	/** Idempotent: an unknown name is already deleted. */
	async delete(name: string): Promise<void> {
		validateSecretName(name);
		await withWriteLock(this.metadataFile, async () => {
			const metadata = await this.#readMetadata();
			if (!(name in metadata.entries)) return;
			// Metadata is the discoverability source for injection, so removing
			// it first can never leave a value reachable by a future read.
			delete metadata.entries[name];
			await this.#writeMetadata(metadata);
			await deleteEnvelope(this.#values, name);
			await this.removeDeliveryFile(name);
		});
	}

	/**
	 * Record first use in the current process without a disk write per bash
	 * call. A session that starts later sees the persisted timestamp.
	 */
	async touch(name: string, alreadyTouched?: Set<string>): Promise<void> {
		if (alreadyTouched?.has(name)) return;
		alreadyTouched?.add(name);
		await withWriteLock(this.metadataFile, async () => {
			const metadata = await this.#readMetadata();
			const entry = metadata.entries[name];
			if (!entry) return;
			entry.lastUsedAt = Date.now();
			await this.#writeMetadata(metadata);
		});
	}

	/**
	 * Every readable non-login entry, for redaction and provider obfuscation.
	 *
	 * Unlike `values()`, this includes `http` entries: their values must still
	 * be scrubbed from tool output and provider requests even though no bash
	 * child or file consumer may receive them.
	 */
	async redactionValues(): Promise<
		Array<{
			name: string;
			purpose: string;
			scope: SecretScope;
			bots: SecretBots;
			delivery: SecretDelivery;
			value: string;
		}>
	> {
		const metadata = await this.#readMetadata();
		const out: Array<{
			name: string;
			purpose: string;
			scope: SecretScope;
			bots: SecretBots;
			delivery: SecretDelivery;
			value: string;
		}> = [];
		for (const [name, entry] of Object.entries(metadata.entries)) {
			// Only plain secrets reach bash/redaction. Logins, cards and contacts
			// never become an env var or file, so they are skipped here.
			if (entry.kind !== "secret") continue;
			const value = await this.getValue(name);
			if (value === undefined) {
				logger.warn("Agent secret could not be decrypted; skipping it", { name });
				continue;
			}
			out.push({
				name,
				purpose: entry.purpose,
				scope: entry.scope,
				bots: entry.bots,
				delivery: entry.delivery,
				value,
			});
		}
		return out.sort((a, b) => a.name.localeCompare(b.name));
	}

	/**
	 * Entries whose values may back a bash environment or a materialized file.
	 * HTTP-injection values stay out: only `secret_request` decrypts them, so
	 * no env/file consumer can accidentally receive one.
	 */
	async values(): Promise<
		Array<{
			name: string;
			purpose: string;
			scope: SecretScope;
			bots: SecretBots;
			delivery: SecretDelivery;
			value: string;
		}>
	> {
		return (await this.redactionValues()).filter(entry => entry.delivery !== "http");
	}

	/** Availability without exposing the value to the caller. A login is available
	 *  when its password can be decrypted, even though `getValue` never returns it. */
	/** Availability without exposing the value to the caller. A login, card or
	 *  contact is available when its sealed record can be decrypted, even though
	 *  `getValue` never returns any of them. */
	async available(name: string): Promise<boolean> {
		const entry = await this.getEntry(name);
		if (!entry) return false;
		if (entry.kind === "login") return (await this.loginCredentials(name)) !== undefined;
		if (entry.kind === "card") return (await readSecret(this.#values, name))?.number !== undefined;
		if (entry.kind === "contact") return (await this.contactFill(name)) !== undefined;
		return (await this.getValue(name)) !== undefined;
	}

	#toView(name: string, entry: SecretMetadata["entries"][string]): SecretEntryView {
		return {
			name,
			purpose: entry.purpose,
			scope: entry.scope,
			kind: entry.kind,
			bots: entry.bots,
			...(entry.login
				? {
						login: {
							...entry.login,
							alsoOn: [...entry.login.alsoOn],
							extraFields: entry.login.extraFields.map(field => ({ ...field })),
						},
					}
				: {}),
			...(entry.card ? { card: { ...entry.card } } : {}),
			...(entry.contact ? { contact: { ...entry.contact } } : {}),
			delivery: entry.delivery,
			...(entry.http ? { http: { ...entry.http, origins: [...entry.http.origins] } } : {}),
			...(entry.proxy
				? {
						proxy: {
							scheme: entry.proxy.scheme,
							...(entry.proxy.header ? { header: entry.proxy.header } : {}),
							...(entry.proxy.username ? { username: entry.proxy.username } : {}),
							rules: entry.proxy.rules.map(rule => ({
								host: rule.host,
								...(rule.pathPrefix ? { pathPrefix: rule.pathPrefix } : {}),
								methods: [...rule.methods],
							})),
						},
					}
				: {}),
			createdAt: entry.createdAt,
			updatedAt: entry.updatedAt,
			...(entry.lastUsedAt !== undefined ? { lastUsedAt: entry.lastUsedAt } : {}),
		};
	}
}

const stores = new Map<string, AgentSecretStore>();

/** One store per resolved agent dir, so locks are shared inside a process. */
export function getAgentSecretStore(agentDir: string): AgentSecretStore {
	const resolved = path.resolve(agentDir);
	let store = stores.get(resolved);
	if (!store) {
		store = new AgentSecretStore(resolved);
		stores.set(resolved, store);
	}
	return store;
}

/**
 * What the card must collect. `fill` asks for a value; `allow` extends an
 * existing entry's scope; `login` asks for a website sign-in; `card` and
 * `contact` collect a payment card or contact form. None of them ever reaches
 * the model as a value.
 */
export type AgentSecretRequestKind = "fill" | "allow" | "login" | "card" | "contact";

/** Tool → UI request. Carries no value and no request id; the host assigns one. */
export interface AgentSecretRequest {
	name: string;
	purpose: string;
	/** For `login`: the page the agent is on, so the card can prefill its site. */
	site?: string;
	/** For `login`: the asking session's current URL, shown as the form it saves. */
	url?: string;
	/** Optional https:// page where the user can obtain the credential. */
	helpUrl?: string;
	/** For `login`: extra field labels the card should collect (labels only, never values). */
	extraFields?: Array<{ label: string; hidden?: boolean }>;
	/** For `login`: extra exact origins this login also fills on. */
	alsoOn?: string[];
	/** For `card`: saved contacts the card may bind as its billing contact. */
	billingContacts?: string[];
	/** For `card`: a billing contact the request proposes to preselect. */
	billing?: string;
	/** The asking session's bot, when it is a bot: the card defaults the grant to this bot. */
	botId?: string;
	botName?: string;
	/** Optional card hint when no external provider entry is available. */
	providerHint?: string;
	kind: AgentSecretRequestKind;
	/** Proposed delivery for a new save; a stored entry keeps its own. */
	delivery?: SecretDelivery;
	/** HTTP-injection configuration when the proposed delivery is `http`. */
	http?: SecretHttpConfig;
	/** Proxy routing metadata when the proposed delivery is `proxy`. */
	proxy?: SecretProxyConfig;
	/** The asking session's working directory; `allow` extends the scope to it. */
	workspace?: string;
	/**
	 * Entries the user may reuse instead of retyping a value.
	 *
	 * Only names and the non-secret half: a card shows what exists so a person
	 * who already saved this credential can pick it. Picking one resolves the
	 * request as `allow`, so the tool receives it under its own name and no
	 * value is ever copied between entries.
	 */
	alternatives?: AgentSecretAlternative[];
}

/** One reusable entry offered on a card. */
export interface AgentSecretAlternative {
	name: string;
	purpose: string;
	/** For a login: its site, so the picker can show what it is for. */
	site?: string;
	username?: string;
	/** Why it is offered: same value type, or the same site for a login. */
	reason: "same-site" | "available";
	/** Present for a read-only external provider entry. */
	source?: SecretProviderSource;
	readOnly?: boolean;
}

/**
 * UI → tool decision. The host persists `save` itself, so the value never
 * travels back through the tool, its result, or the transcript.
 */
export interface AgentSecretAnswer {
	action: "save" | "allow" | "cancel";
	/**
	 * The saved entry the user picked instead of typing a value.
	 *
	 * Present with `allow`: the tool is then told to use that name, and the
	 * daemon extends its scope to the asking workspace. No value is copied, so
	 * the picked entry keeps its own name and its own audit trail.
	 */
	picked?: string;
}

/** Duck-typed extension of the host UI context used by the daemon bridge. */
export interface AgentSecretUIContext {
	requestSecret?(request: AgentSecretRequest): Promise<AgentSecretAnswer | undefined>;
}
