/**
 * Settings → 智能体 → 保险库: the agent secret vault.
 *
 * Values are write-only over this page: the daemon returns metadata only
 * (`secret.list`), and every input that accepts a value is a masked field.
 * The page never renders a stored value, offers a reveal toggle, or keeps a
 * value after its form closes. A pasted .env is parsed here and stored as one
 * entry per `NAME=value`; its text is dropped when the form closes.
 *
 * The store is always encrypted with a local per-profile master key, so the
 * page states the fact once in its footnote. The master key itself is either a
 * plain 0600 file or wrapped by a user passphrase; the protection row at the
 * top switches between the two and unlocks a locked store for this process
 * only. `packages/coding-agent/src/secrets/agent-store.ts` writes one
 * AES-256-GCM envelope per name and a metadata sidecar at 0600; a value reaches
 * a bash child as `$MUSEPI_SECRET_<NAME>`, tool output shows `[secret:NAME]`,
 * and the provider boundary carries a keyed placeholder instead of the value.
 */

import type { RpcClient } from "@musepi/client-core";
import { SearchField, Segmented, type SegmentedOption, type TranslationKey, t } from "@musepi/client-core";
import { formatWhen } from "@musepi/client-core/src/lib/format";
import { tapFeedback } from "@musepi/client-core/src/lib/haptic";
import { useConfirm } from "@musepi/client-core/src/lib/prompt-dialog";
import { Checkbox, GuiSelect, HeightMorph } from "@musepi/client-ui-primitives";
import { CreditCard, KeyRound, Lock, LogIn, Plus, RefreshCw, Trash2, User, X } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useState } from "react";
import { proxyFieldErrorSummary, SecretProxyFields } from "./ProxyFields";
import { SecretProxyUsesPanel } from "./ProxyUsesPanel";
import {
	emptyProxyFieldDraft,
	type ProxyFieldDraft,
	proxyFieldDraftFromView,
	proxyRuleSummary,
	proxyRulesSummary,
	proxyUsesFromPayload,
	type SecretProxyConfig,
	type SecretProxyUse,
	validateProxyDraft,
} from "./proxy";
import { requestProxyUses } from "./proxy-wiring";

/** The members this contribution renders with; declared here so the plugin
 *  depends on what it uses, not on the host's whole slot interface. */
interface SlotProps {
	rpc?: RpcClient | null;
}

/** Wire contract for the daemon's `secret.*` methods. Timestamps are epoch ms. */
type SecretScope = "all" | string[];
type SecretDelivery = "env" | "file" | "http" | "proxy";
type SecretKind = "secret" | "login" | "card" | "contact";
/** `"all"` or the bot ids an entry is granted to; a user session is never restricted. */
type SecretBots = "all" | string[];

type SecretCardBrand = "visa" | "mastercard" | "amex" | "discover" | "unionpay" | "other";

interface SecretCardView {
	brand: SecretCardBrand;
	last4: string;
	expMonth: number;
	expYear: number;
	name?: string;
	billing?: string;
}

interface SecretContactView {
	name?: string;
	hasAddress: boolean;
	hasPhone: boolean;
	hasEmail: boolean;
}

type SecretProviderKind = "onepassword" | "bitwarden" | "bitwarden-secrets";

interface SecretProviderSource {
	provider: SecretProviderKind;
	label: string;
	vault?: string;
}

