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
import { SearchField, Segmented, t } from "@musepi/client-core";
import { formatWhen } from "@musepi/client-core/src/lib/format";
import { tapFeedback } from "@musepi/client-core/src/lib/haptic";
import { useConfirm } from "@musepi/client-core/src/lib/prompt-dialog";
import { HeightMorph } from "@musepi/client-ui-primitives";
import { CreditCard, KeyRound, Lock, LogIn, Plus, RefreshCw, Trash2, User } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useState } from "react";
import { proxyFieldErrorSummary } from "./ProxyFields";
import { SecretProxyUsesPanel } from "./ProxyUsesPanel";
import {
	emptyProxyFieldDraft,
	proxyFieldDraftFromView,
	proxyRuleSummary,
	proxyRulesSummary,
	proxyUsesFromPayload,
	type SecretProxyConfig,
	type SecretProxyUse,
	validateProxyDraft,
} from "./proxy";
import { requestProxyUses } from "./proxy-wiring";
import {
	SecretCardForm,
	SecretContactForm,
	SecretEditPanel,
	SecretForm,
	SecretLoginForm,
	WarningLine,
} from "./secret-forms";
import {
	type BotOption,
	type CardFormState,
	CONTACT_FIELD_KEYS,
	CONTACT_FIELD_MAX,
	type ContactFormState,
	cardBrandLabel,
	contactSummary,
	type EditFormState,
	emptyContactFields,
	entryBots,
	entryKind,
	errorText,
	filterOptions,
	type GrantFormState,
	httpSchemeName,
	type KindFilter,
	type LoginFormState,
	lastUsedText,
	lockedReasonText,
	loginAlsoOn,
	loginExtraFields,
	luhnValid,
	type McpGrant,
	type McpServerOption,
	MIN_PASSPHRASE_LENGTH,
	MIN_SECRET_VALUE_LENGTH,
	normalizeAlsoOnInput,
	PROVIDER_KINDS,
	type ProtectionMode,
	type ProtectionState,
	type ProviderFormState,
	parseHttpOrigins,
	providerFallbackLabel,
	providerStatusText,
	SECRET_NAME_PATTERN,
	type SecretBots,
	type SecretEntryView,
	type SecretFormState,
	type SecretHttpConfig,
	type SecretListResult,
	type SecretProviderKind,
	type SecretProviderStatusView,
	type SecretStatusResult,
	scopeLabel,
	validateExtraRows,
} from "./secret-model";

/** The members this contribution renders with; declared here so the plugin
 *  depends on what it uses, not on the host's whole slot interface. */
interface SlotProps {
	rpc?: RpcClient | null;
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
