/**
 * Vault page types, constants, and pure helpers shared by the settings page
 * and its add/edit forms. The page never renders a stored secret value; these
 * helpers only format metadata the daemon already returned.
 */

import { type SegmentedOption, type TranslationKey, t } from "@musepi/client-core";
import { formatWhen } from "@musepi/client-core/src/lib/format";
import type { ProxyFieldDraft, SecretProxyConfig } from "./proxy";

/** Wire contract for the daemon's `secret.*` methods. Timestamps are epoch ms. */
export type SecretScope = "all" | string[];
export type SecretDelivery = "env" | "file" | "http" | "proxy";
export type SecretKind = "secret" | "login" | "card" | "contact";
/** `"all"` or the bot ids an entry is granted to; a user session is never restricted. */
export type SecretBots = "all" | string[];

export type SecretCardBrand = "visa" | "mastercard" | "amex" | "discover" | "unionpay" | "other";

interface SecretCardView {
	brand: SecretCardBrand;
	last4: string;
	expMonth: number;
	expYear: number;
	name?: string;
	billing?: string;
}

export interface SecretContactView {
	name?: string;
	hasAddress: boolean;
	hasPhone: boolean;
	hasEmail: boolean;
}

export type SecretProviderKind = "onepassword" | "bitwarden" | "bitwarden-secrets";

interface SecretProviderSource {
	provider: SecretProviderKind;
	label: string;
	vault?: string;
}

export interface SecretProviderStatusView {
	kind: SecretProviderKind;
	label: string;
	state: "disconnected" | "connecting" | "ready" | "locked" | "error";
	connected: boolean;
	error?: string;
	accountHint?: string;
	lastSyncAt?: number;
	itemCount?: number;
	vaults?: Array<{ id: string; label: string; count?: number }>;
}

export const PROVIDER_KINDS: readonly SecretProviderKind[] = ["onepassword", "bitwarden", "bitwarden-secrets"];

export function providerFallbackLabel(kind: SecretProviderKind): string {
	switch (kind) {
		case "onepassword":
			return t("settings.secretsProviderLabelOnepassword");
		case "bitwarden":
			return t("settings.secretsProviderLabelBitwarden");
		case "bitwarden-secrets":
			return t("settings.secretsProviderLabelBitwardenSecrets");
	}
}

export interface ProviderFormState {
	kind: SecretProviderKind;
	token: string;
	server: string;
	clientId: string;
	clientSecret: string;
	masterPassword: string;
	accessToken: string;
}

export interface SecretLoginFieldView {
	label: string;
	hidden: boolean;
}

export type SecretHttpScheme = "bearer" | "header" | "basic";

export interface SecretHttpConfig {
	scheme: SecretHttpScheme;
	header?: string;
	username?: string;
	origins: string[];
}

export interface SecretLoginView {
	site: string;
	hosts: string[];
	exactHost: boolean;
	username: string;
	hasTotp: boolean;
	/** Extra exact origins this login also fills on (older daemons omit it). */
	alsoOn?: string[];
	/** Extra field labels and masking (older daemons omit it). */
	extraFields?: SecretLoginFieldView[];
}

export interface SecretEntryView {
	name: string;
	purpose: string;
	scope: SecretScope;
	/** `secret` for a value the agent uses; `login`/`card`/`contact` for browser-only credentials.
	 *  Absent on older daemons reads as `secret`. */
	kind?: SecretKind;
	/** Which bots may use this entry; absent on older daemons reads as `"all"`. */
	bots?: SecretBots;
	/** Present on a read-only entry projected from an external provider. */
	source?: SecretProviderSource;
	readOnly?: boolean;
	readable?: boolean;
	/** Present exactly when `kind` is `login`. */
	login?: SecretLoginView;
	/** Present exactly when `kind` is `card`. Never the number or CVC. */
	card?: SecretCardView;
	/** Present exactly when `kind` is `contact`. Never the field values. */
	contact?: SecretContactView;
	delivery: SecretDelivery;
	/** Present exactly when `delivery` is `http`. */
	http?: SecretHttpConfig;
	/** Present exactly when `delivery` is `proxy` (W536 backend contract). */
	proxy?: SecretProxyConfig;
	createdAt: number;
	updatedAt: number;
	lastUsedAt?: number;
}

