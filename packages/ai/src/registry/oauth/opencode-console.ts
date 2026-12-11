/**
 * OpenCode Console device authorization flow (RFC 8628) shared by the
 * `opencode-go` and `opencode-zen` providers.
 *
 * Signing in at opencode.ai/console binds the grant to one workspace (the
 * user picks it while approving the code in the browser); the returned
 * access token is a bearer for both the Console API and inference on the
 * Zen/Go endpoints. Refresh tokens are single-use and rotate on every
 * refresh, so each stored credential owns exactly one refresh chain — the
 * Go and Zen providers therefore sign in separately instead of sharing one
 * credential copy.
 */

import { USER_AGENT } from "@musepi/pi-utils";
import * as AIError from "../../error";
import type { FetchImpl } from "../../types";
import { isRecord } from "../../utils";
import { type OAuthDeviceCodePollResult, pollOAuthDeviceCodeFlow } from "./device-code";
import type { OAuthController, OAuthCredentials } from "./types";

const CONSOLE_ORIGIN = "https://opencode.ai";
const CONSOLE_URL = `${CONSOLE_ORIGIN}/console`;
const DEVICE_CODE_URL = `${CONSOLE_URL}/auth/device/code`;
const TOKEN_URL = `${CONSOLE_URL}/auth/device/token`;
const CLIENT_ID = "musepi";
const REQUEST_TIMEOUT_MS = 20_000;

// Mirrors the 5-min skew used by xai-oauth.ts — keeps every provider on the
// same conservative client-side expiry window.
const ACCESS_TOKEN_CLIENT_SKEW_MS = 5 * 60 * 1000;

interface DeviceAuthorization {
	deviceCode: string;
	userCode: string;
	verificationUrl: string;
	expiresInSeconds: number;
	intervalSeconds: number;
}

function parseTokenResponse(payload: unknown, label: string, previous?: OAuthCredentials): OAuthCredentials {
	if (!isRecord(payload)) {
		throw new AIError.OAuthError(`${label} was not a JSON object`, {
			kind: "validation",
			provider: "opencode",
		});
	}
	const accessToken = typeof payload.access_token === "string" ? payload.access_token : "";
	const refreshToken =
		typeof payload.refresh_token === "string" && payload.refresh_token.trim()
			? payload.refresh_token
			: (previous?.refresh ?? "");
	const expiresInSeconds = payload.expires_in;
	if (!accessToken) {
		throw new AIError.OAuthError(`${label} missing access_token`, {
			kind: "validation",
			provider: "opencode",
		});
	}
	if (!refreshToken) {
		throw new AIError.OAuthError(`${label} missing refresh_token`, {
			kind: "validation",
			provider: "opencode",
		});
	}
	if (typeof expiresInSeconds !== "number" || !Number.isFinite(expiresInSeconds) || expiresInSeconds <= 0) {
		throw new AIError.OAuthError(`${label} missing expires_in`, {
			kind: "validation",
			provider: "opencode",
		});
	}
	const orgId = typeof payload.org_id === "string" && payload.org_id.trim() ? payload.org_id : previous?.orgId;
	// A refresh keeps the workspace name when the org is unchanged; a changed
	// org drops it (the label then falls back to email, then the org id).
	const orgName = orgId !== undefined && previous?.orgId === orgId ? previous?.orgName : undefined;
	return {
		access: accessToken,
		refresh: refreshToken,
		expires: Date.now() + expiresInSeconds * 1000 - ACCESS_TOKEN_CLIENT_SKEW_MS,
		...(previous?.email ? { email: previous.email } : {}),
		...(previous?.accountId ? { accountId: previous.accountId } : {}),
		...(orgId === undefined ? {} : { orgId }),
		...(orgName === undefined ? {} : { orgName }),
	};
}

async function postConsoleJson(
	url: string,
	body: Record<string, string | boolean>,
	fetchImpl: FetchImpl,
	signal?: AbortSignal,
): Promise<{ response: Response; payload: unknown }> {
	const timeoutSignal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
	const response = await fetchImpl(url, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Accept: "application/json",
			"User-Agent": USER_AGENT,
		},
		body: JSON.stringify({ client_id: CLIENT_ID, ...body }),
		redirect: "error",
		signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal,
	});
	let payload: unknown;
	try {
		payload = await response.json();
	} catch {
		payload = undefined;
	}
	return { response, payload };
}

function resolveVerificationUrl(raw: unknown): string {
	if (typeof raw !== "string" || !raw.trim()) {
		throw new AIError.OAuthError("OpenCode Console device authorization missing verification URL", {
			kind: "validation",
			provider: "opencode",
		});
	}
	// Console answers with a path on its own origin; approving anywhere else
	// would sign in for another site.
	const url = URL.parse(raw, `${CONSOLE_URL}/`);
	if (!url || url.origin !== CONSOLE_ORIGIN || url.username || url.password) {
		throw new AIError.OAuthError("OpenCode Console returned an invalid verification URL", {
			kind: "validation",
			provider: "opencode",
		});
	}
	return url.href;
}