interface SecretProviderStatusView {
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

const PROVIDER_KINDS: readonly SecretProviderKind[] = ["onepassword", "bitwarden", "bitwarden-secrets"];

function providerFallbackLabel(kind: SecretProviderKind): string {
	switch (kind) {
		case "onepassword":
			return t("settings.secretsProviderLabelOnepassword");
		case "bitwarden":
			return t("settings.secretsProviderLabelBitwarden");
		case "bitwarden-secrets":
			return t("settings.secretsProviderLabelBitwardenSecrets");
	}
}

interface ProviderFormState {
	kind: SecretProviderKind;
	token: string;
	server: string;
	clientId: string;
	clientSecret: string;
	masterPassword: string;
	accessToken: string;
}

interface SecretLoginFieldView {
	label: string;
	hidden: boolean;
}

type SecretHttpScheme = "bearer" | "header" | "basic";

interface SecretHttpConfig {
	scheme: SecretHttpScheme;
	header?: string;
	username?: string;
	origins: string[];
}

interface SecretLoginView {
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

interface SecretEntryView {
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

function entryKind(entry: SecretEntryView): SecretKind {
	return entry.kind === "login" || entry.kind === "card" || entry.kind === "contact" ? entry.kind : "secret";
}

function cardBrandLabel(brand: SecretCardBrand): string {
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
function cardBrandPreview(value: string): SecretCardBrand | null {
	const digits = value.replace(/\D/g, "");
	if (digits.length < 2) return null;
	if (/^4/.test(digits)) return "visa";
	if (/^(5[1-5]|2[2-7])/.test(digits)) return "mastercard";
	if (/^3[47]/.test(digits)) return "amex";
	if (/^62/.test(digits)) return "unionpay";
	if (/^(6011|64[4-9]|65)/.test(digits)) return "discover";
	return "other";
}

function luhnValid(digits: string): boolean {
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
const CONTACT_FIELD_KEYS = [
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
type ContactFieldKey = (typeof CONTACT_FIELD_KEYS)[number];

/** Max lengths mirroring the daemon's validation. */
const CONTACT_FIELD_MAX: Record<ContactFieldKey, number> = {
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

function emptyContactFields(): Record<ContactFieldKey, string> {
	return { name: "", line1: "", line2: "", city: "", region: "", postalCode: "", country: "", phone: "", email: "" };
}

function contactSummary(contact: SecretContactView | undefined): string {
	if (!contact) return "";
	const parts: string[] = [];
	if (contact.name) parts.push(contact.name);
	if (contact.hasAddress) parts.push(t("settings.secretsContactHasAddress"));
	if (contact.hasPhone) parts.push(t("settings.secretsContactHasPhone"));
	if (contact.hasEmail) parts.push(t("settings.secretsContactHasEmail"));
	return parts.join(" · ") || t("settings.secretsContactEmptySummary");
}

function entryBots(entry: SecretEntryView): SecretBots {
	return entry.bots === undefined ? "all" : entry.bots;
}

function loginAlsoOn(login: SecretLoginView | undefined): string[] {
	return Array.isArray(login?.alsoOn) ? login.alsoOn : [];
}

function loginExtraFields(login: SecretLoginView | undefined): SecretLoginFieldView[] {
	return Array.isArray(login?.extraFields) ? login.extraFields : [];
}

/** A bot as the page needs it: an id to grant and a name to show. */
interface BotOption {
	id: string;
	name: string;
}

interface SecretStatusResult {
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

interface SecretListResult {
	entries: SecretEntryView[];
	count: number;
}

/** One configured server as the vault page sees it (`mcp.servers.list`). */
interface McpServerOption {
	name: string;
	target: string;
}

/** A recorded grant (`secret.mcpGrants`). */
interface McpGrant {
	server: string;
	target: string;
	keys: string[];
}

/** Which servers may use one stored key; `checked` holds server names. */
interface GrantFormState {
	entry: SecretEntryView;
	servers: McpServerOption[];
	grants: McpGrant[];
	checked: string[];
}

const SECRET_NAME_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
const MIN_SECRET_VALUE_LENGTH = 4;
const MIN_PASSPHRASE_LENGTH = 8;
const MAX_LOGIN_EXTRA_FIELDS = 6;
const MAX_LOGIN_TOTAL_FIELDS = 8;
const MAX_LOGIN_ALSO_ON = 10;
const MAX_LOGIN_FIELD_LABEL_LENGTH = 40;

/** One extra-field row being typed in the add-login or edit panel. */
interface LoginExtraRow {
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
function deliveryOptions(): readonly SegmentedOption<SecretDelivery>[] {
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

function httpSchemeOptions(): readonly SegmentedOption<SecretHttpScheme>[] {
	return [
		{ value: "bearer", label: t("settings.secretsHttpSchemeBearer") },
		{ value: "header", label: t("settings.secretsHttpSchemeHeader") },
		{ value: "basic", label: t("settings.secretsHttpSchemeBasic") },
	];
}

function httpSchemeName(scheme: SecretHttpScheme | undefined): string {
	if (scheme === "header") return t("settings.secretsHttpSchemeHeader");
	if (scheme === "basic") return t("settings.secretsHttpSchemeBasic");
	return t("settings.secretsHttpSchemeBearer");
}

function deliveryHint(delivery: SecretDelivery): string {
	if (delivery === "file") return t("settings.secretsDeliveryFileHint");
	if (delivery === "http") return t("settings.secretsDeliveryHttpHint");
	if (delivery === "proxy") return t("settings.secretsDeliveryProxyHint");
	return t("settings.secretsDeliveryEnvHint");
}

function parseHttpOrigins(raw: string): string[] {
	return raw
		.split(/[\n,]+/u)
		.map(origin => origin.trim())
		.filter(origin => origin !== "");
}

interface SecretFormState {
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
interface LoginFormState {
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
interface EditFormState {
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
interface CardFormState {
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

function providerStatusText(status: SecretProviderStatusView | undefined): string {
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
interface ContactFormState {
	mode: "add" | "replace";
	name: string;
	purpose: string;
	fields: Record<ContactFieldKey, string>;
}

type KindFilter = "all" | "login" | "secret" | "card" | "contact";

function filterOptions(counts: {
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
type ProtectionMode = "unlock" | "protect" | "change" | "remove";

interface ProtectionState {
	mode: ProtectionMode;
	/** The passphrase typed in the first field: to prove, or the new one when protecting. */
	passphrase: string;
	/** Only for `change`: the replacement passphrase. */
	next: string;
	confirm: string;
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function lastUsedText(entry: SecretEntryView): string {
	return entry.lastUsedAt && entry.lastUsedAt > 0
		? t("settings.secretsLastUsed", { when: formatWhen(entry.lastUsedAt) })
		: "";
}

function scopeLabel(scope: SecretScope): string {
	return scope === "all"
		? t("settings.secretsScopeAll")
		: t("settings.secretsScopeWorkspaces", { count: scope.length });
}

function lockedReasonText(reason: SecretStatusResult["reason"]): string {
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
function validateExtraRows(rows: LoginExtraRow[], mode: "add" | "edit", hasTotp: boolean): string | null {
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
function normalizeAlsoOnInput(origins: string[]): { value: string[]; error: string | null } {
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

function WarningLine({ message, onRetry }: { message: string; onRetry?: () => void }): ReactNode {
	return (
		<div className="gui-secret-warning">
			<span className="gui-secret-warning-text">{message}</span>
			{onRetry && (
				<button type="button" className="gui-btn gui-btn-ghost gui-btn-icon" onClick={onRetry}>
					<RefreshCw size={12} aria-hidden="true" /> {t("settings.secretsRetry")}
				</button>
			)}
		</div>
	);
}

/** Add and replace share one masked field set; replace keeps the stored name
 *  and purpose so the upsert only touches the value. */
function SecretForm({
	form,
	busy,
	locked,
	error,
	proxyShowErrors,
	onChange,
	onCancel,
	onSubmit,
}: {
	form: SecretFormState;
	busy: boolean;
	locked: boolean;
	error: string | null;
	proxyShowErrors: boolean;
	onChange(patch: Partial<SecretFormState>): void;
	onCancel(): void;
	onSubmit(): void;
}): ReactNode {
	return (
		<form
			className="gui-agent-card gui-secret-form"
			data-secret-form={form.mode}
			aria-busy={busy}
			onSubmit={event => {
				event.preventDefault();
				onSubmit();
			}}
			onKeyDown={event => {
				if (event.key !== "Escape" || busy) return;
				event.preventDefault();
				event.stopPropagation();
				onCancel();
			}}
		>
			<div className="gui-secret-form-head">
				<span className="gui-secret-form-title">
					{form.mode === "add" ? t("settings.secretsAddTitle") : t("settings.secretsReplaceTitle")}
				</span>
				{form.mode === "replace" && <span className="gui-secret-name">{form.name}</span>}
			</div>
			{form.mode === "add" && (
				<label className="gui-settings-field">
					<span className="gui-settings-field-label">{t("settings.secretsName")}</span>
					<span className="gui-settings-field-hint">{t("settings.secretsNameHint")}</span>
					<span className="gui-settings-field-control">
						<input
							className="gui-secret-input gui-secret-input--mono"
							data-secret-field="name"
							value={form.name}
							placeholder={t("settings.secretsNamePlaceholder")}
							spellCheck={false}
							autoComplete="off"
							autoFocus
							disabled={busy}
							onChange={event => onChange({ name: event.target.value.toUpperCase() })}
						/>
					</span>
				</label>
			)}
			<label className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsValue")}</span>
				<span className="gui-settings-field-hint">{t("settings.secretsValueHint")}</span>
				<span className="gui-settings-field-control">
					<input
						// Masked control; no reveal affordance on this page.
						type="password"
						className="gui-secret-input gui-secret-input--mono"
						data-secret-field="value"
						value={form.value}
						placeholder={t("settings.secretsValuePlaceholder")}
						spellCheck={false}
						autoComplete="new-password"
						autoFocus={form.mode === "replace"}
						disabled={busy}
						onChange={event => onChange({ value: event.target.value })}
					/>
				</span>
			</label>
			{form.mode === "add" && (
				<label className="gui-settings-field">
					<span className="gui-settings-field-label">{t("settings.secretsPurpose")}</span>
					<span className="gui-settings-field-control">
						<input
							className="gui-secret-input"
							data-secret-field="purpose"
							value={form.purpose}
							placeholder={t("settings.secretsPurposePlaceholder")}
							disabled={busy}
							onChange={event => onChange({ purpose: event.target.value })}
						/>
					</span>
				</label>
			)}
			{/* Scope is fixed on this page: `secret.set` accepts "workspace" only from
			 *  a secret-request card, which is the surface that knows which session
			 *  asked. It is stated as one sentence rather than a dead control, so
			 *  the form does not offer a choice it cannot honour. */}
			<div className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsScope")}</span>
				<span className="gui-settings-field-hint">{t("settings.secretsScopeAllHint")}</span>
			</div>
			<div className="gui-settings-field gui-secret-field--segmented">
				<span className="gui-settings-field-label">{t("settings.secretsDelivery")}</span>
				<span className="gui-settings-field-hint">{deliveryHint(form.delivery)}</span>
				<span className="gui-settings-field-control">
					<Segmented
						className="gui-seg--wide"
						ariaLabel={t("settings.secretsDelivery")}
						value={form.delivery}
						options={deliveryOptions()}
						disabled={busy || locked}
						onChange={value => onChange({ delivery: value })}
					/>
				</span>
			</div>
			{form.delivery === "http" && (
				<>
					<div className="gui-settings-field gui-secret-field--segmented gui-secret-field--scheme">
						<span className="gui-settings-field-label">{t("settings.secretsHttpScheme")}</span>
						<span className="gui-settings-field-control">
							<Segmented
								className="gui-seg--wide"
								ariaLabel={t("settings.secretsHttpScheme")}
								value={form.httpScheme}
								options={httpSchemeOptions()}
								disabled={busy || locked}
								onChange={value => onChange({ httpScheme: value })}
							/>
						</span>
					</div>
					{form.httpScheme === "header" && (
						<label className="gui-settings-field">
							<span className="gui-settings-field-label">{t("settings.secretsHttpHeader")}</span>
							<span className="gui-settings-field-control">
								<input
									className="gui-secret-input gui-secret-input--mono"
									data-secret-field="http-header"
									value={form.httpHeader}
									placeholder={t("settings.secretsHttpHeaderPlaceholder")}
									spellCheck={false}
									autoComplete="off"
									disabled={busy || locked}
									onChange={event => onChange({ httpHeader: event.target.value })}
								/>
							</span>
						</label>
					)}
					{form.httpScheme === "basic" && (
						<label className="gui-settings-field">
							<span className="gui-settings-field-label">{t("settings.secretsHttpUsername")}</span>
							<span className="gui-settings-field-control">
								<input
									className="gui-secret-input"
									data-secret-field="http-username"
									value={form.httpUsername}
									spellCheck={false}
									autoComplete="off"
									disabled={busy || locked}
									onChange={event => onChange({ httpUsername: event.target.value })}
								/>
							</span>
						</label>
					)}
					<label className="gui-settings-field gui-secret-field--segmented">
						<span className="gui-settings-field-label">{t("settings.secretsHttpOrigins")}</span>
						<span className="gui-settings-field-hint">{t("settings.secretsHttpOriginsHint")}</span>
						<span className="gui-settings-field-control">
							<input
								className="gui-secret-input gui-secret-input--mono"
								data-secret-field="http-origins"
								value={form.httpOrigins}
								placeholder={t("settings.secretsHttpOriginsPlaceholder")}
								spellCheck={false}
								autoComplete="off"
								disabled={busy || locked}
								onChange={event => onChange({ httpOrigins: event.target.value })}
							/>
						</span>
					</label>
				</>
			)}
			{form.delivery === "proxy" && (
				<SecretProxyFields
					idPrefix={form.mode === "add" ? "add" : "replace"}
					draft={form.proxy}
					busy={busy || locked}
					showErrors={proxyShowErrors}
					onChange={proxy => onChange({ proxy })}
				/>
			)}
			<div className="gui-secret-form-foot">
				<div className="gui-secret-form-actions">
					<button type="button" className="gui-btn" onClick={onCancel} disabled={busy}>
						{t("settings.cancel")}
					</button>
					<button type="submit" className="gui-btn gui-btn-primary" disabled={busy || locked}>
						{busy ? t("settings.secretsSaving") : t("general.save")}
					</button>
				</div>
			</div>
			{error && (
				<div className="gui-secret-form-error" role="alert">
					{error}
				</div>
			)}
		</form>
	);
}

/** Extra login-form fields: label + value (masked unless unchecked) + hidden. */
function LoginExtrasEditor({
	idPrefix,
	rows,
	busy,
	onChange,
}: {
	/** `login` in the add form, `edit` in the edit panel: drives data attributes. */
	idPrefix: "login" | "edit";
	rows: LoginExtraRow[];
	busy: boolean;
	onChange(next: LoginExtraRow[]): void;
}): ReactNode {
	const update = (index: number, patch: Partial<LoginExtraRow>): void => {
		onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
	};
	return (
		<div className="gui-secret-extra-block" data-secret-extra-block={idPrefix}>
			<div className="gui-secret-extra-head">
				<span className="gui-settings-field-label">{t("settings.secretsLoginExtraFields")}</span>
				<span className="gui-settings-field-hint">{t("settings.secretsLoginExtraFieldsHint")}</span>
			</div>
			{rows.map((row, index) => (
				<div className="gui-secret-extra-row" key={index} data-secret-extra-row={`${idPrefix}:${index}`}>
					<input
						className="gui-secret-input"
						data-secret-field={`${idPrefix}-extra-label`}
						aria-label={t("settings.secretsLoginExtraLabel")}
						placeholder={t("settings.secretsLoginExtraLabelPlaceholder")}
						value={row.label}
						spellCheck={false}
						autoComplete="off"
						disabled={busy}
						onChange={event => update(index, { label: event.target.value })}
					/>
					<input
						className="gui-secret-input gui-secret-input--mono"
						type={row.hidden ? "password" : "text"}
						data-secret-field={`${idPrefix}-extra-value`}
						aria-label={t("settings.secretsLoginExtraValue")}
						placeholder={
							idPrefix === "edit" && row.originalLabel !== undefined
								? t("settings.secretsLoginExtraKeepPlaceholder")
								: t("settings.secretsLoginExtraValuePlaceholder")
						}
						value={row.value}
						spellCheck={false}
						autoComplete={row.hidden ? "new-password" : "off"}
						disabled={busy}
						onChange={event => update(index, { value: event.target.value })}
					/>
					<Checkbox
						checked={row.hidden}
						onChange={next => update(index, { hidden: next })}
						disabled={busy}
						label={t("settings.secretsLoginExtraHidden")}
						dataAttrs={{ "data-secret-field": `${idPrefix}-extra-hidden` }}
					/>
					<button
						type="button"
						className="gui-btn gui-btn-ghost gui-btn-icon"
						data-secret-action={`${idPrefix}-extra-remove`}
						aria-label={`${t("settings.secretsLoginExtraRemove")} ${row.label || index + 1}`}
						disabled={busy}
						onClick={() => onChange(rows.filter((_, i) => i !== index))}
					>
						<X size={13} aria-hidden="true" />
					</button>
				</div>
			))}
			<div className="gui-secret-extra-add">
				<button
					type="button"
					className="gui-btn"
					data-secret-action={`${idPrefix}-extra-add`}
					disabled={busy || rows.length >= MAX_LOGIN_EXTRA_FIELDS}
					onClick={() => onChange([...rows, { label: "", value: "", hidden: true }])}
				>
					<Plus size={13} aria-hidden="true" /> {t("settings.secretsLoginExtraAdd")}
				</button>
			</div>
		</div>
	);
}

/** Extra exact origins a login also fills on (never subdomains). */
function AlsoOnEditor({
	idPrefix,
	origins,
	busy,
	onChange,
}: {
	idPrefix: "login" | "edit";
	origins: string[];
	busy: boolean;
	onChange(next: string[]): void;
}): ReactNode {
	return (
		<div className="gui-secret-extra-block" data-secret-also-on-block={idPrefix}>
			<div className="gui-secret-extra-head">
				<span className="gui-settings-field-label">{t("settings.secretsLoginAlsoOn")}</span>
				<span className="gui-settings-field-hint">{t("settings.secretsLoginAlsoOnHint")}</span>
			</div>
			{origins.map((origin, index) => (
				<div className="gui-secret-also-row" key={index} data-secret-also-row={`${idPrefix}:${index}`}>
					<input
						className="gui-secret-input gui-secret-input--mono"
						data-secret-field={`${idPrefix}-also-on`}
						aria-label={t("settings.secretsLoginAlsoOn")}
						placeholder={t("settings.secretsLoginAlsoOnPlaceholder")}
						value={origin}
						spellCheck={false}
						autoComplete="off"
						disabled={busy}
						onChange={event => onChange(origins.map((item, i) => (i === index ? event.target.value : item)))}
					/>
					<button
						type="button"
						className="gui-btn gui-btn-ghost gui-btn-icon"
						data-secret-action={`${idPrefix}-also-on-remove`}
						aria-label={`${t("settings.secretsLoginAlsoOnRemove")} ${index + 1}`}
						disabled={busy}
						onClick={() => onChange(origins.filter((_, i) => i !== index))}
					>
						<X size={13} aria-hidden="true" />
					</button>
				</div>
			))}
			<div className="gui-secret-extra-add">
				<button
					type="button"
					className="gui-btn"
					data-secret-action={`${idPrefix}-also-on-add`}
					disabled={busy || origins.length >= MAX_LOGIN_ALSO_ON}
					onClick={() => onChange([...origins, ""])}
				>
					<Plus size={13} aria-hidden="true" /> {t("settings.secretsLoginAlsoOnAdd")}
				</button>
			</div>
		</div>
	);
}

/** Add a login directly from Settings → Vault. Mirrors the request card's
 *  login fields (site, username, password, optional TOTP key, exact-host) and
 *  the add-secret form's row syntax; the password and TOTP key are masked and
 *  never rendered as text. */
function SecretLoginForm({
	form,
	busy,
	locked,
	error,
	onChange,
	onCancel,
	onSubmit,
}: {
	form: LoginFormState;
	busy: boolean;
	locked: boolean;
	error: string | null;
	onChange(patch: Partial<LoginFormState>): void;
	onCancel(): void;
	onSubmit(): void;
}): ReactNode {
	return (
		<form
			className="gui-agent-card gui-secret-form"
			data-secret-form="login"
			aria-busy={busy}
			onSubmit={event => {
				event.preventDefault();
				onSubmit();
			}}
			onKeyDown={event => {
				if (event.key !== "Escape" || busy) return;
				event.preventDefault();
				event.stopPropagation();
				onCancel();
			}}
		>
			<div className="gui-secret-form-head">
				<span className="gui-secret-form-title">{t("settings.secretsAddLogin")}</span>
			</div>
			<label className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsName")}</span>
				<span className="gui-settings-field-hint">{t("settings.secretsLoginNameHint")}</span>
				<span className="gui-settings-field-control">
					<input
						className="gui-secret-input gui-secret-input--mono"
						data-secret-field="login-name"
						value={form.name}
						placeholder={t("settings.secretsNamePlaceholder")}
						spellCheck={false}
						autoComplete="off"
						autoFocus
						disabled={busy}
						onChange={event => onChange({ name: event.target.value.toUpperCase() })}
					/>
				</span>
			</label>
			<label className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsLoginSite")}</span>
				<span className="gui-settings-field-hint">{t("settings.secretsLoginSiteHint")}</span>
				<span className="gui-settings-field-control">
					<input
						className="gui-secret-input"
						data-secret-field="login-site"
						value={form.site}
						placeholder={t("settings.secretsLoginSitePlaceholder")}
						spellCheck={false}
						autoComplete="off"
						disabled={busy}
						onChange={event => onChange({ site: event.target.value })}
					/>
				</span>
			</label>
			<label className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsLoginUsername")}</span>
				<span className="gui-settings-field-control">
					<input
						className="gui-secret-input"
						data-secret-field="login-username"
						value={form.username}
						placeholder={t("settings.secretsLoginUsernamePlaceholder")}
						spellCheck={false}
						autoComplete="off"
						disabled={busy}
						onChange={event => onChange({ username: event.target.value })}
					/>
				</span>
			</label>
			<label className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsLoginPassword")}</span>
				<span className="gui-settings-field-hint">{t("settings.secretsValueHint")}</span>
				<span className="gui-settings-field-control">
					<input
						// Masked control; no reveal affordance on this page.
						type="password"
						className="gui-secret-input gui-secret-input--mono"
						data-secret-field="login-password"
						value={form.password}
						placeholder={t("settings.secretsLoginPasswordPlaceholder")}
						spellCheck={false}
						autoComplete="new-password"
						disabled={busy}
						onChange={event => onChange({ password: event.target.value })}
					/>
				</span>
			</label>
			<label className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsLoginTotp")}</span>
				<span className="gui-settings-field-hint">{t("settings.secretsLoginTotpHint")}</span>
				<span className="gui-settings-field-control">
					<input
						type="password"
						className="gui-secret-input gui-secret-input--mono"
						data-secret-field="login-totp"
						value={form.totp}
						placeholder={t("settings.secretsLoginTotpPlaceholder")}
						spellCheck={false}
						autoComplete="off"
						disabled={busy}
						onChange={event => onChange({ totp: event.target.value })}
					/>
				</span>
			</label>
			<label className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsPurpose")}</span>
				<span className="gui-settings-field-control">
					<input
						className="gui-secret-input"
						data-secret-field="login-purpose"
						value={form.purpose}
						placeholder={t("settings.secretsPurposePlaceholder")}
						disabled={busy}
						onChange={event => onChange({ purpose: event.target.value })}
					/>
				</span>
			</label>
			{/* Settings page has no asking-session workspace, so every entry it
			 *  saves is usable by all sessions (same fact as the add-secret form). */}
			<div className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsScope")}</span>
				<span className="gui-settings-field-hint">{t("settings.secretsScopeAllHint")}</span>
			</div>
			<div className="gui-secret-login-exact">
				<Checkbox
					checked={form.exactHost}
					onChange={next => onChange({ exactHost: next })}
					disabled={busy}
					label={t("settings.secretsLoginExactHost")}
					dataAttrs={{ "data-secret-field": "exact-host" }}
				/>
				<span className="gui-settings-field-hint">{t("settings.secretsLoginExactHostHint")}</span>
			</div>
			<LoginExtrasEditor
				idPrefix="login"
				rows={form.extraFields}
				busy={busy}
				onChange={extraFields => onChange({ extraFields })}
			/>
			<AlsoOnEditor idPrefix="login" origins={form.alsoOn} busy={busy} onChange={alsoOn => onChange({ alsoOn })} />
			<div className="gui-secret-form-foot">
				<div className="gui-secret-form-actions">
					<button type="button" className="gui-btn" onClick={onCancel} disabled={busy}>
						{t("settings.cancel")}
					</button>
					<button type="submit" className="gui-btn gui-btn-primary" disabled={busy || locked}>
						{busy ? t("settings.secretsSaving") : t("general.save")}
					</button>
				</div>
			</div>
			{error && (
				<div className="gui-secret-form-error" role="alert">
					{error}
				</div>
			)}
		</form>
	);
}

/** Add or replace a payment card from Settings → Vault. The number and CVC are
 *  masked inputs owned by the form state and cleared after a successful save. */
function SecretCardForm({
	form,
	contacts,
	busy,
	locked,
	error,
	onChange,
	onCancel,
	onSubmit,
}: {
	form: CardFormState;
	contacts: string[];
	busy: boolean;
	locked: boolean;
	error: string | null;
	onChange(patch: Partial<CardFormState>): void;
	onCancel(): void;
	onSubmit(): void;
}): ReactNode {
	const brand = cardBrandPreview(form.number);
	const billingOptions = [
		{ value: "", label: t("settings.secretsCardBillingNone") },
		...[...new Set([...contacts, ...(form.billing ? [form.billing] : [])])].map(name => ({
			value: name,
			label: name,
		})),
	];
	return (
		<form
			className="gui-agent-card gui-secret-form"
			data-secret-form="card"
			aria-busy={busy}
			onSubmit={event => {
				event.preventDefault();
				onSubmit();
			}}
			onKeyDown={event => {
				if (event.key !== "Escape" || busy) return;
				event.preventDefault();
				event.stopPropagation();
				onCancel();
			}}
		>
			<div className="gui-secret-form-head">
				<span className="gui-secret-form-title">
					{form.mode === "add"
						? t("settings.secretsAddCard")
						: t("settings.secretsReplaceCardTitle", { name: form.name })}
				</span>
				{form.mode === "replace" && <span className="gui-secret-name">{form.name}</span>}
			</div>
			{form.mode === "add" && (
				<label className="gui-settings-field">
					<span className="gui-settings-field-label">{t("settings.secretsName")}</span>
					<span className="gui-settings-field-hint">{t("settings.secretsCardNameHint")}</span>
					<span className="gui-settings-field-control">
						<input
							className="gui-secret-input gui-secret-input--mono"
							data-secret-field="card-name"
							value={form.name}
							placeholder={t("settings.secretsCardNamePlaceholder")}
							spellCheck={false}
							autoComplete="off"
							autoFocus
							disabled={busy}
							onChange={event => onChange({ name: event.target.value.toUpperCase() })}
						/>
					</span>
				</label>
			)}
			<label className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsCardNumber")}</span>
				<span className="gui-settings-field-hint">
					{brand
						? t("settings.secretsCardBrandDetected", { brand: cardBrandLabel(brand) })
						: t("settings.secretsCardNumberHint")}
				</span>
				<span className="gui-settings-field-control">
					<input
						type="password"
						className="gui-secret-input gui-secret-input--mono"
						data-secret-field="card-number"
						inputMode="numeric"
						value={form.number}
						placeholder={t("settings.secretsCardNumberPlaceholder")}
						spellCheck={false}
						autoComplete="new-password"
						autoFocus={form.mode === "replace"}
						disabled={busy}
						onChange={event => onChange({ number: event.target.value })}
					/>
				</span>
			</label>
			<div className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsCardExpiry")}</span>
				<span className="gui-settings-field-control gui-secret-card-expiry">
					<input
						type="text"
						className="gui-secret-input"
						data-secret-field="card-exp-month"
						inputMode="numeric"
						maxLength={2}
						value={form.expMonth}
						placeholder={t("settings.secretsCardExpMonthPlaceholder")}
						spellCheck={false}
						autoComplete="off"
						disabled={busy}
						onChange={event => onChange({ expMonth: event.target.value })}
					/>
					<input
						type="text"
						className="gui-secret-input"
						data-secret-field="card-exp-year"
						inputMode="numeric"
						maxLength={4}
						value={form.expYear}
						placeholder={t("settings.secretsCardExpYearPlaceholder")}
						spellCheck={false}
						autoComplete="off"
						disabled={busy}
						onChange={event => onChange({ expYear: event.target.value })}
					/>
				</span>
			</div>
			<label className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsCardCvc")}</span>
				<span className="gui-settings-field-hint">{t("settings.secretsCardCvcHint")}</span>
				<span className="gui-settings-field-control">
					<input
						type="password"
						className="gui-secret-input gui-secret-input--mono"
						data-secret-field="card-cvc"
						inputMode="numeric"
						maxLength={4}
						value={form.cvc}
						placeholder={t("settings.secretsCardCvcPlaceholder")}
						spellCheck={false}
						autoComplete="new-password"
						disabled={busy}
						onChange={event => onChange({ cvc: event.target.value })}
					/>
				</span>
			</label>
			<label className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsCardHolder")}</span>
				<span className="gui-settings-field-control">
					<input
						className="gui-secret-input"
						data-secret-field="card-holder"
						value={form.holder}
						placeholder={t("settings.secretsCardHolderPlaceholder")}
						disabled={busy}
						onChange={event => onChange({ holder: event.target.value })}
					/>
				</span>
			</label>
			<label className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsPurpose")}</span>
				<span className="gui-settings-field-control">
					<input
						className="gui-secret-input"
						data-secret-field="card-purpose"
						value={form.purpose}
						placeholder={t("settings.secretsPurposePlaceholder")}
						disabled={busy}
						onChange={event => onChange({ purpose: event.target.value })}
					/>
				</span>
			</label>
			<div className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsCardBilling")}</span>
				<span className="gui-settings-field-hint">{t("settings.secretsCardBillingHint")}</span>
				<span className="gui-settings-field-control">
					<GuiSelect
						value={form.billing}
						onChange={next => onChange({ billing: next })}
						ariaLabel={t("settings.secretsCardBilling")}
						disabled={busy}
						options={billingOptions}
					/>
				</span>
			</div>
			<div className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsScope")}</span>
				<span className="gui-settings-field-hint">
					{form.mode === "replace" ? t("settings.secretsCardReplaceHint") : t("settings.secretsScopeAllHint")}
				</span>
			</div>
			<div className="gui-secret-form-foot">
				<div className="gui-secret-form-actions">
					<button type="button" className="gui-btn" onClick={onCancel} disabled={busy}>
						{t("settings.cancel")}
					</button>
					<button type="submit" className="gui-btn gui-btn-primary" disabled={busy || locked}>
						{busy ? t("settings.secretsSaving") : t("general.save")}
					</button>
				</div>
			</div>
			{error && (
				<div className="gui-secret-form-error" role="alert">
					{error}
				</div>
			)}
		</form>
	);
}

const CONTACT_FIELD_UI: ReadonlyArray<{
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

/** Add or replace a contact from Settings → Vault. Field values are masked by
 *  the page's write-only contract: they are typed in, never read back. */
function SecretContactForm({
	form,
	busy,
	locked,
	error,
	onChange,
	onCancel,
	onSubmit,
}: {
	form: ContactFormState;
	busy: boolean;
	locked: boolean;
	error: string | null;
	onChange(patch: Partial<ContactFormState>): void;
	onCancel(): void;
	onSubmit(): void;
}): ReactNode {
	return (
		<form
			className="gui-agent-card gui-secret-form"
			data-secret-form="contact"
			aria-busy={busy}
			onSubmit={event => {
				event.preventDefault();
				onSubmit();
			}}
			onKeyDown={event => {
				if (event.key !== "Escape" || busy) return;
				event.preventDefault();
				event.stopPropagation();
				onCancel();
			}}
		>
			<div className="gui-secret-form-head">
				<span className="gui-secret-form-title">
					{form.mode === "add"
						? t("settings.secretsAddContact")
						: t("settings.secretsReplaceContactTitle", { name: form.name })}
				</span>
				{form.mode === "replace" && <span className="gui-secret-name">{form.name}</span>}
			</div>
			{form.mode === "add" && (
				<label className="gui-settings-field">
					<span className="gui-settings-field-label">{t("settings.secretsName")}</span>
					<span className="gui-settings-field-hint">{t("settings.secretsContactNameHint")}</span>
					<span className="gui-settings-field-control">
						<input
							className="gui-secret-input gui-secret-input--mono"
							data-secret-field="contact-entry-name"
							value={form.name}
							placeholder={t("settings.secretsContactNamePlaceholder")}
							spellCheck={false}
							autoComplete="off"
							autoFocus
							disabled={busy}
							onChange={event => onChange({ name: event.target.value.toUpperCase() })}
						/>
					</span>
				</label>
			)}
			{CONTACT_FIELD_UI.map(field => (
				<label className="gui-settings-field" key={field.key}>
					<span className="gui-settings-field-label">{t(field.labelKey)}</span>
					<span className="gui-settings-field-control">
						<input
							className="gui-secret-input"
							type={field.type ?? "text"}
							data-secret-field={`contact-${field.key}`}
							value={form.fields[field.key]}
							placeholder={t(field.placeholderKey)}
							autoComplete={field.autoComplete ?? "off"}
							disabled={busy}
							onChange={event => onChange({ fields: { ...form.fields, [field.key]: event.target.value } })}
						/>
					</span>
				</label>
			))}
			<label className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsPurpose")}</span>
				<span className="gui-settings-field-control">
					<input
						className="gui-secret-input"
						data-secret-field="contact-purpose"
						value={form.purpose}
						placeholder={t("settings.secretsPurposePlaceholder")}
						disabled={busy}
						onChange={event => onChange({ purpose: event.target.value })}
					/>
				</span>
			</label>
			<div className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsScope")}</span>
				<span className="gui-settings-field-hint">
					{form.mode === "replace" ? t("settings.secretsContactReplaceHint") : t("settings.secretsScopeAllHint")}
				</span>
			</div>
			<div className="gui-secret-form-foot">
				<div className="gui-secret-form-actions">
					<button type="button" className="gui-btn" onClick={onCancel} disabled={busy}>
						{t("settings.cancel")}
					</button>
					<button type="submit" className="gui-btn gui-btn-primary" disabled={busy || locked}>
						{busy ? t("settings.secretsSaving") : t("general.save")}
					</button>
				</div>
			</div>
			{error && (
				<div className="gui-secret-form-error" role="alert">
					{error}
				</div>
			)}
		</form>
	);
}

function botsModeOptions(): readonly SegmentedOption<"all" | "some">[] {
	return [
		{ value: "all", label: t("settings.secretsBotsAll") },
		{ value: "some", label: t("settings.secretsBotsSome") },
	];
}

/** Edit/authorize panel: which bots may use the entry, plus (for a login) its
 *  non-secret metadata and extra-field list. The password is never here. */
function SecretEditPanel({
	form,
	botOptions,
	contactOptions,
	busy,
	error,
	proxyShowErrors,
	onChange,
	onCancel,
	onSubmit,
}: {
	form: EditFormState;
	botOptions: BotOption[];
	/** Saved contact names the card's billing contact picker offers. */
	contactOptions: string[];
	busy: boolean;
	error: string | null;
	proxyShowErrors: boolean;
	onChange(patch: Partial<EditFormState>): void;
	onCancel(): void;
	onSubmit(): void;
}): ReactNode {
	const isProvider = form.entry.readOnly === true && form.entry.source !== undefined;
	const kind = entryKind(form.entry);
	const isLogin = !isProvider && kind === "login";
	const isCard = !isProvider && kind === "card";
	const isContact = !isProvider && kind === "contact";
	const isProxyEntry =
		!isProvider && kind === "secret" && (form.entry.delivery === "proxy" || form.entry.proxy !== undefined);
	const cardBillingOptions = [
		{ value: "", label: t("settings.secretsCardBillingNone") },
		...[...new Set([...contactOptions, ...(form.cardBilling ? [form.cardBilling] : [])])].map(name => ({
			value: name,
			label: name,
		})),
	];
	// Known bots plus any stored id the roster no longer has (a deleted bot), so
	// an existing grant stays visible and can be removed.
	const choices: BotOption[] = [...botOptions];
	for (const id of form.botIds) {
		if (!choices.some(bot => bot.id === id)) choices.push({ id, name: id });
	}
	const toggleBot = (id: string, allowed: boolean): void => {
		onChange({
			botIds: allowed ? [...form.botIds.filter(item => item !== id), id] : form.botIds.filter(item => item !== id),
		});
	};
	return (
		<form
			className="gui-agent-card gui-secret-form"
			data-secret-edit-form={form.entry.name}
			data-secret-edit-provider={isProvider ? "true" : undefined}
			aria-busy={busy}
			onSubmit={event => {
				event.preventDefault();
				onSubmit();
			}}
			onKeyDown={event => {
				if (event.key !== "Escape" || busy) return;
				event.preventDefault();
				event.stopPropagation();
				onCancel();
			}}
		>
			<div className="gui-secret-form-head">
				<span className="gui-secret-form-title">{t("settings.secretsEditTitle", { name: form.entry.name })}</span>
			</div>
			<div className="gui-secret-extra-block" data-secret-bots-block>
				<div className="gui-secret-extra-head">
					<span className="gui-settings-field-label">{t("settings.secretsBotsLabel")}</span>
					<span className="gui-settings-field-hint">{t("settings.secretsBotsHint")}</span>
				</div>
				<Segmented<"all" | "some">
					className="gui-seg--compact"
					ariaLabel={t("settings.secretsBotsLabel")}
					value={form.botsMode}
					options={botsModeOptions()}
					disabled={busy}
					onChange={next => onChange({ botsMode: next })}
				/>
				{form.botsMode === "some" &&
					(choices.length === 0 ? (
						<p className="gui-note">{t("settings.secretsBotsEmpty")}</p>
					) : (
						<div className="gui-secret-bot-list">
							{choices.map(bot => (
								<Checkbox
									key={bot.id}
									checked={form.botIds.includes(bot.id)}
									onChange={next => toggleBot(bot.id, next)}
									disabled={busy}
									label={
										<span className="gui-secret-bot-label">
											<span className="gui-secret-bot-name">{bot.name}</span>
											<span className="gui-secret-bot-id">{bot.id}</span>
										</span>
									}
									dataAttrs={{ "data-secret-bot": bot.id }}
								/>
							))}
						</div>
					))}
			</div>
			{isProxyEntry && (
				<div className="gui-secret-proxy-block" data-secret-edit-proxy={form.entry.name}>
					<div className="gui-secret-extra-head">
						<span className="gui-settings-field-label">{t("settings.secretsProxyEditTitle")}</span>
						<span className="gui-settings-field-hint">{t("settings.secretsProxyEditHint")}</span>
					</div>
					<SecretProxyFields
						idPrefix="edit"
						draft={form.proxy}
						busy={busy}
						showErrors={proxyShowErrors}
						onChange={proxy => onChange({ proxy })}
					/>
				</div>
			)}
			{isCard && (
				<>
					<div className="gui-settings-field">
						<span className="gui-settings-field-label">{t("settings.secretsCardExpiry")}</span>
						<span className="gui-settings-field-control gui-secret-card-expiry">
							<input
								type="text"
								className="gui-secret-input"
								data-secret-field="edit-card-exp-month"
								inputMode="numeric"
								maxLength={2}
								value={form.cardExpMonth}
								placeholder={t("settings.secretsCardExpMonthPlaceholder")}
								spellCheck={false}
								autoComplete="off"
								disabled={busy}
								onChange={event => onChange({ cardExpMonth: event.target.value })}
							/>
							<input
								type="text"
								className="gui-secret-input"
								data-secret-field="edit-card-exp-year"
								inputMode="numeric"
								maxLength={4}
								value={form.cardExpYear}
								placeholder={t("settings.secretsCardExpYearPlaceholder")}
								spellCheck={false}
								autoComplete="off"
								disabled={busy}
								onChange={event => onChange({ cardExpYear: event.target.value })}
							/>
						</span>
					</div>
					<label className="gui-settings-field">
						<span className="gui-settings-field-label">{t("settings.secretsCardHolder")}</span>
						<span className="gui-settings-field-control">
							<input
								className="gui-secret-input"
								data-secret-field="edit-card-holder"
								value={form.cardHolder}
								placeholder={t("settings.secretsCardHolderPlaceholder")}
								autoComplete="off"
								disabled={busy}
								onChange={event => onChange({ cardHolder: event.target.value })}
							/>
						</span>
					</label>
					<div className="gui-settings-field">
						<span className="gui-settings-field-label">{t("settings.secretsCardBilling")}</span>
						<span className="gui-settings-field-hint">{t("settings.secretsCardBillingHint")}</span>
						<span className="gui-settings-field-control">
							<GuiSelect
								value={form.cardBilling}
								onChange={next => onChange({ cardBilling: next })}
								ariaLabel={t("settings.secretsCardBilling")}
								disabled={busy}
								options={cardBillingOptions}
							/>
						</span>
					</div>
					<p className="gui-note">{t("settings.secretsEditCardNote")}</p>
				</>
			)}
			{isContact && (
				<>
					{CONTACT_FIELD_UI.map(field => {
						const clear = form.contactClears[field.key];
						return (
							<div className="gui-settings-field" key={field.key} data-secret-contact-row={field.key}>
								<span className="gui-settings-field-label">{t(field.labelKey)}</span>
								<span className="gui-settings-field-control">
									<input
										className="gui-secret-input"
										type={field.type ?? "text"}
										data-secret-field={`edit-contact-${field.key}`}
										value={form.contactValues[field.key]}
										placeholder={t("settings.secretsContactKeepPlaceholder")}
										autoComplete="off"
										disabled={busy || clear}
										onChange={event =>
											onChange({
												contactValues: { ...form.contactValues, [field.key]: event.target.value },
											})
										}
									/>
									<Checkbox
										checked={clear}
										onChange={next =>
											onChange({
												contactClears: { ...form.contactClears, [field.key]: next },
												...(next
													? {
															contactValues: { ...form.contactValues, [field.key]: "" },
														}
													: {}),
											})
										}
										disabled={busy}
										label={t("settings.secretsContactClearField")}
										dataAttrs={{ "data-secret-field": `edit-contact-clear-${field.key}` }}
									/>
								</span>
							</div>
						);
					})}
					<p className="gui-note">{t("settings.secretsEditContactNote")}</p>
				</>
			)}
			{isLogin && (
				<>
					<label className="gui-settings-field">
						<span className="gui-settings-field-label">{t("settings.secretsLoginSite")}</span>
						<span className="gui-settings-field-control">
							<input
								className="gui-secret-input"
								data-secret-field="edit-site"
								value={form.site}
								placeholder={t("settings.secretsLoginSitePlaceholder")}
								spellCheck={false}
								autoComplete="off"
								disabled={busy}
								onChange={event => onChange({ site: event.target.value })}
							/>
						</span>
					</label>
					<label className="gui-settings-field">
						<span className="gui-settings-field-label">{t("settings.secretsLoginUsername")}</span>
						<span className="gui-settings-field-control">
							<input
								className="gui-secret-input"
								data-secret-field="edit-username"
								value={form.username}
								placeholder={t("settings.secretsLoginUsernamePlaceholder")}
								spellCheck={false}
								autoComplete="off"
								disabled={busy}
								onChange={event => onChange({ username: event.target.value })}
							/>
						</span>
					</label>
					<div className="gui-secret-login-exact">
						<Checkbox
							checked={form.exactHost}
							onChange={next => onChange({ exactHost: next })}
							disabled={busy}
							label={t("settings.secretsLoginExactHost")}
							dataAttrs={{ "data-secret-field": "edit-exact-host" }}
						/>
						<span className="gui-settings-field-hint">{t("settings.secretsLoginExactHostHint")}</span>
					</div>
					<LoginExtrasEditor
						idPrefix="edit"
						rows={form.extraFields}
						busy={busy}
						onChange={extraFields => onChange({ extraFields })}
					/>
					<AlsoOnEditor
						idPrefix="edit"
						origins={form.alsoOn}
						busy={busy}
						onChange={alsoOn => onChange({ alsoOn })}
					/>
					{form.entry.login?.hasTotp === true && (
						<Checkbox
							checked={form.clearTotp}
							onChange={next => onChange({ clearTotp: next })}
							disabled={busy}
							label={t("settings.secretsLoginClearTotp")}
							dataAttrs={{ "data-secret-field": "edit-clear-totp" }}
						/>
					)}
					<p className="gui-note">{t("settings.secretsEditPasswordNote")}</p>
				</>
			)}
			<div className="gui-secret-form-foot">
				<div className="gui-secret-form-actions">
					<button type="button" className="gui-btn" onClick={onCancel} disabled={busy}>
						{t("settings.cancel")}
					</button>
					<button type="submit" className="gui-btn gui-btn-primary" disabled={busy}>
						{busy ? t("settings.secretsSaving") : t("general.save")}
					</button>
				</div>
			</div>
			{error && (
				<div className="gui-secret-form-error" role="alert">
					{error}
				</div>
			)}
		</form>
	);
}

export default function SecretsSettingsPage({ rpc }: SlotProps): ReactNode {
	const { confirm } = useConfirm();
	const [entries, setEntries] = useState<SecretEntryView[]>([]);
	const [status, setStatus] = useState<SecretStatusResult | null>(null);
	const [loading, setLoading] = useState(false);
	const [statusError, setStatusError] = useState<string | null>(null);
	const [listError, setListError] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [protection, setProtection] = useState<ProtectionState | null>(null);
	const [protectionBusy, setProtectionBusy] = useState(false);
	const [protectionError, setProtectionError] = useState<string | null>(null);
	const [form, setForm] = useState<SecretFormState | null>(null);
	const [formError, setFormError] = useState<string | null>(null);
	const [loginForm, setLoginForm] = useState<LoginFormState | null>(null);
	const [loginFormError, setLoginFormError] = useState<string | null>(null);
	const [cardForm, setCardForm] = useState<CardFormState | null>(null);
	const [cardFormError, setCardFormError] = useState<string | null>(null);
	const [contactForm, setContactForm] = useState<ContactFormState | null>(null);
	const [contactFormError, setContactFormError] = useState<string | null>(null);
	const [kindFilter, setKindFilter] = useState<KindFilter>("all");
	const [busy, setBusy] = useState(false);
	const [deleting, setDeleting] = useState<string | null>(null);
	const [widening, setWidening] = useState<string | null>(null);
	const [query, setQuery] = useState("");
	const [importing, setImporting] = useState(false);
	const [grantForm, setGrantForm] = useState<GrantFormState | null>(null);
	const [grantBusy, setGrantBusy] = useState(false);
	const [grantError, setGrantError] = useState<string | null>(null);
	const [editForm, setEditForm] = useState<EditFormState | null>(null);
	const [editBusy, setEditBusy] = useState(false);
	const [editError, setEditError] = useState<string | null>(null);
	/** Reveal proxy validation errors after a submit attempt (draft errors stay live). */
	const [proxyShowErrors, setProxyShowErrors] = useState(false);
	/** Read-only proxy usage rows; null when the daemon has no proxyUses surface. */
	const [proxyUses, setProxyUses] = useState<SecretProxyUse[] | null>(null);
	/** Known bots for the authorize panel; empty when the daemon has none or the read failed. */
	const [bots, setBots] = useState<BotOption[]>([]);
	/** Recorded grants, so a row can say which servers may read its key. The
	 *  grant form reloads this too; the list read alone could not answer it. */
	const [grants, setGrants] = useState<McpGrant[]>([]);
	const [providers, setProviders] = useState<SecretProviderStatusView[]>([]);
	const [providersLoadError, setProvidersLoadError] = useState<string | null>(null);
	const [providerForm, setProviderForm] = useState<ProviderFormState | null>(null);
	const [providerBusy, setProviderBusy] = useState<{
		kind: SecretProviderKind;
		action: "connect" | "refresh" | "disconnect";
	} | null>(null);
	const [providerError, setProviderError] = useState<{ kind: SecretProviderKind; message: string } | null>(null);
	const [envText, setEnvText] = useState("");
	const [envError, setEnvError] = useState<string | null>(null);
	const [envDone, setEnvDone] = useState<number | null>(null);
	const [reloadToken, setReloadToken] = useState(0);

	const reload = useCallback((): void => {
		setReloadToken(token => token + 1);
	}, []);

	useEffect(() => {
		if (!rpc) {
			setEntries([]);
			setStatus(null);
			setGrants([]);
			setBots([]);
			setProviders([]);
			setProvidersLoadError(null);
			setProxyUses(null);
			setProviderForm(null);
			setProviderBusy(null);
			setProviderError(null);
			setLoading(false);
			setStatusError(null);
			setListError(null);
			return;
		}
		let alive = true;
		setLoading(true);
		setStatusError(null);
		setListError(null);
		setProvidersLoadError(null);
		void Promise.allSettled([
			rpc.request<SecretStatusResult>("secret.status", {}),
			rpc.request<SecretListResult>("secret.list", {}),
			// A row says which MCP servers may read its key, so the grants are part
			// of the page's own read rather than something only the grant form loads.
			rpc.request<{ servers?: McpGrant[] }>("secret.mcpGrants", {}),
			// Bot names for the authorize panel; a failed read only loses the names
			// (ids still show), never the list itself.
			rpc.request<unknown[]>("bot.list", {}),
			rpc.request<{ providers?: SecretProviderStatusView[] }>("secret.providers", {}),
			requestProxyUses(rpc),
		]).then(([statusResult, listResult, grantResult, botResult, providerResult, proxyUsesResult]) => {
			if (!alive) return;
			if (statusResult.status === "fulfilled") {
				setStatus(statusResult.value ?? null);
			} else {
				// Without a readable status the protection row would guess wrong.
				setStatus(null);
				setStatusError(errorText(statusResult.reason));
			}
			if (listResult.status === "fulfilled") {
				setEntries(Array.isArray(listResult.value?.entries) ? listResult.value.entries : []);
			} else {
				setListError(errorText(listResult.reason));
			}
			// A failed grant read removes the extra line instead of claiming "no
			// server may read this", which would be a different, wrong fact.
			setGrants(
				grantResult.status === "fulfilled" && Array.isArray(grantResult.value?.servers)
					? grantResult.value.servers
					: [],
			);
			const rawBots = botResult.status === "fulfilled" && Array.isArray(botResult.value) ? botResult.value : [];
			setBots(
				rawBots.flatMap(item => {
					const row = item as { id?: unknown; name?: unknown };
					return typeof row?.id === "string" && row.id !== ""
						? [{ id: row.id, name: typeof row.name === "string" && row.name !== "" ? row.name : row.id }]
						: [];
				}),
			);
			if (providerResult.status === "fulfilled") {
				const rawProviders = providerResult.value?.providers;
				setProviders(Array.isArray(rawProviders) ? rawProviders : []);
				setProvidersLoadError(null);
			} else {
				setProviders([]);
				setProvidersLoadError(errorText(providerResult.reason));
			}
			// Older daemons / the pre-backend build have no secret.proxyUses yet:
			// quietly omit the usage view instead of showing a load warning for a
			// surface that is not available.
			if (proxyUsesResult.status === "fulfilled") {
				setProxyUses(proxyUsesFromPayload(proxyUsesResult.value));
			} else {
				setProxyUses(null);
			}
			setLoading(false);
		});
		return () => {
			alive = false;
		};
	}, [rpc, reloadToken]);

	const openProtection = (mode: ProtectionMode): void => {
		tapFeedback();
		setProtectionError(null);
		setProtection({ mode, passphrase: "", next: "", confirm: "" });
	};

	const closeProtection = (): void => {
		setProtection(null);
		setProtectionError(null);
	};

	/**
	 * Read both halves the form needs: the servers this machine has, and the
	 * grants already recorded. A box is checked only when the stored grant
	 * names the same endpoint, so a moved server shows unchecked.
	 */
	const openGrant = async (entry: SecretEntryView): Promise<void> => {
		if (!rpc || grantBusy) return;
		tapFeedback();
		setActionError(null);
		setGrantError(null);
		setEditForm(null);
		setEditError(null);
		setGrantBusy(true);
		try {
			const [configured, recorded] = await Promise.all([
				rpc.request<{ servers?: McpServerOption[] }>("mcp.servers.list", {}),
				rpc.request<{ servers?: McpGrant[] }>("secret.mcpGrants", {}),
			]);
			const servers = (Array.isArray(configured?.servers) ? configured.servers : []).filter(
				(server): server is McpServerOption =>
					typeof server?.name === "string" && typeof server?.target === "string",
			);
			const recordedGrants = Array.isArray(recorded?.servers) ? recorded.servers : [];
			// The form's list is authoritative from here on, so the rows read the
			// same snapshot instead of the page keeping a second, older copy.
			setGrants(recordedGrants);
			const checked = servers
				.filter(server =>
					recordedGrants.some(
						grant =>
							grant.server === server.name && grant.target === server.target && grant.keys.includes(entry.name),
					),
				)
				.map(server => server.name);
			setGrantForm({ entry, servers, grants: recordedGrants, checked });
		} catch (error) {
			setActionError(t("settings.secretsMcpLoadFailed", { error: errorText(error) }));
		} finally {
			setGrantBusy(false);
		}
	};

	const toggleGrant = (server: string, allowed: boolean): void => {
		setGrantError(null);
		setGrantForm(current => {
			if (!current) return current;
			const checked = allowed
				? [...current.checked.filter(name => name !== server), server]
				: current.checked.filter(name => name !== server);
			return { ...current, checked };
		});
	};

	/** Write only the servers whose key set for this secret actually changed. */
	const saveGrant = async (): Promise<void> => {
		if (!rpc || !grantForm || grantBusy) return;
		const name = grantForm.entry.name;
		setGrantBusy(true);
		setGrantError(null);
		try {
			for (const server of grantForm.servers) {
				const recorded = grantForm.grants.find(
					grant => grant.server === server.name && grant.target === server.target,
				);
				const current = recorded ? [...recorded.keys].sort() : [];
				const base = current.filter(key => key !== name);
				const wanted = grantForm.checked.includes(server.name) ? [...base, name].sort() : base;
				if (wanted.length === current.length && wanted.every((key, index) => key === current[index])) continue;
				await rpc.request("secret.setMcpGrant", { server: server.name, target: server.target, keys: wanted });
			}
			setGrantForm(null);
			// A row now states which servers may read its key, so the saved grants
			// have to come back through the same read the rows use.
			reload();
		} catch (error) {
			setGrantError(t("settings.secretsMcpSaveFailed", { error: errorText(error) }));
		} finally {
			setGrantBusy(false);
		}
	};

	/**
	 * The passphrase never leaves this component for anywhere but the daemon's
	 * one request; it is dropped with the form as soon as the call settles.
	 */
	const submitProtection = async (): Promise<void> => {
		if (!rpc || !protection || protectionBusy) return;
		const passphrase = protection.passphrase;
		if (protection.mode === "change") {
			if (passphrase.length < MIN_PASSPHRASE_LENGTH || protection.next.length < MIN_PASSPHRASE_LENGTH) {
				setProtectionError(t("settings.secretsPassphraseTooShort"));
				return;
			}
			if (protection.next !== protection.confirm) {
				setProtectionError(t("settings.secretsPassphraseMismatch"));
				return;
			}
		} else if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
			setProtectionError(t("settings.secretsPassphraseTooShort"));
			return;
		}
		if (protection.mode === "protect" && passphrase !== protection.confirm) {
			setProtectionError(t("settings.secretsPassphraseMismatch"));
			return;
		}
		const method =
			protection.mode === "protect"
				? "secret.encrypt"
				: protection.mode === "remove"
					? "secret.decrypt"
					: protection.mode === "change"
						? "secret.rephrase"
						: "secret.unlock";
		setProtectionBusy(true);
		setProtectionError(null);
		try {
			const nextStatus = await rpc.request<SecretStatusResult>(
				method,
				protection.mode === "change" ? { current: passphrase, next: protection.next } : { passphrase },
			);
			setStatus(nextStatus ?? null);
			// Drop the typed passphrase on success; keep the form on failure so the
			// user can correct a typo instead of retyping from scratch.
			setProtection(null);
		} catch (error) {
			setProtectionError(
				t(protection.mode === "unlock" ? "settings.secretsUnlockFailed" : "settings.secretsProtectionFailed", {
					error: errorText(error),
				}),
			);
		} finally {
			setProtectionBusy(false);
		}
	};

	const openAdd = (): void => {
		tapFeedback();
		setFormError(null);
		setActionError(null);
		setLoginForm(null);
		setLoginFormError(null);
		setCardForm(null);
		setCardFormError(null);
		setContactForm(null);
		setContactFormError(null);
		setEditForm(null);
		setEditError(null);
		setProxyShowErrors(false);
		setForm({
			mode: "add",
			name: "",
			purpose: "",
			value: "",
			delivery: "env",
			httpScheme: "bearer",
			httpHeader: "",
			httpUsername: "",
			httpOrigins: "",
			proxy: emptyProxyFieldDraft(),
		});
	};

	const openReplace = (entry: SecretEntryView): void => {
		const kind = entryKind(entry);
		if (kind === "card") {
			openReplaceCard(entry);
			return;
		}
		if (kind === "contact") {
			openReplaceContact(entry);
			return;
		}
		tapFeedback();
		setFormError(null);
		setActionError(null);
		setLoginForm(null);
		setLoginFormError(null);
		setCardForm(null);
		setCardFormError(null);
		setContactForm(null);
		setContactFormError(null);
		setEditForm(null);
		setEditError(null);
		setProxyShowErrors(false);
		setForm({
			mode: "replace",
			name: entry.name,
			purpose: entry.purpose,
			value: "",
			delivery: entry.delivery,
			httpScheme: entry.http?.scheme ?? "bearer",
			httpHeader: entry.http?.header ?? "",
			httpUsername: entry.http?.username ?? "",
			httpOrigins: entry.http?.origins.join("\n") ?? "",
			proxy: proxyFieldDraftFromView(entry.proxy),
		});
	};

	const closeForm = (): void => {
		// Drop the value with the form; nothing keeps it in component state.
		setForm(null);
		setFormError(null);
		setProxyShowErrors(false);
	};

	const openAddLogin = (): void => {
		tapFeedback();
		setForm(null);
		setFormError(null);
		setActionError(null);
		setLoginFormError(null);
		setCardForm(null);
		setCardFormError(null);
		setContactForm(null);
		setContactFormError(null);
		setEditForm(null);
		setEditError(null);
		setLoginForm({
			name: "",
			site: "",
			username: "",
			password: "",
			totp: "",
			purpose: "",
			exactHost: false,
			extraFields: [],
			alsoOn: [],
		});
	};

	const closeLoginForm = (): void => {
		// Drop the password and TOTP key with the form; nothing keeps them in state.
		setLoginForm(null);
		setLoginFormError(null);
	};

	const openAddCard = (): void => {
		tapFeedback();
		setForm(null);
		setFormError(null);
		setLoginForm(null);
		setLoginFormError(null);
		setContactForm(null);
		setContactFormError(null);
		setEditForm(null);
		setEditError(null);
		setActionError(null);
		setCardFormError(null);
		setCardForm({
			mode: "add",
			name: "",
			purpose: "",
			number: "",
			expMonth: "",
			expYear: "",
			cvc: "",
			holder: "",
			billing: "",
		});
	};

	/** Replacing a card re-enters the number (and optionally CVC/expiry); the
	 *  saved metadata pre-fills the rest so untouched facts stay as they were. */
	const openReplaceCard = (entry: SecretEntryView): void => {
		tapFeedback();
		setForm(null);
		setFormError(null);
		setLoginForm(null);
		setLoginFormError(null);
		setContactForm(null);
		setContactFormError(null);
		setEditForm(null);
		setEditError(null);
		setActionError(null);
		setCardFormError(null);
		setCardForm({
			mode: "replace",
			name: entry.name,
			purpose: entry.purpose,
			number: "",
			expMonth: String(entry.card?.expMonth ?? ""),
			expYear: String(entry.card?.expYear ?? ""),
			cvc: "",
			holder: entry.card?.name ?? "",
			billing: entry.card?.billing ?? "",
		});
	};

	const closeCardForm = (): void => {
		// Drop the typed number and CVC with the form; nothing keeps them in state.
		setCardForm(null);
		setCardFormError(null);
	};

	const openAddContact = (): void => {
		tapFeedback();
		setForm(null);
		setFormError(null);
		setLoginForm(null);
		setLoginFormError(null);
		setCardForm(null);
		setCardFormError(null);
		setEditForm(null);
		setEditError(null);
		setActionError(null);
		setContactFormError(null);
		setContactForm({
			mode: "add",
			name: "",
			purpose: "",
			fields: emptyContactFields(),
		});
	};

	const openReplaceContact = (entry: SecretEntryView): void => {
		tapFeedback();
		setForm(null);
		setFormError(null);
		setLoginForm(null);
		setLoginFormError(null);
		setCardForm(null);
		setCardFormError(null);
		setEditForm(null);
		setEditError(null);
		setActionError(null);
		setContactFormError(null);
		setContactForm({
			mode: "replace",
			name: entry.name,
			purpose: entry.purpose,
			fields: emptyContactFields(),
		});
	};

	const closeContactForm = (): void => {
		setContactForm(null);
		setContactFormError(null);
	};

	const openEdit = (entry: SecretEntryView): void => {
		tapFeedback();
		setForm(null);
		setFormError(null);
		setLoginForm(null);
		setLoginFormError(null);
		setCardForm(null);
		setCardFormError(null);
		setContactForm(null);
		setContactFormError(null);
		setActionError(null);
		setEditError(null);
		setProxyShowErrors(false);
		const botsValue = entryBots(entry);
		const kind = entryKind(entry);
		const login = kind === "login" ? entry.login : undefined;
		const card = kind === "card" ? entry.card : undefined;
		setEditForm({
			entry,
			botsMode: botsValue === "all" ? "all" : "some",
			botIds: botsValue === "all" ? [] : [...botsValue],
			site: login?.site ?? "",
			username: login?.username ?? "",
			exactHost: login?.exactHost === true,
			alsoOn: loginAlsoOn(login).slice(),
			extraFields: loginExtraFields(login).map(field => ({
				label: field.label,
				value: "",
				hidden: field.hidden,
				originalLabel: field.label,
			})),
			clearTotp: false,
			cardExpMonth: card ? String(card.expMonth) : "",
			cardExpYear: card ? String(card.expYear) : "",
			cardHolder: card?.name ?? "",
			cardBilling: card?.billing ?? "",
			contactValues: emptyContactFields(),
			contactClears: {
				name: false,
				line1: false,
				line2: false,
				city: false,
				region: false,
				postalCode: false,
				country: false,
				phone: false,
				email: false,
			},
			proxy: proxyFieldDraftFromView(entry.proxy),
		});
	};

	const closeEdit = (): void => {
		setEditForm(null);
		setEditError(null);
		setProxyShowErrors(false);
	};

	/** Save the bots grant and, for a login, its edited metadata. The password
	 *  is never part of this call; replacing it stays the replace-value form. */
	const submitEdit = async (): Promise<void> => {
		if (!rpc || !editForm || editBusy || locked) return;
		const entry = editForm.entry;
		const isProvider = entry.readOnly === true && entry.source !== undefined;
		const kind = entryKind(entry);
		let loginPayload: Record<string, unknown> | undefined;
		let cardPayload: Record<string, unknown> | undefined;
		let contactPayload: Record<string, unknown> | undefined;
		if (kind === "card") {
			const expMonth = Number(editForm.cardExpMonth);
			const expYear = Number(editForm.cardExpYear);
			if (!Number.isInteger(expMonth) || expMonth < 1 || expMonth > 12) {
				setEditError(t("settings.secretsCardExpInvalid"));
				return;
			}
			if (!Number.isInteger(expYear) || expYear < 2000 || expYear > 2100) {
				setEditError(t("settings.secretsCardExpInvalid"));
				return;
			}
			const holder = editForm.cardHolder.trim();
			if (holder.length > 200) {
				setEditError(t("settings.secretsCardHolderTooLong"));
				return;
			}
			cardPayload = {
				expMonth,
				expYear,
				// An emptied holder clears the recorded cardholder name.
				name: holder,
				// "" clears the billing contact binding; a name must be a saved contact.
				billing: editForm.cardBilling,
			};
		}
		if (kind === "contact") {
			const update: Record<string, string> = {};
			let remaining = 0;
			for (const key of CONTACT_FIELD_KEYS) {
				if (editForm.contactClears[key]) {
					update[key] = "";
					continue;
				}
				const value = editForm.contactValues[key].trim();
				if (value.length > CONTACT_FIELD_MAX[key]) {
					setEditError(t("settings.secretsContactFieldTooLong", { max: CONTACT_FIELD_MAX[key] }));
					return;
				}
				if (value !== "") {
					update[key] = value;
					remaining++;
				} else {
					// Blank means keep the stored value; the entry already had at least one.
					remaining++;
				}
			}
			// A contact whose every field is cleared has nothing left to store.
			if (remaining === 0) {
				setEditError(t("settings.secretsContactNeedsOne"));
				return;
			}
			contactPayload = update;
		}
		if (!isProvider && kind === "login") {
			const site = editForm.site.trim().toLowerCase();
			const username = editForm.username.trim();
			if (site === "") {
				setEditError(t("settings.secretsLoginSiteRequired"));
				return;
			}
			if (username === "") {
				setEditError(t("settings.secretsLoginUsernameRequired"));
				return;
			}
			const alsoOnResult = normalizeAlsoOnInput(editForm.alsoOn);
			if (alsoOnResult.error) {
				setEditError(alsoOnResult.error);
				return;
			}
			const hasTotpAfter = entry.login?.hasTotp === true && !editForm.clearTotp;
			const extrasError = validateExtraRows(editForm.extraFields, "edit", hasTotpAfter);
			if (extrasError) {
				setEditError(extrasError);
				return;
			}
			const extraFields = editForm.extraFields
				.filter(row => row.label.trim() !== "" || row.value !== "")
				.map(row => ({
					label: row.label.trim(),
					hidden: row.hidden,
					// A blank value on an untouched stored label keeps the stored value.
					...(row.value !== "" ? { value: row.value } : {}),
				}));
			loginPayload = {
				site,
				username,
				exactHost: editForm.exactHost,
				alsoOn: alsoOnResult.value,
				extraFields,
				...(editForm.clearTotp ? { clearTotp: true } : {}),
			};
		}
		let proxyPayload: SecretProxyConfig | undefined;
		const isProxyEntry =
			!isProvider && kind === "secret" && (entry.delivery === "proxy" || entry.proxy !== undefined);
		if (isProxyEntry) {
			const proxyResult = validateProxyDraft(editForm.proxy);
			if (!proxyResult.config) {
				setProxyShowErrors(true);
				setEditError(proxyFieldErrorSummary(proxyResult.errors) ?? t("settings.secretsProxyInvalid"));
				return;
			}
			proxyPayload = proxyResult.config;
		}
		let botsPayload: SecretBots;
		if (editForm.botsMode === "all") {
			botsPayload = "all";
		} else {
			const ids = [...new Set(editForm.botIds.map(id => id.trim()).filter(id => id !== ""))];
			if (ids.length === 0) {
				setEditError(t("settings.secretsBotsRequired"));
				return;
			}
			botsPayload = ids;
		}
		setEditBusy(true);
		setEditError(null);
		try {
			if (isProvider) {
				const result = await rpc.request<{ entry?: SecretEntryView }>("secret.provider.setBots", {
					name: entry.name,
					bots: botsPayload,
				});
				if (result?.entry) {
					const updated = result.entry;
					setEntries(current => current.map(item => (item.name === updated.name ? updated : item)));
				} else {
					reload();
				}
			} else {
				const result = await rpc.request<{ entry?: SecretEntryView }>("secret.update", {
					name: entry.name,
					bots: botsPayload,
					...(loginPayload ? { login: loginPayload } : {}),
					...(cardPayload ? { card: cardPayload } : {}),
					...(contactPayload ? { contact: contactPayload } : {}),
					...(proxyPayload ? { proxy: proxyPayload } : {}),
				});
				if (result?.entry) {
					const updated = result.entry;
					setEntries(current => current.map(item => (item.name === updated.name ? updated : item)));
				} else {
					reload();
				}
			}
			setEditForm(null);
		} catch (error) {
			setEditError(t("settings.secretsEditSaveFailed", { error: errorText(error) }));
		} finally {
			setEditBusy(false);
		}
	};

	/** Save a login from Settings. Same validation floor as the request card:
	 *  name shape, password >= 4, plus site/username (the store keys login
	 *  matching on them); the password never enters env/file delivery. */
	const submitLoginForm = async (): Promise<void> => {
		if (!rpc || !loginForm || busy || status?.locked === true) return;
		const name = loginForm.name.trim();
		const site = loginForm.site.trim().toLowerCase();
		const username = loginForm.username.trim();
		const password = loginForm.password;
		const totp = loginForm.totp.trim();
		if (!SECRET_NAME_PATTERN.test(name)) {
			setLoginFormError(t("settings.secretsInvalidName"));
			return;
		}
		if (site === "") {
			setLoginFormError(t("settings.secretsLoginSiteRequired"));
			return;
		}
		if (username === "") {
			setLoginFormError(t("settings.secretsLoginUsernameRequired"));
			return;
		}
		if (!password) {
			setLoginFormError(t("settings.secretsValueRequired"));
			return;
		}
		if (password.length < MIN_SECRET_VALUE_LENGTH) {
			setLoginFormError(t("settings.secretsValueTooShort"));
			return;
		}
		if (entries.some(entry => entry.name === name)) {
			setLoginFormError(t("settings.secretsNameExists"));
			return;
		}
		const alsoOnResult = normalizeAlsoOnInput(loginForm.alsoOn);
		if (alsoOnResult.error) {
			setLoginFormError(alsoOnResult.error);
			return;
		}
		const extrasError = validateExtraRows(loginForm.extraFields, "add", totp !== "");
		if (extrasError) {
			setLoginFormError(extrasError);
			return;
		}
		const extraFields = loginForm.extraFields
			.filter(row => row.label.trim() !== "" || row.value !== "")
			.map(row => ({ label: row.label.trim(), value: row.value, hidden: row.hidden }));
		setBusy(true);
		setLoginFormError(null);
		try {
			const result = await rpc.request<{ entry?: SecretEntryView }>("secret.set", {
				name,
				value: password,
				...(loginForm.purpose.trim() ? { purpose: loginForm.purpose.trim() } : {}),
				kind: "login",
				login: {
					site,
					username,
					...(loginForm.exactHost ? { exactHost: true, hosts: [site] } : {}),
					...(totp ? { totp } : {}),
					...(alsoOnResult.value.length > 0 ? { alsoOn: alsoOnResult.value } : {}),
					...(extraFields.length > 0 ? { extraFields } : {}),
				},
			});
			if (result?.entry) {
				const entry = result.entry;
				setEntries(current =>
					current.some(item => item.name === entry.name)
						? current.map(item => (item.name === entry.name ? entry : item))
						: [...current, entry],
				);
			}
			// Drop the typed password/TOTP with the form, then refresh the list
			// from the daemon so counts, filters and metadata agree.
			setLoginForm(null);
			reload();
		} catch (error) {
			// The daemon's own reason stays in the form; the password remains in
			// the masked input so a retry does not force retyping.
			setLoginFormError(t("settings.secretsLoginSaveFailed", { error: errorText(error) }));
		} finally {
			setBusy(false);
		}
	};

	/** Save a payment card from Settings. The number/CVC are masked and only
	 *  sent to the daemon; they are dropped with the form on success/close. */
	const submitCardForm = async (): Promise<void> => {
		if (!rpc || !cardForm || busy || status?.locked === true) return;
		const isAdd = cardForm.mode === "add";
		const name = cardForm.name.trim();
		const digits = cardForm.number.replace(/\D/g, "");
		const expMonth = Number(cardForm.expMonth);
		const expYear = Number(cardForm.expYear);
		const cvc = cardForm.cvc.trim();
		if (isAdd && !SECRET_NAME_PATTERN.test(name)) {
			setCardFormError(t("settings.secretsInvalidName"));
			return;
		}
		if (digits.length < 12 || digits.length > 19 || !luhnValid(digits)) {
			setCardFormError(t("settings.secretsCardNumberInvalid"));
			return;
		}
		if (
			!Number.isInteger(expMonth) ||
			expMonth < 1 ||
			expMonth > 12 ||
			!Number.isInteger(expYear) ||
			expYear < 2000 ||
			expYear > 2100
		) {
			setCardFormError(t("settings.secretsCardExpInvalid"));
			return;
		}
		if (cvc !== "" && !/^\d{3,4}$/.test(cvc)) {
			setCardFormError(t("settings.secretsCardCvcInvalid"));
			return;
		}
		if (isAdd && entries.some(entry => entry.name === name)) {
			setCardFormError(t("settings.secretsNameExists"));
			return;
		}
		setBusy(true);
		setCardFormError(null);
		try {
			const result = await rpc.request<{ entry?: SecretEntryView }>("secret.set", {
				name: isAdd ? name : cardForm.name,
				...(cardForm.purpose.trim() ? { purpose: cardForm.purpose.trim() } : {}),
				kind: "card",
				card: {
					number: digits,
					expMonth,
					expYear,
					...(cvc ? { cvc } : {}),
					...(cardForm.holder.trim() ? { name: cardForm.holder.trim() } : {}),
					...(cardForm.billing ? { billing: cardForm.billing } : {}),
				},
			});
			if (result?.entry) {
				const entry = result.entry;
				setEntries(current =>
					current.some(item => item.name === entry.name)
						? current.map(item => (item.name === entry.name ? entry : item))
						: [...current, entry],
				);
			}
			// Drop the typed number and CVC with the form, then refresh the list.
			setCardForm(null);
			reload();
		} catch (error) {
			setCardFormError(t("settings.secretsCardSaveFailed", { error: errorText(error) }));
		} finally {
			setBusy(false);
		}
	};

	/** Save a contact from Settings. At least one of the nine fields is required;
	 *  values are written only and never read back by this page. */
	const submitContactForm = async (): Promise<void> => {
		if (!rpc || !contactForm || busy || status?.locked === true) return;
		const isAdd = contactForm.mode === "add";
		const name = contactForm.name.trim();
		if (isAdd && !SECRET_NAME_PATTERN.test(name)) {
			setContactFormError(t("settings.secretsInvalidName"));
			return;
		}
		const fields: Record<string, string> = {};
		for (const key of CONTACT_FIELD_KEYS) {
			const value = contactForm.fields[key].trim();
			if (value === "") continue;
			if (value.length > CONTACT_FIELD_MAX[key]) {
				setContactFormError(t("settings.secretsContactFieldTooLong", { max: CONTACT_FIELD_MAX[key] }));
				return;
			}
			fields[key] = value;
		}
		if (Object.keys(fields).length === 0) {
			setContactFormError(t("settings.secretsContactNeedsOne"));
			return;
		}
		if (isAdd && entries.some(entry => entry.name === name)) {
			setContactFormError(t("settings.secretsNameExists"));
			return;
		}
		setBusy(true);
		setContactFormError(null);
		try {
			const result = await rpc.request<{ entry?: SecretEntryView }>("secret.set", {
				name: isAdd ? name : contactForm.name,
				...(contactForm.purpose.trim() ? { purpose: contactForm.purpose.trim() } : {}),
				kind: "contact",
				contact: fields,
			});
			if (result?.entry) {
				const entry = result.entry;
				setEntries(current =>
					current.some(item => item.name === entry.name)
						? current.map(item => (item.name === entry.name ? entry : item))
						: [...current, entry],
				);
			}
			setContactForm(null);
			reload();
		} catch (error) {
			setContactFormError(t("settings.secretsContactSaveFailed", { error: errorText(error) }));
		} finally {
			setBusy(false);
		}
	};

	const closeImport = (): void => {
		setImporting(false);
		setEnvText("");
		setEnvError(null);
		setEnvDone(null);
	};

	/** One `NAME=value` per line; blanks and `#` comments are ignored. */
	const importEnv = async (): Promise<void> => {
		if (!rpc || busy) return;
		const lines = envText.split(/\r?\n/u);
		const entries: Array<{ name: string; value: string }> = [];
		for (const [index, raw] of lines.entries()) {
			const line = raw.trim();
			if (line === "" || line.startsWith("#")) continue;
			const eq = line.indexOf("=");
			const name = eq === -1 ? "" : line.slice(0, eq).trim();
			const value = eq === -1 ? "" : line.slice(eq + 1).trim();
			if (!SECRET_NAME_PATTERN.test(name)) {
				setEnvError(t("settings.secretsImportInvalid", { line: index + 1, name }));
				return;
			}
			if (value.length < MIN_SECRET_VALUE_LENGTH) {
				setEnvError(t("settings.secretsSetFailed", { error: t("settings.secretsValueTooShort") }));
				return;
			}
			entries.push({ name, value });
		}
		if (entries.length === 0) {
			setEnvError(t("settings.secretsImportEmpty"));
			return;
		}
		setBusy(true);
		setEnvError(null);
		setEnvDone(null);
		let saved = 0;
		try {
			for (const entry of entries) {
				await rpc.request("secret.set", { name: entry.name, value: entry.value });
				saved++;
			}
			setEnvDone(entries.length);
			setEnvText("");
			reload();
		} catch (error) {
			setEnvError(t("settings.secretsImportFailed", { done: saved, error: errorText(error) }));
			if (saved > 0) reload();
		} finally {
			setBusy(false);
		}
	};

	const submitForm = async (): Promise<void> => {
		if (!rpc || !form || busy || status?.locked === true) return;
		const name = form.name.trim();
		const value = form.value;
		if (form.mode === "add" && !SECRET_NAME_PATTERN.test(name)) {
			setFormError(t("settings.secretsInvalidName"));
			return;
		}
		if (!value) {
			setFormError(t("settings.secretsValueRequired"));
			return;
		}
		if (value.length < MIN_SECRET_VALUE_LENGTH) {
			setFormError(t("settings.secretsValueTooShort"));
			return;
		}
		if (form.mode === "add" && entries.some(entry => entry.name === name)) {
			setFormError(t("settings.secretsNameExists"));
			return;
		}
		let proxy: SecretProxyConfig | undefined;
		if (form.delivery === "proxy") {
			const proxyResult = validateProxyDraft(form.proxy);
			if (!proxyResult.config) {
				setProxyShowErrors(true);
				setFormError(proxyFieldErrorSummary(proxyResult.errors) ?? t("settings.secretsProxyInvalid"));
				return;
			}
			proxy = proxyResult.config;
		}
		setBusy(true);
		setFormError(null);
		const http: SecretHttpConfig | undefined =
			form.delivery === "http"
				? {
						scheme: form.httpScheme,
						...(form.httpScheme === "header" ? { header: form.httpHeader.trim() } : {}),
						...(form.httpScheme === "basic" ? { username: form.httpUsername.trim() } : {}),
						origins: parseHttpOrigins(form.httpOrigins),
					}
				: undefined;
		try {
			const result = await rpc.request<{ entry?: SecretEntryView }>("secret.set", {
				name,
				value,
				// Replace keeps the stored purpose; add records it when present.
				...(form.mode === "add" && form.purpose.trim() ? { purpose: form.purpose.trim() } : {}),
				// The picker is a real choice now, so the chosen shape is always sent;
				// omitting it would silently create an `env` entry whatever the user picked.
				delivery: form.delivery,
				...(http ? { http } : {}),
				...(proxy ? { proxy } : {}),
			});
			if (result?.entry) {
				const entry = result.entry;
				setEntries(current =>
					current.some(item => item.name === entry.name)
						? current.map(item => (item.name === entry.name ? entry : item))
						: [...current, entry],
				);
			} else {
				reload();
			}
			setForm(null);
			setProxyShowErrors(false);
		} catch (error) {
			// The daemon's own reason stays in the form: it names what was
			// refused, which a generic "could not save" would drop.
			setFormError(t("settings.secretsSetFailed", { error: errorText(error) }));
		} finally {
			setBusy(false);
		}
	};

	const widen = async (entry: SecretEntryView): Promise<void> => {
		if (!rpc || widening) return;
		setWidening(entry.name);
		setActionError(null);
		try {
			const result = await rpc.request<{ entry?: SecretEntryView }>("secret.update", {
				name: entry.name,
				scope: "all",
			});
			if (result?.entry) {
				const updated = result.entry;
				setEntries(current => current.map(item => (item.name === updated.name ? updated : item)));
			} else {
				reload();
			}
		} catch (error) {
			setActionError(t("settings.secretsUpdateFailed", { error: errorText(error) }));
		} finally {
			setWidening(null);
		}
	};

	const remove = async (entry: SecretEntryView): Promise<void> => {
		if (!rpc || deleting) return;
		const accepted = await confirm(
			t("settings.secretsDeleteConfirm", { name: entry.name }),
			t("settings.secretsDelete"),
			{ destructive: true },
		);
		if (!accepted) return;
		setDeleting(entry.name);
		setActionError(null);
		try {
			await rpc.request("secret.delete", { name: entry.name });
			setEntries(current => current.filter(item => item.name !== entry.name));
		} catch (error) {
			setActionError(t("settings.secretsDeleteFailed", { error: errorText(error) }));
		} finally {
			setDeleting(null);
		}
	};

	const providerLabelOf = (kind: SecretProviderKind): string =>
		providers.find(status => status.kind === kind)?.label ?? providerFallbackLabel(kind);

	const openProviderConnect = (kind: SecretProviderKind): void => {
		tapFeedback();
		setProviderError(null);
		setProviderForm({
			kind,
			token: "",
			server: kind === "onepassword" ? "" : "bitwarden.com",
			clientId: "",
			clientSecret: "",
			masterPassword: "",
			accessToken: "",
		});
	};

	const closeProviderConnect = (): void => {
		setProviderForm(null);
		setProviderError(null);
	};

	const replaceProviderStatus = (next: SecretProviderStatusView | undefined): void => {
		if (!next) return;
		setProviders(current => {
			const exists = current.some(status => status.kind === next.kind);
			return exists ? current.map(status => (status.kind === next.kind ? next : status)) : [...current, next];
		});
	};

	const submitProviderConnect = async (): Promise<void> => {
		if (!rpc || !providerForm || providerBusy || locked) return;
		const kind = providerForm.kind;
		const token = providerForm.token.trim();
		const server = providerForm.server.trim();
		const clientId = providerForm.clientId.trim();
		const clientSecret = providerForm.clientSecret.trim();
		const masterPassword = providerForm.masterPassword;
		const accessToken = providerForm.accessToken.trim();
		const valid =
			kind === "onepassword"
				? token !== ""
				: kind === "bitwarden"
					? server !== "" && clientId !== "" && clientSecret !== "" && masterPassword !== ""
					: accessToken !== "";
		if (!valid) {
			setProviderError({ kind, message: t("settings.secretsProviderRequired") });
			return;
		}
		const payload =
			kind === "onepassword"
				? { kind, token }
				: kind === "bitwarden"
					? { kind, server, clientId, clientSecret, masterPassword }
					: { kind, ...(server !== "" ? { server } : {}), accessToken };
		setProviderBusy({ kind, action: "connect" });
		setProviderError(null);
		try {
			const result = await rpc.request<{ provider?: SecretProviderStatusView }>("secret.provider.connect", payload);
			replaceProviderStatus(result?.provider);
			setProviderForm(null);
			reload();
		} catch (error) {
			setProviderError({
				kind,
				message: t("settings.secretsProviderConnectFailed", {
					provider: providerLabelOf(kind),
					error: errorText(error),
				}),
			});
			// Do not keep typed credentials after a failed attempt; the form stays
			// open for a retry with fresh input and the error stays visible.
			setProviderForm(current =>
				current && current.kind === kind
					? { ...current, token: "", clientSecret: "", masterPassword: "", accessToken: "" }
					: current,
			);
		} finally {
			setProviderBusy(null);
		}
	};

	const refreshProvider = async (kind: SecretProviderKind): Promise<void> => {
		if (!rpc || providerBusy || locked) return;
		setProviderBusy({ kind, action: "refresh" });
		setProviderError(null);
		try {
			const result = await rpc.request<{ provider?: SecretProviderStatusView }>("secret.provider.refresh", { kind });
			replaceProviderStatus(result?.provider);
			reload();
		} catch (error) {
			setProviderError({
				kind,
				message: t("settings.secretsProviderRefreshFailed", {
					provider: providerLabelOf(kind),
					error: errorText(error),
				}),
			});
		} finally {
			setProviderBusy(null);
		}
	};

	const disconnectProvider = async (kind: SecretProviderKind): Promise<void> => {
		if (!rpc || providerBusy || locked) return;
		const label = providerLabelOf(kind);
		const accepted = await confirm(
			t("settings.secretsProviderDisconnectConfirm", { provider: label }),
			t("settings.secretsProviderDisconnect"),
			{ destructive: true },
		);
		if (!accepted) return;
		setProviderBusy({ kind, action: "disconnect" });
		setProviderError(null);
		try {
			const result = await rpc.request<{ provider?: SecretProviderStatusView }>("secret.provider.disconnect", {
				kind,
			});
			replaceProviderStatus(result?.provider);
			if (providerForm?.kind === kind) setProviderForm(null);
			reload();
		} catch (error) {
			setProviderError({
				kind,
				message: t("settings.secretsProviderDisconnectFailed", {
					provider: label,
					error: errorText(error),
				}),
			});
		} finally {
			setProviderBusy(null);
		}
	};

	// The count and empty state are facts about the list, not about the
	// daemon: without a readable list ("0 entries" included) they would
	// contradict the offline/read-failure warning above them.
	const listKnown = rpc !== null && !loading && !listError;
	const normalizedQuery = query.trim().toLowerCase();
	const loginCount = entries.filter(entry => entryKind(entry) === "login").length;
	const cardCount = entries.filter(entry => entryKind(entry) === "card").length;
	const contactCount = entries.filter(entry => entryKind(entry) === "contact").length;
	const secretCount = entries.length - loginCount - cardCount - contactCount;
	const kindCounts = {
		all: entries.length,
		login: loginCount,
		secret: secretCount,
		card: cardCount,
		contact: contactCount,
	};
	/** Saved contacts a card may bind as its billing contact (for the card forms). */
	const contactNames = entries
		.filter(entry => entryKind(entry) === "contact")
		.map(entry => entry.name)
		.sort((a, b) => a.localeCompare(b));
	const visible = entries.filter(entry => {
		if (kindFilter !== "all" && entryKind(entry) !== kindFilter) return false;
		if (!normalizedQuery) return true;
		const haystack = [
			entry.name,
			entry.purpose,
			entry.login?.site ?? "",
			entry.login?.username ?? "",
			entry.source?.provider ?? "",
			entry.source?.label ?? "",
			entry.source?.vault ?? "",
			...(entry.login?.hosts ?? []),
			...(entry.login?.alsoOn ?? []),
			...(entry.login?.extraFields ?? []).map(field => field.label),
			entry.card
				? `${entry.card.brand} ${entry.card.last4} ${entry.card.name ?? ""} ${entry.card.billing ?? ""}`
				: "",
			entry.contact?.name ?? "",
			entry.contact?.hasAddress ? t("settings.secretsContactHasAddress") : "",
			entry.contact?.hasPhone ? t("settings.secretsContactHasPhone") : "",
			entry.contact?.hasEmail ? t("settings.secretsContactHasEmail") : "",
		]
			.join(" ")
			.toLowerCase();
		return haystack.includes(normalizedQuery);
	});
	const bodyOpen =
		form !== null ||
		loginForm !== null ||
		cardForm !== null ||
		contactForm !== null ||
		importing ||
		grantForm !== null ||
		editForm !== null;
	// Which body is on screen. The rows and the empty state share one key because
	// they are the same "list" state as far as the motion is concerned; the count
	// or filter changing is not a shape change.
	const bodyState = loading
		? "loading"
		: loginForm
			? "login-form"
			: cardForm
				? "card-form"
				: contactForm
					? "contact-form"
					: editForm
						? "edit"
						: form
							? `form:${form.mode}`
							: importing
								? "import"
								: grantForm
									? "grant"
									: "list";
	const locked = status?.locked === true;
	/** Bot id → display name, for row meta and the authorize panel. */
	const botNameById = new Map(bots.map(bot => [bot.id, bot.name]));
	const botLabel = (id: string): string => botNameById.get(id) ?? id;
	/** A row's bot grant as one short phrase; "all" is the default and stays silent. */
	const botsSummary = (value: SecretBots): string | null => {
		if (value === "all") return null;
		if (value.length === 0) return t("settings.secretsBotsNone");
		if (value.length === 1) return t("settings.secretsBotsOnlyOne", { bot: botLabel(value[0]!) });
		return t("settings.secretsBotsOnlyMany", { count: value.length });
	};
	const passphraseProtected = status?.protectedBy === "passphrase";
	const protectionAction = locked
		? t("settings.secretsUnlock")
		: passphraseProtected
			? t("settings.secretsRemovePassphrase")
			: t("settings.secretsProtectWithPassphrase");

	return (
		<div className="gui-settings-section gui-secret-section">
			{!rpc && <WarningLine message={t("settings.secretsOffline")} />}
			{statusError && (
				<WarningLine message={t("settings.secretsStatusFailed", { error: statusError })} onRetry={reload} />
			)}
			{listError && <WarningLine message={t("settings.secretsListFailed", { error: listError })} onRetry={reload} />}
			{actionError && <WarningLine message={actionError} />}

			{/* The one question this card answers is "what protects the master key
			 *  right now", so the state itself is the title. The key file is not a
			 *  second fact to list beside it: it IS the state. Connectors appear as
			 *  one subordinate line, because a passphrase that wraps only half the
			 *  secrets would be the surprising case. A locked store keeps this card
			 *  as the only way back in, so it never hides behind the list. */}
			{status && (
				<div
					className={`gui-agent-card gui-secret-protection${locked ? " gui-secret-protection--locked" : ""}`}
					data-secret-protection={status.protectedBy ?? "key-file"}
					data-secret-locked={locked ? "true" : "false"}
				>
					<div className="gui-secret-protection-main">
						<span className="gui-secret-row-icon">
							{locked || status.protectedBy === "passphrase" ? (
								<Lock size={13} aria-hidden="true" />
							) : (
								<KeyRound size={13} aria-hidden="true" />
							)}
						</span>
						<div className="gui-secret-protection-text">
							<span className="gui-secret-protection-title">
								{locked
									? t("settings.secretsLockedTitle")
									: status.protectedBy === "passphrase"
										? t("settings.secretsProtectionPassphrase")
										: t("settings.secretsProtectionKeyFile")}
							</span>
							<span className="gui-secret-protection-meta">
								{locked
									? lockedReasonText(status.reason)
									: status.protectedBy === "passphrase"
										? t("settings.secretsProtectionPassphraseMeta")
										: t("settings.secretsProtectionKeyFileMeta")}
							</span>
						</div>
						{!protection && (
							<div className="gui-secret-protection-actions">
								{passphraseProtected && !locked && (
									<button
										type="button"
										className="gui-btn gui-btn-ghost"
										data-secret-action="rephrase"
										onClick={() => openProtection("change")}
									>
										{t("settings.secretsChangePassphrase")}
									</button>
								)}
								<button
									type="button"
									className="gui-btn"
									data-secret-action="protection"
									onClick={() =>
										openProtection(locked ? "unlock" : passphraseProtected ? "remove" : "protect")
									}
								>
									{protectionAction}
								</button>
							</div>
						)}
					</div>
					{/* The passphrase form appears in the same card, so the card grows
					 *  rather than a second surface opening: HeightMorph keeps the
					 *  expand and the close continuous, and the key is the mode so
					 *  going protect → change re-eases once instead of twice. */}
					<HeightMorph morphKey={protection?.mode ?? null} fade={false}>
						{protection && (
							<form
								className="gui-secret-protection-form"
								data-secret-protection-form={protection.mode}
								aria-busy={protectionBusy}
								onSubmit={event => {
									event.preventDefault();
									void submitProtection();
								}}
								onKeyDown={event => {
									if (event.key !== "Escape" || protectionBusy) return;
									event.preventDefault();
									event.stopPropagation();
									closeProtection();
								}}
							>
								<label className="gui-settings-field">
									<span className="gui-settings-field-label">
										{protection.mode === "change"
											? t("settings.secretsPassphraseCurrent")
											: t("settings.secretsPassphrase")}
									</span>
									{protection.mode !== "unlock" && (
										<span className="gui-settings-field-hint">
											{protection.mode === "protect"
												? t("settings.secretsPassphraseHint")
												: protection.mode === "change"
													? t("settings.secretsPassphraseChangeHint")
													: t("settings.secretsPassphraseRemoveHint")}
										</span>
									)}
									<span className="gui-settings-field-control">
										<input
											type="password"
											className="gui-secret-input"
											data-secret-field="passphrase"
											value={protection.passphrase}
											autoComplete={
												protection.mode === "unlock" || protection.mode === "change"
													? "current-password"
													: "new-password"
											}
											autoFocus
											disabled={protectionBusy}
											onChange={event => {
												setProtectionError(null);
												setProtection(current =>
													current ? { ...current, passphrase: event.target.value } : current,
												);
											}}
										/>
									</span>
								</label>
								{protection.mode === "change" && (
									<label className="gui-settings-field">
										<span className="gui-settings-field-label">{t("settings.secretsPassphraseNext")}</span>
										<span className="gui-settings-field-control">
											<input
												type="password"
												className="gui-secret-input"
												data-secret-field="next"
												value={protection.next}
												autoComplete="new-password"
												disabled={protectionBusy}
												onChange={event => {
													setProtectionError(null);
													setProtection(current =>
														current ? { ...current, next: event.target.value } : current,
													);
												}}
											/>
										</span>
									</label>
								)}
								{(protection.mode === "protect" || protection.mode === "change") && (
									<label className="gui-settings-field">
										<span className="gui-settings-field-label">
											{protection.mode === "change"
												? t("settings.secretsPassphraseNextConfirm")
												: t("settings.secretsPassphraseConfirm")}
										</span>
										<span className="gui-settings-field-control">
											<input
												type="password"
												className="gui-secret-input"
												data-secret-field="confirm"
												value={protection.confirm}
												autoComplete="new-password"
												disabled={protectionBusy}
												onChange={event => {
													setProtectionError(null);
													setProtection(current =>
														current ? { ...current, confirm: event.target.value } : current,
													);
												}}
											/>
										</span>
									</label>
								)}
								<div className="gui-secret-form-foot">
									<span className="gui-settings-field-hint">{t("settings.secretsPassphraseNote")}</span>
									<div className="gui-secret-form-actions">
										<button
											type="button"
											className="gui-btn"
											onClick={closeProtection}
											disabled={protectionBusy}
										>
											{t("settings.cancel")}
										</button>
										<button type="submit" className="gui-btn gui-btn-primary" disabled={protectionBusy}>
											{protectionBusy
												? t("settings.secretsSaving")
												: protection.mode === "change"
													? t("settings.secretsChangePassphrase")
													: protectionAction}
										</button>
									</div>
								</div>
								{protectionError && (
									<div className="gui-secret-form-error" role="alert">
										{protectionError}
									</div>
								)}
							</form>
						)}
					</HeightMorph>
				</div>
			)}

			{rpc && (
				<section className="gui-secret-providers" data-secret-providers>
					<div className="gui-secret-providers-head">
						<span className="gui-secret-providers-title">{t("settings.secretsProvidersTitle")}</span>
						<span className="gui-settings-field-hint">{t("settings.secretsProvidersHint")}</span>
					</div>
					{providersLoadError && (
						<WarningLine
							message={t("settings.secretsProvidersLoadFailed", { error: providersLoadError })}
							onRetry={reload}
						/>
					)}
					<ul className="gui-secret-provider-list">
						{PROVIDER_KINDS.map(kind => {
							const status = providers.find(item => item.kind === kind);
							const label = status?.label || providerFallbackLabel(kind);
							const state = status?.state ?? "disconnected";
							const formOpen = providerForm?.kind === kind;
							const busy = providerBusy?.kind === kind;
							const anyBusy = providerBusy !== null;
							const error = providerError?.kind === kind ? providerError.message : null;
							const metaParts = [
								status?.accountHint ?? null,
								status?.lastSyncAt
									? t("settings.secretsProviderLastSync", { when: formatWhen(status.lastSyncAt) })
									: null,
								status?.error && state !== "ready" ? status.error : null,
							].filter(Boolean);
							const meta = metaParts.join(" · ");
							const disabled = locked || anyBusy;
							return (
								<li
									key={kind}
									className="gui-agent-card gui-secret-provider"
									data-secret-provider={kind}
									data-secret-provider-state={state}
								>
									<div className="gui-secret-provider-main">
										<span className="gui-secret-row-icon">
											<KeyRound size={13} aria-hidden="true" />
										</span>
										<div className="gui-secret-provider-text">
											<div className="gui-secret-provider-head">
												<span className="gui-secret-provider-name">{label}</span>
												<span
													className="gui-secret-tag"
													data-secret-provider-state-tag={state}
													data-secret-provider-busy={busy ? "true" : undefined}
												>
													{providerStatusText(status)}
												</span>
											</div>
											{meta !== "" && (
												<span className="gui-secret-protection-meta" data-secret-provider-meta>
													{meta}
												</span>
											)}
										</div>
										{!formOpen && (
											<div className="gui-secret-provider-actions">
												{status?.connected ? (
													<>
														<button
															type="button"
															className="gui-btn gui-btn-ghost"
															data-secret-provider-action="refresh"
															disabled={disabled}
															onClick={() => void refreshProvider(kind)}
														>
															<RefreshCw size={13} aria-hidden="true" />{" "}
															{t("settings.secretsProviderRefresh")}
														</button>
														<button
															type="button"
															className="gui-btn gui-btn-ghost"
															data-secret-provider-action="disconnect"
															disabled={disabled}
															onClick={() => void disconnectProvider(kind)}
														>
															{t("settings.secretsProviderDisconnect")}
														</button>
													</>
												) : (
													<button
														type="button"
														className="gui-btn"
														data-secret-provider-action="connect"
														disabled={disabled}
														onClick={() => openProviderConnect(kind)}
													>
														{t("settings.secretsProviderConnect")}
													</button>
												)}
											</div>
										)}
									</div>
									{formOpen && providerForm && (
										<form
											className="gui-secret-provider-form"
											data-secret-provider-form={kind}
											aria-busy={busy}
											onSubmit={event => {
												event.preventDefault();
												void submitProviderConnect();
											}}
											onKeyDown={event => {
												if (event.key !== "Escape" || busy) return;
												event.preventDefault();
												event.stopPropagation();
												closeProviderConnect();
											}}
										>
											<div className="gui-secret-form-head">
												<span className="gui-secret-form-title">
													{t("settings.secretsProviderConnectTitle", { provider: label })}
												</span>
											</div>
											{kind === "onepassword" && (
												<label className="gui-settings-field">
													<span className="gui-settings-field-label">
														{t("settings.secretsProviderFieldToken")}
													</span>
													<span className="gui-settings-field-control">
														<input
															className="gui-secret-input gui-secret-input--mono"
															type="password"
															data-secret-provider-field="token"
															autoComplete="off"
															spellCheck={false}
															placeholder={t("settings.secretsProviderFieldTokenPlaceholder")}
															value={providerForm.token}
															disabled={busy || locked}
															onChange={event => {
																setProviderError(null);
																setProviderForm(current =>
																	current ? { ...current, token: event.target.value } : current,
																);
															}}
														/>
													</span>
												</label>
											)}
											{(kind === "bitwarden" || kind === "bitwarden-secrets") && (
												<label className="gui-settings-field">
													<span className="gui-settings-field-label">
														{t("settings.secretsProviderFieldServer")}
													</span>
													<span className="gui-settings-field-control">
														<input
															className="gui-secret-input gui-secret-input--mono"
															data-secret-provider-field="server"
															autoComplete="off"
															spellCheck={false}
															placeholder={t("settings.secretsProviderFieldServerPlaceholder")}
															value={providerForm.server}
															disabled={busy || locked}
															onChange={event => {
																setProviderError(null);
																setProviderForm(current =>
																	current ? { ...current, server: event.target.value } : current,
																);
															}}
														/>
													</span>
												</label>
											)}
											{kind === "bitwarden" && (
												<>
													<label className="gui-settings-field">
														<span className="gui-settings-field-label">
															{t("settings.secretsProviderFieldClientId")}
														</span>
														<span className="gui-settings-field-control">
															<input
																className="gui-secret-input gui-secret-input--mono"
																data-secret-provider-field="clientId"
																autoComplete="off"
																spellCheck={false}
																value={providerForm.clientId}
																disabled={busy || locked}
																onChange={event => {
																	setProviderError(null);
																	setProviderForm(current =>
																		current ? { ...current, clientId: event.target.value } : current,
																	);
																}}
															/>
														</span>
													</label>
													<label className="gui-settings-field">
														<span className="gui-settings-field-label">
															{t("settings.secretsProviderFieldClientSecret")}
														</span>
														<span className="gui-settings-field-control">
															<input
																className="gui-secret-input gui-secret-input--mono"
																type="password"
																data-secret-provider-field="clientSecret"
																autoComplete="off"
																spellCheck={false}
																value={providerForm.clientSecret}
																disabled={busy || locked}
																onChange={event => {
																	setProviderError(null);
																	setProviderForm(current =>
																		current
																			? { ...current, clientSecret: event.target.value }
																			: current,
																	);
																}}
															/>
														</span>
													</label>
													<label className="gui-settings-field">
														<span className="gui-settings-field-label">
															{t("settings.secretsProviderFieldMasterPassword")}
														</span>
														<span className="gui-settings-field-control">
															<input
																className="gui-secret-input"
																type="password"
																data-secret-provider-field="masterPassword"
																autoComplete="off"
																spellCheck={false}
																value={providerForm.masterPassword}
																disabled={busy || locked}
																onChange={event => {
																	setProviderError(null);
																	setProviderForm(current =>
																		current
																			? { ...current, masterPassword: event.target.value }
																			: current,
																	);
																}}
															/>
														</span>
													</label>
												</>
											)}
											{kind === "bitwarden-secrets" && (
												<label className="gui-settings-field">
													<span className="gui-settings-field-label">
														{t("settings.secretsProviderFieldAccessToken")}
													</span>
													<span className="gui-settings-field-control">
														<input
															className="gui-secret-input gui-secret-input--mono"
															type="password"
															data-secret-provider-field="accessToken"
															autoComplete="off"
															spellCheck={false}
															value={providerForm.accessToken}
															disabled={busy || locked}
															onChange={event => {
																setProviderError(null);
																setProviderForm(current =>
																	current ? { ...current, accessToken: event.target.value } : current,
																);
															}}
														/>
													</span>
												</label>
											)}
											{error && (
												<div className="gui-secret-form-error" role="alert">
													{error}
												</div>
											)}
											<div className="gui-secret-form-foot">
												<div className="gui-secret-form-actions">
													<button
														type="button"
														className="gui-btn"
														onClick={closeProviderConnect}
														disabled={busy}
													>
														{t("settings.cancel")}
													</button>
													<button
														type="submit"
														className="gui-btn gui-btn-primary"
														disabled={busy || locked}
													>
														{busy ? t("settings.secretsSaving") : t("settings.secretsProviderConnect")}
													</button>
												</div>
											</div>
										</form>
									)}
									{!formOpen && error && (
										<div className="gui-secret-form-error" role="alert">
											{error}
										</div>
									)}
								</li>
							);
						})}
					</ul>
				</section>
			)}

			{listKnown && (
				<div className="gui-secret-listhead">
					<span className="gui-secret-count">{t("settings.secretsStoredCount", { count: entries.length })}</span>
					<div className="gui-secret-listhead-actions">
						<button
							type="button"
							className="gui-btn"
							data-secret-action="add-login"
							disabled={bodyOpen || locked}
							onClick={openAddLogin}
						>
							<LogIn size={13} aria-hidden="true" /> {t("settings.secretsAddLogin")}
						</button>
						<button
							type="button"
							className="gui-btn"
							data-secret-action="add-card"
							disabled={bodyOpen || locked}
							onClick={openAddCard}
						>
							<CreditCard size={13} aria-hidden="true" /> {t("settings.secretsAddCard")}
						</button>
						<button
							type="button"
							className="gui-btn"
							data-secret-action="add-contact"
							disabled={bodyOpen || locked}
							onClick={openAddContact}
						>
							<User size={13} aria-hidden="true" /> {t("settings.secretsAddContact")}
						</button>
						<button
							type="button"
							className="gui-btn gui-btn-primary"
							disabled={bodyOpen || locked}
							onClick={openAdd}
						>
							<Plus size={13} aria-hidden="true" /> {t("settings.secretsAdd")}
						</button>
						<button
							type="button"
							className="gui-btn"
							disabled={bodyOpen || locked}
							onClick={() => {
								setForm(null);
								setFormError(null);
								setLoginForm(null);
								setLoginFormError(null);
								setCardForm(null);
								setCardFormError(null);
								setContactForm(null);
								setContactFormError(null);
								setEditForm(null);
								setEditError(null);
								setImporting(true);
								setEnvError(null);
								setEnvDone(null);
							}}
						>
							{t("settings.secretsImport")}
						</button>
					</div>
				</div>
			)}

			{listKnown && entries.length > 0 && (
				<div className="gui-secret-filters" data-secret-filters>
					<div className="gui-secret-filter-wrap">
						<Segmented<KindFilter>
							className="gui-seg--compact gui-secret-filter"
							ariaLabel={t("settings.secretsFilterLabel")}
							value={kindFilter}
							options={filterOptions(kindCounts)}
							onChange={next => setKindFilter(next)}
						/>
					</div>
					<SearchField
						size="compact"
						className="gui-secret-search"
						value={query}
						onChange={setQuery}
						placeholder={t("settings.secretsSearch")}
						ariaLabel={t("settings.secretsSearch")}
						spellCheck={false}
					/>
				</div>
			)}

			{/* One body, never two: an open form replaces the rows/empty state
			 * instead of stacking above them. `保险库 · N` stays visible because
			 * it is a fact about the list.
			 *
			 * The body is wrapped in HeightMorph because the four states (loading,
			 * form, import, rows/empty) differ wildly in height: switching between
			 * them used to snap, and the page's own scroll position jumped with it.
			 * The morph key is the state, not the content, so editing a field inside
			 * the form does not re-animate it. */}
			<HeightMorph morphKey={bodyState}>
				{loading ? (
					<div className="gui-secret-loading">{t("settings.loading")}</div>
				) : loginForm ? (
					<SecretLoginForm
						form={loginForm}
						busy={busy}
						locked={locked}
						error={loginFormError}
						onChange={patch => {
							setLoginFormError(null);
							setLoginForm(current => (current ? { ...current, ...patch } : current));
						}}
						onCancel={closeLoginForm}
						onSubmit={() => void submitLoginForm()}
					/>
				) : cardForm ? (
					<SecretCardForm
						form={cardForm}
						contacts={contactNames}
						busy={busy}
						locked={locked}
						error={cardFormError}
						onChange={patch => {
							setCardFormError(null);
							setCardForm(current => (current ? { ...current, ...patch } : current));
						}}
						onCancel={closeCardForm}
						onSubmit={() => void submitCardForm()}
					/>
				) : contactForm ? (
					<SecretContactForm
						form={contactForm}
						busy={busy}
						locked={locked}
						error={contactFormError}
						onChange={patch => {
							setContactFormError(null);
							setContactForm(current => (current ? { ...current, ...patch } : current));
						}}
						onCancel={closeContactForm}
						onSubmit={() => void submitContactForm()}
					/>
				) : editForm ? (
					<SecretEditPanel
						form={editForm}
						botOptions={bots}
						contactOptions={contactNames}
						busy={editBusy}
						error={editError}
						proxyShowErrors={proxyShowErrors}
						onChange={patch => {
							setEditError(null);
							setEditForm(current => (current ? { ...current, ...patch } : current));
						}}
						onCancel={closeEdit}
						onSubmit={() => void submitEdit()}
					/>
				) : form ? (
					<SecretForm
						form={form}
						busy={busy}
						locked={locked}
						error={formError}
						proxyShowErrors={proxyShowErrors}
						onChange={patch => {
							setFormError(null);
							setForm(current => (current ? { ...current, ...patch } : current));
						}}
						onCancel={closeForm}
						onSubmit={() => void submitForm()}
					/>
				) : importing ? (
					<form
						className="gui-agent-card gui-secret-form"
						aria-busy={busy}
						onSubmit={event => {
							event.preventDefault();
							void importEnv();
						}}
						onKeyDown={event => {
							if (event.key !== "Escape" || busy) return;
							event.preventDefault();
							event.stopPropagation();
							closeImport();
						}}
					>
						<div className="gui-secret-form-head">
							<span className="gui-secret-form-title">{t("settings.secretsImportTitle")}</span>
						</div>
						<label className="gui-settings-field">
							<span className="gui-settings-field-label">{t("settings.secretsImportLabel")}</span>
							<span className="gui-settings-field-hint">{t("settings.secretsImportHint")}</span>
							<span className="gui-settings-field-control">
								<textarea
									className="gui-secret-input gui-secret-input--mono"
									data-secret-field="env"
									rows={5}
									value={envText}
									spellCheck={false}
									autoComplete="off"
									dir="ltr"
									placeholder={t("settings.secretsImportPlaceholder")}
									autoFocus
									disabled={busy}
									onChange={event => {
										setEnvError(null);
										setEnvDone(null);
										setEnvText(event.target.value);
									}}
								/>
							</span>
						</label>
						{envDone !== null && (
							<p role="status" className="gui-note">
								{t("settings.secretsImportDone", { count: envDone })}
							</p>
						)}
						{envError && (
							<div className="gui-secret-form-error" role="alert">
								{envError}
							</div>
						)}
						<div className="gui-secret-form-foot">
							<span className="gui-settings-field-hint">{t("settings.secretsImportScope")}</span>
							<div className="gui-secret-form-actions">
								<button type="button" className="gui-btn" onClick={closeImport} disabled={busy}>
									{t("settings.cancel")}
								</button>
								{envDone !== null ? (
									<button type="button" className="gui-btn gui-btn-primary" onClick={closeImport}>
										{t("settings.secretsImportFinish")}
									</button>
								) : (
									<button type="submit" className="gui-btn gui-btn-primary" disabled={busy}>
										{busy ? t("settings.secretsSaving") : t("settings.secretsImportSubmit")}
									</button>
								)}
							</div>
						</div>
					</form>
				) : grantForm ? (
					<form
						className="gui-agent-card gui-secret-form"
						data-secret-grant-form={grantForm.entry.name}
						aria-busy={grantBusy}
						onSubmit={event => {
							event.preventDefault();
							void saveGrant();
						}}
						onKeyDown={event => {
							if (event.key !== "Escape" || grantBusy) return;
							event.preventDefault();
							event.stopPropagation();
							setGrantForm(null);
						}}
					>
						<div className="gui-secret-form-head">
							<span className="gui-secret-form-title">
								{t("settings.secretsMcpTitle", { name: grantForm.entry.name })}
							</span>
						</div>
						{grantForm.servers.length === 0 ? (
							<p className="gui-note">{t("settings.secretsMcpNoServers")}</p>
						) : (
							<ul className="gui-secret-grant-list">
								{grantForm.servers.map(server => (
									<li key={server.name}>
										<label className="gui-secret-grant-row" data-mcp-server={server.name}>
											<input
												type="checkbox"
												checked={grantForm.checked.includes(server.name)}
												disabled={grantBusy}
												onChange={event => toggleGrant(server.name, event.target.checked)}
											/>
											<span className="gui-secret-grant-name">{server.name}</span>
											<span className="gui-secret-grant-target" title={server.target}>
												{server.target}
											</span>
										</label>
									</li>
								))}
							</ul>
						)}
						<div className="gui-secret-form-foot">
							<span className="gui-settings-field-hint">{t("settings.secretsMcpHint")}</span>
							<div className="gui-secret-form-actions">
								<button
									type="button"
									className="gui-btn"
									onClick={() => setGrantForm(null)}
									disabled={grantBusy}
								>
									{t("settings.cancel")}
								</button>
								<button
									type="submit"
									className="gui-btn gui-btn-primary"
									disabled={grantBusy || grantForm.servers.length === 0}
								>
									{grantBusy ? t("settings.secretsSaving") : t("general.save")}
								</button>
							</div>
						</div>
						{grantError && (
							<div className="gui-secret-form-error" role="alert">
								{grantError}
							</div>
						)}
					</form>
				) : !listKnown ? null : entries.length === 0 ? (
					<div className="gui-secret-empty">
						<div className="gui-secret-empty-title">{t("settings.secretsEmptyTitle")}</div>
						<p className="gui-secret-empty-body">{t("settings.secretsEmptyBody")}</p>
					</div>
				) : visible.length === 0 ? (
					<div className="gui-secret-none">{t("settings.secretsNoMatch")}</div>
				) : (
					<ul className="gui-secret-list">
						{visible.map(entry => {
							// Login rows say where they sign in (site · username) and
							// whether a 2FA code can be typed; secret rows say how the
							// agent receives the value (env var / file). Scope, purpose
							// and last use stay as a quiet trailing meta line; the
							// servers that may read the key close it.
							const kind = entryKind(entry);
							const isProvider = entry.readOnly === true && entry.source !== undefined;
							const login = kind === "login" ? entry.login : undefined;
							const card = kind === "card" ? entry.card : undefined;
							const contact = kind === "contact" ? entry.contact : undefined;
							const botsValue = entryBots(entry);
							const botsText = botsSummary(botsValue);
							const alsoOn = loginAlsoOn(login);
							const extraFields = loginExtraFields(login);
							const grantedTo = isProvider
								? []
								: grants.filter(grant => grant.keys.includes(entry.name)).map(grant => grant.server);
							const cardMeta = card
								? [
										`${cardBrandLabel(card.brand)} •••• ${card.last4} · ${t(
											"settings.secretsCardExpiryValue",
											{
												month: String(card.expMonth).padStart(2, "0"),
												year: card.expYear,
											},
										)}`,
										card.name || null,
										card.billing ? t("settings.secretsCardBillingValue", { name: card.billing }) : null,
									]
								: [];
							const metaParts = isProvider
								? [
										entry.source?.vault
											? t("settings.secretsProviderVault", { vault: entry.source.vault })
											: null,
										entry.purpose || null,
										botsText,
										entry.readable === false ? t("settings.secretsProviderUnavailable") : null,
									]
								: kind === "login"
									? [
											login?.site || null,
											login?.username || null,
											entry.scope === "all" ? null : scopeLabel(entry.scope),
											botsText,
											entry.purpose || null,
											entry.lastUsedAt ? lastUsedText(entry) : null,
										]
									: kind === "card"
										? [
												...cardMeta,
												entry.scope === "all" ? null : scopeLabel(entry.scope),
												botsText,
												entry.purpose || null,
												entry.lastUsedAt ? lastUsedText(entry) : null,
											]
										: kind === "contact"
											? [
													contactSummary(contact) || null,
													entry.scope === "all" ? null : scopeLabel(entry.scope),
													botsText,
													entry.purpose || null,
													entry.lastUsedAt ? lastUsedText(entry) : null,
												]
											: [
													entry.delivery === "file"
														? t("settings.secretsDeliveryFile")
														: entry.delivery === "http"
															? t("settings.secretsDeliveryHttpMeta", {
																	scheme: httpSchemeName(entry.http?.scheme),
																})
															: entry.delivery === "proxy"
																? t("settings.secretsDeliveryProxy")
																: t("settings.secretsDeliveryEnv"),
													...(entry.delivery === "http" && entry.http?.origins.length
														? [entry.http.origins.join("、")]
														: []),
													entry.scope === "all" ? null : scopeLabel(entry.scope),
													botsText,
													entry.purpose || null,
													entry.lastUsedAt ? lastUsedText(entry) : null,
												];
							const meta = metaParts.filter(Boolean).join(" · ");
							// A login's extra origins and extra-field labels are facts about
							// where it fills and what it asks for; the one-line meta above
							// would ellipsize them away, so they get their own quiet line.
							const loginDetailParts: string[] = [];
							if (alsoOn.length > 0) {
								loginDetailParts.push(t("settings.secretsLoginAlsoOnLine", { origins: alsoOn.join("、") }));
							}
							if (extraFields.length > 0) {
								loginDetailParts.push(
									t("settings.secretsLoginFieldsLine", {
										fields: extraFields.map(field => field.label).join("、"),
									}),
								);
							}
							const loginDetail = loginDetailParts.join(" · ");
							const proxyRulesText =
								entry.delivery === "proxy" && entry.proxy?.rules.length
									? proxyRulesSummary(entry.proxy.rules)
									: "";
							const proxyRulesTitle =
								entry.delivery === "proxy" && entry.proxy?.rules.length
									? entry.proxy.rules.map(proxyRuleSummary).join("\n")
									: undefined;
							return (
								<li
									key={entry.name}
									className="gui-agent-card gui-secret-row"
									data-secret-name={entry.name}
									data-secret-kind={kind}
									data-secret-bots={botsValue === "all" ? "all" : botsValue.join(",")}
									data-secret-delivery={entry.delivery}
									data-secret-http={entry.delivery === "http" ? "true" : undefined}
									data-secret-http-origins={entry.http?.origins.join(",")}
									data-secret-proxy={entry.delivery === "proxy" ? "true" : undefined}
									data-secret-proxy-rules={proxyRulesText || undefined}
									data-secret-source={entry.source?.provider}
									data-secret-readonly={isProvider ? "true" : undefined}
									{...(card ? { "data-secret-brand": card.brand, "data-secret-last4": card.last4 } : {})}
								>
									<span className="gui-secret-row-icon">
										{kind === "login" ? (
											<LogIn size={13} aria-hidden="true" />
										) : kind === "card" ? (
											<CreditCard size={13} aria-hidden="true" />
										) : kind === "contact" ? (
											<User size={13} aria-hidden="true" />
										) : (
											<KeyRound size={13} aria-hidden="true" />
										)}
									</span>
									<div className="gui-secret-row-main">
										<div className="gui-secret-row-head">
											<span className="gui-secret-name">{entry.name}</span>
											{isProvider && entry.source ? (
												<>
													<span className="gui-secret-tag" data-secret-source-tag={entry.source.provider}>
														{entry.source.label}
													</span>
													<span className="gui-secret-tag" data-secret-readonly-tag="true">
														{t("settings.secretsProviderSourceReadOnly")}
													</span>
												</>
											) : null}
											{kind === "login" && login?.hasTotp ? (
												<span className="gui-secret-tag" data-secret-2fa="true">
													{t("settings.secretsLogin2fa")}
												</span>
											) : null}
											{botsValue !== "all" ? (
												<span className="gui-secret-tag" data-secret-bots-tag={botsValue.length}>
													{botsText}
												</span>
											) : null}
										</div>
										{meta !== "" && (
											<div
												className={
													entry.delivery === "http"
														? "gui-secret-row-meta-line gui-secret-row-meta-line--http"
														: "gui-secret-row-meta-line"
												}
												title={meta}
											>
												{meta}
											</div>
										)}
										{loginDetail !== "" && (
											<div className="gui-secret-row-detail" data-secret-login-detail>
												{loginDetail}
											</div>
										)}
										{proxyRulesText !== "" && (
											<div
												className="gui-secret-row-detail gui-secret-row-detail--proxy"
												data-secret-proxy-rules-line=""
												title={proxyRulesTitle}
											>
												{t("settings.secretsProxyRowRules", { rules: proxyRulesText })}
											</div>
										)}
										{grantedTo.length > 0 && (
											<div className="gui-secret-row-grants" data-secret-granted={grantedTo.join(",")}>
												{t("settings.secretsMcpGrantedTo", { servers: grantedTo.join("、") })}
											</div>
										)}
									</div>
									<div className="gui-secret-row-actions">
										{isProvider ? (
											<button
												type="button"
												className="gui-btn gui-btn-ghost"
												data-secret-action="edit"
												aria-label={`${t("settings.secretsEdit")} ${entry.name}`}
												disabled={locked || editBusy}
												onClick={() => openEdit(entry)}
											>
												{t("settings.secretsEdit")}
											</button>
										) : (
											<>
												{entry.scope !== "all" && (
													<button
														type="button"
														className="gui-btn gui-btn-ghost"
														data-secret-action="widen"
														disabled={widening === entry.name || locked}
														onClick={() => void widen(entry)}
													>
														{t("settings.secretsAllowAll")}
													</button>
												)}
												<button
													type="button"
													className="gui-btn gui-btn-ghost"
													data-secret-action="edit"
													aria-label={`${t("settings.secretsEdit")} ${entry.name}`}
													disabled={locked || editBusy}
													onClick={() => openEdit(entry)}
												>
													{t("settings.secretsEdit")}
												</button>
												<button
													type="button"
													className="gui-btn gui-btn-ghost"
													data-secret-action="mcp"
													disabled={locked || grantBusy}
													onClick={() => void openGrant(entry)}
												>
													{t("settings.secretsMcpAccess")}
												</button>
												<button
													type="button"
													className="gui-btn gui-btn-ghost"
													data-secret-action="replace"
													disabled={locked}
													onClick={() => openReplace(entry)}
												>
													{t("settings.secretsReplace")}
												</button>
												<button
													type="button"
													className="gui-btn gui-btn-ghost gui-btn-icon"
													data-secret-action="delete"
													aria-label={`${t("settings.secretsDelete")} ${entry.name}`}
													disabled={deleting === entry.name || locked}
													onClick={() => void remove(entry)}
												>
													<Trash2 size={13} aria-hidden="true" />
												</button>
											</>
										)}
									</div>
								</li>
							);
						})}
					</ul>
				)}
			</HeightMorph>

			{!bodyOpen && listKnown && proxyUses !== null && <SecretProxyUsesPanel uses={proxyUses} onRetry={reload} />}

			<p className="gui-note gui-secret-footnote">{t("settings.secretsFootnote")}</p>
		</div>
	);
}
