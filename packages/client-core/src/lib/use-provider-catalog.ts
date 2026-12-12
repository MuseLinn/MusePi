import type { RpcClient, StreamEvent } from "@musepi/client-core";
import { PROVIDER_LOGIN_TIMEOUT_MS, t } from "@musepi/client-core";
import { reportRequestFailure } from "@musepi/client-core/src/lib/report-request-failure";
import {
	cancelProviderLogin,
	logoutProvider,
	submitProviderLoginInput,
} from "@musepi/client-core/src/lib/rpc-commands";
import { useCallback, useEffect, useState } from "react";

/** One OAuth/CLI provider row (daemon `providers.list` → `oauth`). */
export interface ProviderInfo {
	id: string;
	name: string;
	available: boolean;
	storeCredentialsAs?: string;
	loginKind?: "oauth" | "api-key";
	loggedIn: boolean;
}

/** One API-key provider row (daemon `providers.list` → `api`). */
export interface ApiProviderInfo {
	id: string;
	name: string;
	modelCount: number;
	models: string[];
	configured: boolean;
}

export interface CustomProvider {
	name: string;
	label?: string;
	baseUrl?: string;
	api?: string;
	models: {
		id: string;
		name?: string;
		api?: string;
		supportsTools?: boolean;
		input?: string[];
		contextWindow?: number;
		maxTokens?: number;
		compactionModel?: string;
	}[];
}

/** Inline login panel state for whichever provider flow is on screen. */
export interface ProviderLoginState {
	providerId: string;
	url?: string;
	launchUrl?: string;
	/** Device-flow code to confirm in the browser, rendered as a copy chip. */
	userCode?: string;
	instructions?: string;
	message?: string;
	waitingInput?: boolean;
}

export interface ProviderCatalog {
	providers: ProviderInfo[] | null;
	apiProviders: ApiProviderInfo[];
	custom: CustomProvider[];
	loginState: ProviderLoginState | null;
	pendingLogins: string[];
	login(providerId: string): Promise<void>;
	logout(providerId: string): Promise<void>;
	submitLoginInput(value: string): Promise<void>;
	cancelLogin(): Promise<void>;
	reload(): Promise<void>;
}

/**
 * The provider catalog and its login flows — one implementation shared by every
 * surface that lists providers (the model settings page and the media page's
 * sign-in rows). Reading `providers.list` and `models.listCustom` separately is
 * deliberate: a failed custom-model read must not wipe the providers that just
 * loaded.
 */
/**
 * The shared provider-login state machine (settings page + onboarding wizard).
 *
 * One implementation because the two surfaces previously carried copies that
 * drifted: the onboarding copy dropped auth fields on progress/prompt events
 * (erasing the URL, instructions and device code mid-flow) and never learned
 * about `userCode`. Event merges here are APPEND-ONLY, like the TUI login
 * dialog: prompt/progress layers land on top of the auth state, never
 * replacing it.
 */