async function requestDeviceAuthorization(fetchImpl: FetchImpl, signal?: AbortSignal): Promise<DeviceAuthorization> {
	let response: Response;
	let payload: unknown;
	try {
		({ response, payload } = await postConsoleJson(DEVICE_CODE_URL, { supports_org_scope: true }, fetchImpl, signal));
	} catch (error) {
		if (signal?.aborted) throw new AIError.LoginCancelledError();
		throw new AIError.OAuthError(
			`OpenCode Console device authorization failed: ${error instanceof Error ? error.message : String(error)}`,
			{ kind: "device-auth", provider: "opencode", cause: error },
		);
	}
	if (!response.ok || !isRecord(payload)) {
		const detail =
			response.status === 429
				? "rate limited by OpenCode Console; wait a moment and retry sign-in"
				: `HTTP ${response.status}`;
		throw new AIError.OAuthError(`OpenCode Console device authorization failed: ${detail}`, {
			kind: "device-auth",
			provider: "opencode",
			status: response.status,
		});
	}
	const deviceCode = typeof payload.device_code === "string" ? payload.device_code : "";
	const userCode = typeof payload.user_code === "string" ? payload.user_code : "";
	if (!deviceCode || !userCode) {
		throw new AIError.OAuthError("OpenCode Console device authorization missing device_code/user_code", {
			kind: "validation",
			provider: "opencode",
		});
	}
	const expiresInSeconds = payload.expires_in;
	const intervalSeconds = payload.interval;
	return {
		deviceCode,
		userCode,
		verificationUrl: resolveVerificationUrl(payload.verification_uri_complete ?? payload.verification_uri),
		expiresInSeconds:
			typeof expiresInSeconds === "number" && Number.isFinite(expiresInSeconds) && expiresInSeconds > 0
				? expiresInSeconds
				: 600,
		intervalSeconds:
			typeof intervalSeconds === "number" && Number.isFinite(intervalSeconds) && intervalSeconds > 0
				? intervalSeconds
				: 5,
	};
}

async function pollDeviceToken(
	deviceCode: string,
	fetchImpl: FetchImpl,
	signal?: AbortSignal,
): Promise<OAuthDeviceCodePollResult<OAuthCredentials>> {
	let response: Response;
	let payload: unknown;
	try {
		({ response, payload } = await postConsoleJson(
			TOKEN_URL,
			{ grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: deviceCode },
			fetchImpl,
			signal,
		));
	} catch (error) {
		if (signal?.aborted) throw new AIError.LoginCancelledError();
		throw new AIError.OAuthError(
			`OpenCode Console device-code polling failed: ${error instanceof Error ? error.message : String(error)}`,
			{ kind: "polling", provider: "opencode", cause: error },
		);
	}
	if (response.ok) {
		return { status: "complete", value: parseTokenResponse(payload, "OpenCode Console token response") };
	}
	const errorCode = isRecord(payload) && typeof payload.error === "string" ? payload.error : "";
	if (errorCode === "authorization_pending") return { status: "pending" };
	if (errorCode === "slow_down") return { status: "slow_down" };
	const detail =
		isRecord(payload) && typeof payload.error_description === "string" && payload.error_description
			? payload.error_description
			: errorCode || String(response.status);
	if (errorCode === "access_denied") {
		throw new AIError.OAuthError(`OpenCode Console sign-in was denied: ${detail}`, {
			kind: "polling",
			provider: "opencode",
			status: response.status,
		});
	}
	if (errorCode === "expired_token") {
		throw new AIError.OAuthError(`OpenCode Console sign-in code expired: ${detail}`, {
			kind: "polling",
			provider: "opencode",
			status: response.status,
		});
	}
	throw new AIError.OAuthError(`OpenCode Console device-code polling failed: ${detail}`, {
		kind: "polling",
		provider: "opencode",
		status: response.status,
	});
}

interface ConsoleIdentity {
	email?: string;
	accountId?: string;
	orgs: { id: string; name: string }[];
}

/**
 * Account + workspace identity behind an access token (the official client's
 * post-exchange step): `GET /api/user` and `GET /api/orgs`. Without it the
 * credential carries only the workspace id — dedupe cannot recognise a
 * re-login of the same account, and the credential label degenerates to the
 * opaque `wrk_…` workspace id.
 */