export function entryKind(entry: SecretEntryView): SecretKind {
	return entry.kind === "login" || entry.kind === "card" || entry.kind === "contact" ? entry.kind : "secret";
}

export function cardBrandLabel(brand: SecretCardBrand): string {
	switch (brand) {
		case "visa":
			return t("settings.secretsCardBrandVisa");
		case "mastercard":
			return t("settings.secretsCardBrandMastercard");
		case "amex":
			return t("settings.secretsCardBrandAmex");
		case "discover":
			return t("settings.secretsCardBrandDiscover");
		case "unionpay":
			return t("settings.secretsCardBrandUnionPay");
		default:
			return t("settings.secretsCardBrandOther");
	}
}

/** Local brand preview for the add-card form (the daemon re-detects on save). */
export function cardBrandPreview(value: string): SecretCardBrand | null {
	const digits = value.replace(/\D/g, "");
	if (digits.length < 2) return null;
	if (/^4/.test(digits)) return "visa";
	if (/^(5[1-5]|2[2-7])/.test(digits)) return "mastercard";
	if (/^3[47]/.test(digits)) return "amex";
	if (/^62/.test(digits)) return "unionpay";
	if (/^(6011|64[4-9]|65)/.test(digits)) return "discover";
	return "other";
}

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

/** The nine contact fields in display order (data attribute suffix = key). */
export const CONTACT_FIELD_KEYS = [
	"name",
	"line1",
	"line2",
	"city",
	"region",
	"postalCode",
	"country",
	"phone",
	"email",
] as const;
export type ContactFieldKey = (typeof CONTACT_FIELD_KEYS)[number];