export function useProviderLogin({
	rpc,
	sessionId,
	onLoginSuccess,
}: {
	rpc: RpcClient | null;
	sessionId?: string | null;
	onLoginSuccess?: () => void | Promise<void>;
}): {
	loginState: ProviderLoginState | null;
	pendingLogins: string[];
	login(providerId: string): Promise<void>;
	submitLoginInput(value: string): Promise<void>;
	cancelLogin(): Promise<void>;
	/** Close the panel WITHOUT aborting the daemon flow (the flow may
	 *  already have completed daemon-side; its reply settles on its own). */
	dismissLogin(): void;
} {
	const [loginState, setLoginState] = useState<ProviderLoginState | null>(null);
	// Per-provider so a pending login only disables THAT provider's buttons.
	const [pendingLogins, setPendingLogins] = useState<string[]>([]);

	// Subscribe directly and apply each envelope in arrival order. The
	// previous shape (latest-event state + effect) lost events emitted in
	// the same batch — device flows fire auth then progress back-to-back,
	// and React kept only the last, so the dialog showed a bare progress
	// line with no URL/code (user report from the onboarding flow).
	useEffect(() => {
		if (!rpc) return;
		return rpc.addEventListener(providerEvent => {
			if (!providerEvent.kind.startsWith("provider-")) return;
			applyProviderEvent(providerEvent);
		});
	}, [rpc]);

	function applyProviderEvent(providerEvent: StreamEvent): void {
		const p = providerEvent.payload as {
			providerId?: string;
			url?: string;
			launchUrl?: string;
			userCode?: string;
			instructions?: string;
			message?: string;
			placeholder?: string;
		};
		if (providerEvent.kind === "provider-auth") {
			setLoginState({
				providerId: p.providerId ?? "",
				url: p.url,
				...(p.launchUrl ? { launchUrl: p.launchUrl } : {}),
				...(p.userCode ? { userCode: p.userCode } : {}),
				...(p.instructions ? { instructions: p.instructions } : {}),
				...(p.message ? { message: p.message } : {}),
			});
		} else if (providerEvent.kind === "provider-prompt") {
			setLoginState(s => ({
				providerId: p.providerId ?? s?.providerId ?? "",
				...(s?.url ? { url: s.url } : {}),
				...(s?.launchUrl ? { launchUrl: s.launchUrl } : {}),
				...(s?.userCode ? { userCode: s.userCode } : {}),
				...(s?.instructions ? { instructions: s.instructions } : {}),
				...(p.message ? { message: p.message } : {}),
				waitingInput: true,
			}));
		} else if (providerEvent.kind === "provider-progress") {
			// Preserve the auth fields: device flows emit progress right after
			// onAuth, and dropping instructions here erased the device code
			// before the user could read it.
			setLoginState(s => ({
				providerId: s?.providerId ?? "",
				...(s?.url ? { url: s.url } : {}),
				...(s?.launchUrl ? { launchUrl: s.launchUrl } : {}),
				...(s?.userCode ? { userCode: s.userCode } : {}),
				...(s?.instructions ? { instructions: s.instructions } : {}),
				...(p.message ? { message: p.message } : {}),
				...(s?.waitingInput ? { waitingInput: true } : {}),
			}));
		}
	}

	const login = async (providerId: string): Promise<void> => {
		// `providers.login` only needs providerId — a session is NOT required.
		// The old `!sessionId` guard silently swallowed clicks from the settings
		// page opened without an active session.
		if (!rpc) return;
		setPendingLogins(p => (p.includes(providerId) ? p : [...p, providerId]));
		setLoginState({ providerId });
		try {
			const result = await rpc.request<{ ok: boolean }>(
				"providers.login",
				{ sessionId: sessionId ?? undefined, providerId },
				{ timeoutMs: PROVIDER_LOGIN_TIMEOUT_MS },
			);
			if (result?.ok) {
				// Only clear the panel if THIS provider's flow still holds it.
				setLoginState(s => (s?.providerId === providerId ? null : s));
				await onLoginSuccess?.();
			}
		} catch (err) {
			// Keep the auth URL/instructions on screen so the user can still open
			// the link or cancel — the daemon flow may still be running.
			setLoginState(s =>
				s?.providerId === providerId ? { ...s, message: err instanceof Error ? err.message : String(err) } : s,
			);
		} finally {
			setPendingLogins(p => p.filter(x => x !== providerId));
		}
	};

	const submitLoginInput = async (value: string): Promise<void> => {
		if (!rpc || !loginState) return;
		try {
			await submitProviderLoginInput(rpc, loginState.providerId, value);
			setLoginState(s => (s ? { ...s, waitingInput: false } : s));
		} catch (err) {
			// Keep the input open and say why it did not take — an unanswered
			// prompt looked like a dead button.
			const message = err instanceof Error ? err.message : String(err);
			setLoginState(s => (s ? { ...s, message } : s));
		}
	};

	const cancelLogin = async (): Promise<void> => {
		if (!rpc || !loginState) return;
		try {
			await cancelProviderLogin(rpc, loginState.providerId);
		} catch (err) {
			// The dialog closes either way; a failed abort would otherwise leave
			// the daemon flow running with no trace.
			console.warn("[gui] providers.loginCancel failed", err);
		}
		setLoginState(null);
		// `loginCancel` aborts the daemon flow, which settles the login RPC —
		// but the reply can race the dialog close. Clear the pending flag HERE as
		// well: a stuck flag left the provider's buttons disabled for the full
		// 5-minute timeout.
		const id = loginState.providerId;
		setPendingLogins(p => p.filter(x => x !== id));
	};

	const dismissLogin = (): void => {
		setLoginState(null);
	};

	return { loginState, pendingLogins, login, submitLoginInput, cancelLogin, dismissLogin };
}