async function fetchConsoleIdentity(
	accessToken: string,
	fetchImpl: FetchImpl,
	signal?: AbortSignal,
): Promise<ConsoleIdentity> {
	const getJson = async (url: string): Promise<unknown> => {
		const timeoutSignal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
		const response = await fetchImpl(url, {
			method: "GET",
			headers: {
				Accept: "application/json",
				Authorization: `Bearer ${accessToken}`,
				"User-Agent": USER_AGENT,
			},
			redirect: "error",
			signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal,
		});
		if (!response.ok)
			throw new AIError.OAuthError(`OpenCode Console identity request failed: ${response.status}`, {
				kind: "polling",
				provider: "opencode",
				status: response.status,
			});
		return await response.json();
	};
	const [userResult, orgsResult] = await Promise.allSettled([
		getJson(`${CONSOLE_URL}/api/user`),
		getJson(`${CONSOLE_URL}/api/orgs`),
	]);
	const user = userResult.status === "fulfilled" && isRecord(userResult.value) ? userResult.value : undefined;
	const orgsRaw = orgsResult.status === "fulfilled" && Array.isArray(orgsResult.value) ? orgsResult.value : [];
	const orgs = orgsRaw.flatMap(org =>
		isRecord(org) && typeof org.id === "string" && org.id && typeof org.name === "string" && org.name
			? [{ id: org.id, name: org.name }]
			: [],
	);
	return {
		email: typeof user?.email === "string" && user.email.trim() ? user.email : undefined,
		accountId: typeof user?.id === "string" && user.id.trim() ? user.id : undefined,
		orgs,
	};
}

/** Log in to OpenCode Console with the RFC 8628 device authorization grant. */
export async function loginOpenCodeConsole(ctrl: OAuthController): Promise<OAuthCredentials> {
	const fetchImpl = ctrl.fetch ?? fetch;
	const device = await requestDeviceAuthorization(fetchImpl, ctrl.signal);
	ctrl.onAuth?.({
		url: device.verificationUrl,
		userCode: device.userCode,
		instructions: `Open this URL, confirm the code ${device.userCode} matches, and pick the workspace to sign in to.`,
	});
	ctrl.onProgress?.("Waiting for OpenCode Console approval...");
	const credentials = await pollOAuthDeviceCodeFlow({
		poll: () => pollDeviceToken(device.deviceCode, fetchImpl, ctrl.signal),
		intervalSeconds: device.intervalSeconds,
		expiresInSeconds: device.expiresInSeconds,
		signal: ctrl.signal,
	});
	// Attach email + workspace name (the official client's post-exchange step).
	// Degraded, not fatal: a token-only credential still logs in, it just
	// dedupes/labels by workspace until a later login recovers the identity.
	const identity = await fetchConsoleIdentity(credentials.access, fetchImpl, ctrl.signal).catch(err => {
		// A cancel that lands during the identity fetch must still cancel the
		// login (nothing stored), not degrade into a token-only credential.
		if (ctrl.signal?.aborted) throw new AIError.LoginCancelledError();
		return undefined;
	});
	if (!identity) return credentials;
	const org =
		credentials.orgId !== undefined
			? identity.orgs.find(o => o.id === credentials.orgId)
			: identity.orgs.toSorted((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))[0];
	return {
		...credentials,
		...(identity.email ? { email: identity.email } : {}),
		...(identity.accountId ? { accountId: identity.accountId } : {}),
		...(org ? { orgId: org.id, orgName: org.name } : {}),
	};
}

/**
 * Refresh an OpenCode Console access token. The stored refresh token rotates
 * on every refresh; the previous one is never reusable, so callers must
 * persist the returned credentials.
 */
export async function refreshOpenCodeConsole(
	credentials: OAuthCredentials,
	fetchOverride?: FetchImpl,
): Promise<OAuthCredentials> {
	const fetchImpl = fetchOverride ?? fetch;
	if (typeof credentials.refresh !== "string" || !credentials.refresh.trim()) {
		throw new AIError.OAuthError("OpenCode Console refresh token is missing. Sign in again.", {
			kind: "validation",
			provider: "opencode",
		});
	}
	let response: Response;
	let payload: unknown;
	try {
		({ response, payload } = await postConsoleJson(
			TOKEN_URL,
			{ grant_type: "refresh_token", refresh_token: credentials.refresh },
			fetchImpl,
		));
	} catch (error) {
		throw new AIError.OAuthError(
			`OpenCode Console token refresh failed: ${error instanceof Error ? error.message : String(error)}`,
			{ kind: "token-refresh", provider: "opencode", cause: error },
		);
	}
	if (!response.ok) {
		const detail =
			isRecord(payload) && typeof payload.error_description === "string" && payload.error_description
				? payload.error_description
				: isRecord(payload) && typeof payload.error === "string" && payload.error
					? payload.error
					: `HTTP ${response.status}`;
		throw new AIError.OAuthError(`OpenCode Console token refresh failed: ${detail}. Sign in again.`, {
			kind: "token-refresh",
			provider: "opencode",
			status: response.status,
		});
	}
	return parseTokenResponse(payload, "OpenCode Console token refresh response", credentials);
}
