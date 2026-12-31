/**
 * OAuth2 for mailboxes (Google / Microsoft), BYO-client edition.
 *
 * There is no product-registered OAuth client yet (that needs a paid
 * Google/Microsoft app registration), so the client id comes from the
 * environment (`MUSEPI_MAIL_GOOGLE_CLIENT_ID` /
 * `MUSEPI_MAIL_MICROSOFT_CLIENT_ID`) or the connect form's advanced field.
 * Everything downstream of that one string is finished plumbing: PKCE
 * loopback sign-in, code exchange, refresh-token storage in the connector
 * vault, access-token refresh before each operation, and XOAUTH2 at both
 * imapflow and nodemailer. Registering a first-party client later is a
 * one-line env/default change — no flow changes.
 *
 * Public-client rules honored here: no client_secret anywhere (PKCE
 * verifier at code exchange; refresh by client_id + refresh_token).
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { MailOAuthProvider } from "./types";

export type { MailOAuthProvider };

interface ProviderConfig {
	authUrl: string;
	tokenUrl: string;
	userinfoUrl: string;
	scopes: string;
	envClientId: string;
}

export const OAUTH_PROVIDERS: Record<MailOAuthProvider, ProviderConfig> = {
	google: {
		authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
		tokenUrl: "https://oauth2.googleapis.com/token",
		userinfoUrl: "https://openidconnect.googleapis.com/v1/userinfo",
		scopes: "openid email https://www.googleapis.com/auth/imap https://www.googleapis.com/auth/gmail.send",
		envClientId: "MUSEPI_MAIL_GOOGLE_CLIENT_ID",
	},
	microsoft: {
		authUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
		tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
		userinfoUrl: "https://graph.microsoft.com/v1.0/me",
		scopes:
			"openid email offline_access https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send",
		envClientId: "MUSEPI_MAIL_MICROSOFT_CLIENT_ID",
	},
};

export function oauthClientId(provider: MailOAuthProvider, override?: string): string {
	const fromOverride = override?.trim();
	if (fromOverride) return fromOverride;
	const fromEnv = process.env[OAUTH_PROVIDERS[provider].envClientId]?.trim();
	if (fromEnv) return fromEnv;
	throw new Error(
		`no OAuth client id for ${provider}: register a desktop OAuth client for your own Google/Microsoft project and paste its Client ID (or set ${OAUTH_PROVIDERS[provider].envClientId})`,
	);
}

function base64Url(bytes: Buffer): string {
	return bytes.toString("base64url");
}

export function pkcePair(): { verifier: string; challenge: string } {
	const verifier = base64Url(randomBytes(32));
	const challenge = base64Url(createHash("sha256").update(verifier).digest());
	return { verifier, challenge };
}

export function buildAuthUrl(input: {
	provider: MailOAuthProvider;
	clientId: string;
	redirectUri: string;
	state: string;
	challenge: string;
}): string {
	const config = OAUTH_PROVIDERS[input.provider];
	const params = new URLSearchParams({
		client_id: input.clientId,
		redirect_uri: input.redirectUri,
		response_type: "code",
		scope: config.scopes,
		state: input.state,
		code_challenge: input.challenge,
		code_challenge_method: "S256",
	});
	if (input.provider === "google") {
		params.set("access_type", "offline");
		params.set("prompt", "consent");
	}
	if (input.provider === "microsoft") params.set("response_mode", "query");
	return `${config.authUrl}?${params.toString()}`;
}

export interface OAuthTokenSet {
	accessToken: string;
	refreshToken: string;
	expiresAt: number;
}

type FetchFn = typeof fetch;

async function postToken(
	provider: MailOAuthProvider,
	body: Record<string, string>,
	fetchFn: FetchFn,
	options: { requireRefreshToken?: boolean } = {},
): Promise<OAuthTokenSet> {
	const response = await fetchFn(OAUTH_PROVIDERS[provider].tokenUrl, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams(body).toString(),
	});
	const payload = (await response.json().catch(() => ({}))) as {
		access_token?: string;
		refresh_token?: string;
		expires_in?: number;
		error?: string;
		error_description?: string;
	};
	if (!response.ok || !payload.access_token) {
		throw new Error(
			`OAuth token exchange failed: ${payload.error_description ?? payload.error ?? `HTTP ${response.status}`}`,
		);
	}
	if (options.requireRefreshToken && !payload.refresh_token) {
		throw new Error("OAuth token exchange returned no refresh token; reconnect and grant offline access");
	}
	return {
		accessToken: payload.access_token,
		refreshToken: payload.refresh_token ?? "",
		expiresAt: Date.now() + (payload.expires_in ?? 3600) * 1000,
	};
}

export function exchangeOAuthCode(
	provider: MailOAuthProvider,
	input: { clientId: string; code: string; verifier: string; redirectUri: string },
	fetchFn: FetchFn = fetch,
): Promise<OAuthTokenSet> {
	return postToken(
		provider,
		{
			grant_type: "authorization_code",
			client_id: input.clientId,
			code: input.code,
			code_verifier: input.verifier,
			redirect_uri: input.redirectUri,
		},
		fetchFn,
		{ requireRefreshToken: true },
	);
}

export function refreshOAuthToken(
	provider: MailOAuthProvider,
	input: { clientId: string; refreshToken: string },
	fetchFn: FetchFn = fetch,
): Promise<OAuthTokenSet> {
	return postToken(
		provider,
		{
			grant_type: "refresh_token",
			client_id: input.clientId,
			refresh_token: input.refreshToken,
		},
		fetchFn,
	);
}

/** The mailbox address behind an access token (userinfo `email`/`mail`). */
export async function fetchOAuthEmail(
	provider: MailOAuthProvider,
	accessToken: string,
	fetchFn: FetchFn = fetch,
): Promise<string> {
	const response = await fetchFn(OAUTH_PROVIDERS[provider].userinfoUrl, {
		headers: { Authorization: `Bearer ${accessToken}` },
	});
	const payload = (await response.json().catch(() => ({}))) as { email?: string; mail?: string };
	const address = payload.email ?? payload.mail;
	if (!response.ok || !address) throw new Error("could not read the signed-in address from the token");
	return address;
}