export function useProviderCatalog({
	rpc,
	sessionId,
}: {
	rpc: RpcClient | null;
	sessionId: string | null;
	/**
	 * @deprecated Login envelopes are consumed by useProviderLogin's own
	 * subscription now; kept in the type so existing callers compile.
	 */
	providerEvent?: StreamEvent | null;
}): ProviderCatalog {
	const [providers, setProviders] = useState<ProviderInfo[] | null>(null);
	const [apiProviders, setApiProviders] = useState<ApiProviderInfo[]>([]);
	const [custom, setCustom] = useState<CustomProvider[]>([]);
	// (login state lives in useProviderLogin, wired after loadProviders)

	const loadProviders = useCallback(async (): Promise<void> => {
		if (!rpc) return;
		try {
			const raw = (await rpc.request<unknown>("providers.list", {
				sessionId: sessionId ?? undefined,
			})) as { oauth?: unknown; api?: unknown } | ProviderInfo[] | null;
			// Pre-{oauth,api} daemons return the bare OAuth array — degrade to the
			// auth section only instead of crashing the page.
			if (Array.isArray(raw)) {
				setProviders(raw as ProviderInfo[]);
				setApiProviders([]);
			} else {
				setProviders(Array.isArray(raw?.oauth) ? (raw.oauth as ProviderInfo[]) : []);
				setApiProviders(Array.isArray(raw?.api) ? (raw.api as ApiProviderInfo[]) : []);
			}
		} catch (err) {
			// An empty list is the honest fallback for "the read failed", but
			// without this trace it is indistinguishable from "nothing is
			// configured" — the login/logout entry points then look deleted.
			console.error("[gui] providers.list failed", err);
			setProviders([]);
		}
		try {
			const cfg = await rpc.request<{
				providers?: Record<
					string,
					{
						label?: string;
						baseUrl?: string;
						api?: string;
						models?: {
							id: string;
							name?: string;
							api?: string;
							supportsTools?: boolean;
							input?: string[];
							contextWindow?: number;
							maxTokens?: number;
							compactionModel?: string;
						}[];
					}
				>;
			}>("models.listCustom", { sessionId: sessionId ?? undefined });
			setCustom(
				Object.entries(cfg?.providers ?? {}).map(([name, v]) => ({
					name,
					...(v?.label ? { label: v.label } : {}),
					...(v?.baseUrl ? { baseUrl: v.baseUrl } : {}),
					...(v?.api ? { api: v.api } : {}),
					models: Array.isArray(v?.models) ? v.models : [],
				})),
			);
		} catch (err) {
			console.warn("[gui] models.listCustom failed", err);
		}
	}, [rpc, sessionId]);

	useEffect(() => {
		void loadProviders();
	}, [loadProviders]);

	const { loginState, pendingLogins, login, submitLoginInput, cancelLogin } = useProviderLogin({
		rpc,
		sessionId,
		onLoginSuccess: loadProviders,
	});

	const logout = async (providerId: string): Promise<void> => {
		if (!rpc) return;
		try {
			await logoutProvider(rpc, { providerId });
			await loadProviders();
		} catch (err) {
			// A failed logout used to write loginState, which renders the
			// "Login to …" panel — i.e. failure looked like a login prompt.
			reportRequestFailure(t("settings.logout"), err);
		}
	};

	return {
		providers,
		apiProviders,
		custom,
		loginState,
		pendingLogins,
		login,
		logout,
		submitLoginInput,
		cancelLogin,
		reload: loadProviders,
	};
}

/** Subscribe to the daemon's provider auth envelopes, for a surface that is
 *  mounted on its own and receives no `providerEvent` prop from a parent. */
export function useProviderEvents(rpc: RpcClient | null): StreamEvent | null {
	const [event, setEvent] = useState<StreamEvent | null>(null);
	useEffect(() => {
		if (!rpc) return;
		return rpc.addEventListener(next => {
			if (next.kind.startsWith("provider-")) setEvent(next);
		});
	}, [rpc]);
	return event;
}