/** Max lengths mirroring the daemon's validation. */
export const CONTACT_FIELD_MAX: Record<ContactFieldKey, number> = {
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

export function emptyContactFields(): Record<ContactFieldKey, string> {
	return { name: "", line1: "", line2: "", city: "", region: "", postalCode: "", country: "", phone: "", email: "" };
}

export function contactSummary(contact: SecretContactView | undefined): string {
	if (!contact) return "";
	const parts: string[] = [];
	if (contact.name) parts.push(contact.name);
	if (contact.hasAddress) parts.push(t("settings.secretsContactHasAddress"));
	if (contact.hasPhone) parts.push(t("settings.secretsContactHasPhone"));
	if (contact.hasEmail) parts.push(t("settings.secretsContactHasEmail"));
	return parts.join(" · ") || t("settings.secretsContactEmptySummary");
}

export function entryBots(entry: SecretEntryView): SecretBots {
	return entry.bots === undefined ? "all" : entry.bots;
}

export function loginAlsoOn(login: SecretLoginView | undefined): string[] {
	return Array.isArray(login?.alsoOn) ? login.alsoOn : [];
}

export function loginExtraFields(login: SecretLoginView | undefined): SecretLoginFieldView[] {
	return Array.isArray(login?.extraFields) ? login.extraFields : [];
}

/** A bot as the page needs it: an id to grant and a name to show. */
export interface BotOption {
	id: string;
	name: string;
}

export interface SecretStatusResult {
	mode: "encrypted";
	count: number;
	/** How the master key is stored: a plain key file, or wrapped by a passphrase. */
	protectedBy?: "key-file" | "passphrase";
	/** A passphrase is required and this daemon process has not unlocked the store. */
	locked?: boolean;
	reason?: "missing-passphrase" | "wrong-passphrase" | "passphrase-source";
	/** The connector token store, which follows the same passphrase as the vault. */
	connectors?: { protectedBy: "key-file" | "passphrase"; locked: boolean };
}

export interface SecretListResult {
	entries: SecretEntryView[];
	count: number;
}

/** One configured server as the vault page sees it (`mcp.servers.list`). */
export interface McpServerOption {
	name: string;
	target: string;
}

/** A recorded grant (`secret.mcpGrants`). */
export interface McpGrant {
	server: string;
	target: string;
	keys: string[];
}

/** Which servers may use one stored key; `checked` holds server names. */
export interface GrantFormState {
	entry: SecretEntryView;
	servers: McpServerOption[];
	grants: McpGrant[];
	checked: string[];
}

export const SECRET_NAME_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
export const MIN_SECRET_VALUE_LENGTH = 4;
export const MIN_PASSPHRASE_LENGTH = 8;
export const MAX_LOGIN_EXTRA_FIELDS = 6;
const MAX_LOGIN_TOTAL_FIELDS = 8;
export const MAX_LOGIN_ALSO_ON = 10;
const MAX_LOGIN_FIELD_LABEL_LENGTH = 40;

/** One extra-field row being typed in the add-login or edit panel. */
export interface LoginExtraRow {
	label: string;
	/** Masked or plain input value; empty means "keep the stored one" for an existing field on edit. */
	value: string;
	hidden: boolean;
	/** Edit panel only: the stored label this row came from, so an untouched blank value keeps it. */
	originalLabel?: string;
}

/** Built per render, not at module scope: a module-level `t()` freezes the
 *  locale the page was first imported under, so switching language would leave
 *  these two labels in the old one. */
export function deliveryOptions(): readonly SegmentedOption<SecretDelivery>[] {
	// SecretForm is only mounted for locally saved secret-kind entries
	// (login/card/contact forms and external provider rows never use it), so
	// the proxy option is offered here and nowhere else.
	return [
		{ value: "env", label: t("settings.secretsDeliveryEnv") },
		{ value: "file", label: t("settings.secretsDeliveryFile") },
		{ value: "http", label: t("settings.secretsDeliveryHttp") },
		{ value: "proxy", label: t("settings.secretsDeliveryProxy") },
	];
}

export function httpSchemeOptions(): readonly SegmentedOption<SecretHttpScheme>[] {
	return [
		{ value: "bearer", label: t("settings.secretsHttpSchemeBearer") },
		{ value: "header", label: t("settings.secretsHttpSchemeHeader") },
		{ value: "basic", label: t("settings.secretsHttpSchemeBasic") },
	];
}

export function httpSchemeName(scheme: SecretHttpScheme | undefined): string {
	if (scheme === "header") return t("settings.secretsHttpSchemeHeader");
	if (scheme === "basic") return t("settings.secretsHttpSchemeBasic");
	return t("settings.secretsHttpSchemeBearer");
}

export function deliveryHint(delivery: SecretDelivery): string {
	if (delivery === "file") return t("settings.secretsDeliveryFileHint");
	if (delivery === "http") return t("settings.secretsDeliveryHttpHint");
	if (delivery === "proxy") return t("settings.secretsDeliveryProxyHint");
	return t("settings.secretsDeliveryEnvHint");
}

export function parseHttpOrigins(raw: string): string[] {
	return raw
		.split(/[\n,]+/u)
		.map(origin => origin.trim())
		.filter(origin => origin !== "");
}

export interface SecretFormState {
	mode: "add" | "replace";
	name: string;
	purpose: string;
	value: string;
	delivery: SecretDelivery;
	httpScheme: SecretHttpScheme;
	httpHeader: string;
	httpUsername: string;
	httpOrigins: string;
	/** Proxy delivery draft (only rendered when delivery === "proxy"). */
	proxy: ProxyFieldDraft;
}

/** Add-login form: the password and optional TOTP key stay in masked inputs
 *  owned by this state and are dropped with the form on success/close. */
export interface LoginFormState {
	name: string;
	site: string;
	username: string;
	password: string;
	totp: string;
	purpose: string;
	exactHost: boolean;
	/** Extra fields the login should collect (label + value + masking). */
	extraFields: LoginExtraRow[];
	/** Extra exact https origins this login also fills on. */
	alsoOn: string[];
}

/** Edit/authorize panel state: the bots grant plus an entry's non-secret half. */
export interface EditFormState {
	entry: SecretEntryView;
	botsMode: "all" | "some";
	/** Checked bot ids when `botsMode === "some"`. */
	botIds: string[];
	/** Login metadata; empty for other kinds. */
	site: string;
	username: string;
	exactHost: boolean;
	alsoOn: string[];
	extraFields: LoginExtraRow[];
	/** Remove the stored TOTP setup key (edit panel never shows the key itself). */
	clearTotp: boolean;
	/** Card metadata (non-sensitive): expiry, holder, billing contact. */
	cardExpMonth: string;
	cardExpYear: string;
	cardHolder: string;
	cardBilling: string;
	/** Contact fields: blank input = keep, checked clear = delete, text = set. */
	contactValues: Record<ContactFieldKey, string>;
	contactClears: Record<ContactFieldKey, boolean>;
	/** Proxy config/rules draft for a proxy-delivery secret (value untouched). */
	proxy: ProxyFieldDraft;
}

/** Add / replace card form state: number and CVC are masked and cleared after save. */
export interface CardFormState {
	mode: "add" | "replace";
	name: string;
	purpose: string;
	number: string;
	expMonth: string;
	expYear: string;
	cvc: string;
	holder: string;
	billing: string;
}

export function providerStatusText(status: SecretProviderStatusView | undefined): string {
	const state = status?.state ?? "disconnected";
	switch (state) {
		case "ready":
			return t("settings.secretsProviderReady", { count: status?.itemCount ?? 0 });
		case "connecting":
			return t("settings.secretsProviderConnecting");
		case "locked":
			return t("settings.secretsProviderLocked");
		case "error":
			return t("settings.secretsProviderError");
		default:
			return t("settings.secretsProviderDisconnected");
	}
}

/** Add / replace contact form state (nine fields; at least one non-empty). */
export interface ContactFormState {
	mode: "add" | "replace";
	name: string;
	purpose: string;
	fields: Record<ContactFieldKey, string>;
}

export type KindFilter = "all" | "login" | "secret" | "card" | "contact";

export function filterOptions(counts: {
	all: number;
	login: number;
	secret: number;
	card: number;
	contact: number;
}): readonly SegmentedOption<KindFilter>[] {
	return [
		{ value: "all", label: t("settings.secretsFilterAll", { count: counts.all }) },
		{ value: "login", label: t("settings.secretsFilterLogins", { count: counts.login }) },
		{ value: "secret", label: t("settings.secretsFilterSecrets", { count: counts.secret }) },
		{ value: "card", label: t("settings.secretsFilterCards", { count: counts.card }) },
		{ value: "contact", label: t("settings.secretsFilterContacts", { count: counts.contact }) },
	];
}

/** `unlock` opens a locked store; `protect`, `change` and `remove` change how the key is stored. */
export type ProtectionMode = "unlock" | "protect" | "change" | "remove";

export interface ProtectionState {
	mode: ProtectionMode;
	/** The passphrase typed in the first field: to prove, or the new one when protecting. */
	passphrase: string;
	/** Only for `change`: the replacement passphrase. */
	next: string;
	confirm: string;
}

export function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function lastUsedText(entry: SecretEntryView): string {
	return entry.lastUsedAt && entry.lastUsedAt > 0
		? t("settings.secretsLastUsed", { when: formatWhen(entry.lastUsedAt) })
		: "";
}

export function scopeLabel(scope: SecretScope): string {
	return scope === "all"
		? t("settings.secretsScopeAll")
		: t("settings.secretsScopeWorkspaces", { count: scope.length });
}

export function lockedReasonText(reason: SecretStatusResult["reason"]): string {
	switch (reason) {
		case "wrong-passphrase":
			return t("settings.secretsLockedWrong");
		case "passphrase-source":
			return t("settings.secretsLockedSource");
		default:
			return t("settings.secretsLockedMissing");
	}
}

/**
 * Validate the extra-field rows of the add-login form or edit panel.
 * Untouched blank rows are ignored; in edit mode a stored label with a blank
 * value means "keep the stored value". Returns a user-facing message or null.
 */
export function validateExtraRows(rows: LoginExtraRow[], mode: "add" | "edit", hasTotp: boolean): string | null {
	const seen = new Set<string>();
	let count = 0;
	for (const row of rows) {
		const label = row.label.trim();
		const value = row.value;
		if (label === "" && value === "") continue;
		if (label === "") return t("settings.secretsLoginExtraLabelRequired");
		if (label.length > MAX_LOGIN_FIELD_LABEL_LENGTH) {
			return t("settings.secretsLoginExtraLabelTooLong", { max: MAX_LOGIN_FIELD_LABEL_LENGTH });
		}
		const key = label.toLowerCase();
		if (seen.has(key)) return t("settings.secretsLoginExtraDuplicate", { label });
		seen.add(key);
		const keepsStored = mode === "edit" && row.originalLabel !== undefined && row.originalLabel.toLowerCase() === key;
		if (value === "" && !keepsStored) return t("settings.secretsLoginExtraValueRequired", { label });
		count++;
	}
	if (count > MAX_LOGIN_EXTRA_FIELDS) {
		return t("settings.secretsLoginExtraTooMany", { max: MAX_LOGIN_EXTRA_FIELDS });
	}
	if (2 + (hasTotp ? 1 : 0) + count > MAX_LOGIN_TOTAL_FIELDS) {
		return t("settings.secretsLoginExtraTotal", { max: MAX_LOGIN_TOTAL_FIELDS });
	}
	return null;
}

/** Validate and normalise the alsoOn inputs to exact https origins. */
export function normalizeAlsoOnInput(origins: string[]): { value: string[]; error: string | null } {
	const out: string[] = [];
	for (const raw of origins) {
		const trimmed = raw.trim();
		if (trimmed === "") continue;
		let url: URL;
		try {
			url = new URL(trimmed);
		} catch {
			return { value: [], error: t("settings.secretsLoginAlsoOnInvalid", { value: trimmed }) };
		}
		if (url.protocol !== "https:") {
			return { value: [], error: t("settings.secretsLoginAlsoOnInvalid", { value: trimmed }) };
		}
		const origin = url.origin;
		if (!out.includes(origin)) out.push(origin);
	}
	if (out.length > MAX_LOGIN_ALSO_ON) {
		return { value: [], error: t("settings.secretsLoginAlsoOnTooMany", { max: MAX_LOGIN_ALSO_ON }) };
	}
	return { value: out, error: null };
}

export const CONTACT_FIELD_UI: ReadonlyArray<{
	key: ContactFieldKey;
	labelKey: TranslationKey;
	placeholderKey: TranslationKey;
	type?: string;
	autoComplete?: string;
}> = [
	{
		key: "name",
		labelKey: "settings.secretsContactFieldName",
		placeholderKey: "settings.secretsContactFieldNamePlaceholder",
		autoComplete: "name",
	},
	{
		key: "line1",
		labelKey: "settings.secretsContactFieldLine1",
		placeholderKey: "settings.secretsContactFieldLine1Placeholder",
		autoComplete: "address-line1",
	},
	{
		key: "line2",
		labelKey: "settings.secretsContactFieldLine2",
		placeholderKey: "settings.secretsContactFieldLine2Placeholder",
		autoComplete: "address-line2",
	},
	{
		key: "city",
		labelKey: "settings.secretsContactFieldCity",
		placeholderKey: "settings.secretsContactFieldCityPlaceholder",
		autoComplete: "address-level2",
	},
	{
		key: "region",
		labelKey: "settings.secretsContactFieldRegion",
		placeholderKey: "settings.secretsContactFieldRegionPlaceholder",
		autoComplete: "address-level1",
	},
	{
		key: "postalCode",
		labelKey: "settings.secretsContactFieldPostalCode",
		placeholderKey: "settings.secretsContactFieldPostalCodePlaceholder",
		autoComplete: "postal-code",
	},
	{
		key: "country",
		labelKey: "settings.secretsContactFieldCountry",
		placeholderKey: "settings.secretsContactFieldCountryPlaceholder",
		autoComplete: "country-name",
	},
	{
		key: "phone",
		labelKey: "settings.secretsContactFieldPhone",
		placeholderKey: "settings.secretsContactFieldPhonePlaceholder",
		type: "tel",
		autoComplete: "tel",
	},
	{
		key: "email",
		labelKey: "settings.secretsContactFieldEmail",
		placeholderKey: "settings.secretsContactFieldEmailPlaceholder",
		type: "email",
		autoComplete: "email",
	},
];