/**
 * One loopback sign-in attempt: listen on 127.0.0.1 (ephemeral port — the
 * redirect URI Google/Microsoft register for desktop flows accepts any
 * loopback port), hand the auth URL to the caller to open, and settle with
 * the returned code. A mismatched state or a provider error settles as a
 * rejection; a five-minute wait settles as a timeout error and closes.
 */
export interface LoopbackOAuthFlow {
	redirectUri: string;
	waitForCode(): Promise<{ code: string }>;
	close(): void;
}

export function startLoopbackOAuthFlow(timeoutMs = 5 * 60_000): Promise<LoopbackOAuthFlow & { state: string }> {
	const state = base64Url(randomBytes(16));
	return new Promise((resolveOuter, rejectOuter) => {
		let settled = false;
		const server = createServer((req, res) => {
			if (settled) return;
			const url = new URL(req.url ?? "/", "http://127.0.0.1");
			if (url.pathname !== "/callback") {
				res.writeHead(404).end();
				return;
			}
			const error = url.searchParams.get("error");
			const code = url.searchParams.get("code");
			const returnedState = url.searchParams.get("state");
			settled = true;
			clearTimeout(timer);
			server.close();
			if (error) {
				res.writeHead(400, { "Content-Type": "text/html" }).end(
					"<p>Sign-in was cancelled or failed. You can close this tab.</p>",
				);
				rejectWait(new Error(`sign-in failed: ${error}`));
				return;
			}
			if (!code || returnedState !== state) {
				res.writeHead(400, { "Content-Type": "text/html" }).end(
					"<p>Invalid sign-in response. You can close this tab.</p>",
				);
				rejectWait(new Error("sign-in response did not match this attempt"));
				return;
			}
			res.writeHead(200, { "Content-Type": "text/html" }).end(
				"<p>MusePi mailbox connected. You can close this tab.</p>",
			);
			resolveWait({ code });
		});
		let resolveWait: (value: { code: string }) => void = () => {};
		let rejectWait: (error: Error) => void = () => {};
		const waitPromise = new Promise<{ code: string }>((resolve, reject) => {
			resolveWait = resolve;
			rejectWait = reject;
		});
		// Avoid an unhandled rejection when nobody awaits after a timeout.
		waitPromise.catch(() => {});
		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			server.close();
			rejectWait(new Error("sign-in timed out waiting for the browser redirect"));
		}, timeoutMs);
		timer.unref?.();
		server.once("error", rejectOuter);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address() as AddressInfo;
			resolveOuter({
				state,
				redirectUri: `http://127.0.0.1:${address.port}/callback`,
				waitForCode: () => waitPromise,
				close: () => {
					if (settled) return;
					settled = true;
					clearTimeout(timer);
					server.close();
				},
			});
		});
	});
}
