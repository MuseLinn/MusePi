/**
 * Stateless OIDC-to-GitHub-App Installation Token broker.
 *
 * Mirrors OpenCode's `POST /exchange_github_app_token` design using Web Crypto
 * with zero external dependencies, so the same Fetch handler runs on
 * Cloudflare Workers, Bun (`musepi github broker`), or Node.
 */

import type { webcrypto } from "node:crypto";

const GITHUB_OIDC_ISSUER = "https://token.actions.githubusercontent.com";
const GITHUB_OIDC_JWKS_URL = `${GITHUB_OIDC_ISSUER}/.well-known/jwks`;
const DEFAULT_GITHUB_API_BASE_URL = "https://api.github.com";
const DEFAULT_EXPECTED_AUDIENCE = "musepi-github-agent";
const JWKS_CACHE_TTL_MS = 5 * 60_000;

export interface GithubTokenBrokerConfig {
	appId?: string;
	privateKeyPem?: string;
	appSlug?: string;
	expectedAudience?: string;
	oidcIssuer?: string;
	jwksUrl?: string;
	githubApiBaseUrl?: string;
	fetchImpl?: typeof fetch;
}

export interface ParsedRepositoryClaim {
	owner: string;
	repo: string;
	id?: number;
}

interface JwkEntry extends webcrypto.JsonWebKey {
	kid?: string;
	alg?: string;
	kty?: string;
}

interface JwksResponse {
	keys?: JwkEntry[];
}

interface JwtHeader {
	alg?: string;
	kid?: string;
	typ?: string;
}

interface OidcJwtPayload {
	iss?: string;
	aud?: string | string[];
	exp?: number;
	nbf?: number;
	iat?: number;
	repository?: string;
	repository_id?: string | number;
}

function base64UrlEncode(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) {
		binary += String.fromCharCode(byte);
	}
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlDecode(input: string): Uint8Array<ArrayBuffer> {
	const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
	const binary = atob(padded);
	const buffer = new ArrayBuffer(binary.length);
	const bytes = new Uint8Array(buffer);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}

function encodeAsn1Length(length: number): Uint8Array {
	if (length < 0x80) return new Uint8Array([length]);
	const bytes: number[] = [];
	let remaining = length;
	while (remaining > 0) {
		bytes.unshift(remaining & 0xff);
		remaining >>= 8;
	}
	return new Uint8Array([0x80 | bytes.length, ...bytes]);
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array<ArrayBuffer> {
	const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
	const buffer = new ArrayBuffer(total);
	const out = new Uint8Array(buffer);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.length;
	}
	return out;
}

/**
 * Wraps a PKCS#1 RSAPrivateKey DER blob into a PKCS#8 PrivateKeyInfo DER envelope
 * so Web Crypto `importKey("pkcs8", ...)` accepts raw PEM keys downloaded from GitHub Apps.
 */
function wrapPkcs1InPkcs8(pkcs1Der: Uint8Array): Uint8Array<ArrayBuffer> {
	// version = 0 (INTEGER 0)
	const version = new Uint8Array([0x02, 0x01, 0x00]);
	// AlgorithmIdentifier = SEQUENCE { OID 1.2.840.113549.1.1.1 (rsaEncryption), NULL }
	const rsaOid = new Uint8Array([
		0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
	]);
	// privateKey = OCTET STRING containing PKCS#1 DER
	const octetString = concatBytes(new Uint8Array([0x04]), encodeAsn1Length(pkcs1Der.length), pkcs1Der);
	const body = concatBytes(version, rsaOid, octetString);
	return concatBytes(new Uint8Array([0x30]), encodeAsn1Length(body.length), body);
}

function decodePemToDer(pem: string): { kind: "pkcs8" | "pkcs1"; der: Uint8Array<ArrayBuffer> } {
	let normalized = pem.replace(/\\n/g, "\n").trim();
	if (
		(normalized.startsWith('"') && normalized.endsWith('"')) ||
		(normalized.startsWith("'") && normalized.endsWith("'"))
	) {
		normalized = normalized.slice(1, -1).trim();
	}
	const isPkcs1 = normalized.includes("BEGIN RSA PRIVATE KEY");
	const isPkcs8 = normalized.includes("BEGIN PRIVATE KEY");
	if (!isPkcs1 && !isPkcs8) {
		throw new Error("Unsupported private key PEM format (expected PKCS#1 RSA PRIVATE KEY or PKCS#8 PRIVATE KEY).");
	}
	const base64Body = normalized
		.replace(/-----BEGIN [A-Z ]+-----/g, "")
		.replace(/-----END [A-Z ]+-----/g, "")
		.replace(/\s+/g, "");
	const binary = atob(base64Body);
	const buffer = new ArrayBuffer(binary.length);
	const bytes = new Uint8Array(buffer);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	return { kind: isPkcs1 ? "pkcs1" : "pkcs8", der: bytes };
}

export async function createGithubAppJwt(appId: string, privateKeyPem: string, nowSeconds?: number): Promise<string> {
	const decoded = decodePemToDer(privateKeyPem);
	const pkcs8 = decoded.kind === "pkcs1" ? wrapPkcs1InPkcs8(decoded.der) : decoded.der;
	const key = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, [
		"sign",
	]);

	const now = nowSeconds ?? Math.floor(Date.now() / 1000);
	const header = base64UrlEncode(new TextEncoder().encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
	const payload = base64UrlEncode(
		new TextEncoder().encode(
			JSON.stringify({
				iat: now - 60,
				exp: now + 9 * 60,
				iss: appId,
			}),
		),
	);
	const signingInput = `${header}.${payload}`;
	const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(signingInput));
	return `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;
}

export function parseRepositoryClaim(payload: OidcJwtPayload): ParsedRepositoryClaim {
	const claim = payload.repository;
	if (typeof claim !== "string") {
		throw new Error("Repository claim is missing from OIDC token.");
	}
	const parts = claim.split("/");
	if (parts.length !== 2 || !parts[0] || !parts[1]) {
		throw new Error("Repository claim is invalid.");
	}
	// Same charset as daemon `validRepoSlug`: reject `.` / `..` and other
	// path segments before they are interpolated into GitHub API URLs.
	if (!/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(parts[0]) || !/^[A-Za-z0-9._-]+$/.test(parts[1])) {
		throw new Error("Repository claim is invalid.");
	}
	if (parts[1] === "." || parts[1] === "..") {
		throw new Error("Repository claim is invalid.");
	}
	const rawId = payload.repository_id;
	let id: number | undefined;
	if (typeof rawId === "number" && Number.isInteger(rawId) && rawId > 0) {
		id = rawId;
	} else if (typeof rawId === "string" && /^\d+$/.test(rawId)) {
		id = Number(rawId);
	}
	return { owner: parts[0], repo: parts[1], id };
}

function audienceMatches(aud: string | string[] | undefined, expected: string): boolean {
	if (typeof aud === "string") return aud === expected;
	if (Array.isArray(aud)) return aud.includes(expected);
	return false;
}

export async function verifyGithubOidcJwt(options: {
	token: string;
	jwks: JwkEntry[];
	expectedIssuer: string;
	expectedAudience: string;
	nowSeconds?: number;
}): Promise<OidcJwtPayload> {
	const segments = options.token.split(".");
	if (segments.length !== 3) {
		throw new Error("Malformed JWT.");
	}
	const [headerSeg, payloadSeg, sigSeg] = segments;
	const header = JSON.parse(new TextDecoder().decode(base64UrlDecode(headerSeg))) as JwtHeader;
	if (header.alg !== "RS256") {
		throw new Error(`Unsupported JWT algorithm "${header.alg ?? "unknown"}".`);
	}
	const payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(payloadSeg))) as OidcJwtPayload;

	const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
	if (typeof payload.exp !== "number" || now >= payload.exp) {
		throw new Error("OIDC token is expired.");
	}
	if (typeof payload.nbf === "number" && now < payload.nbf - 60) {
		throw new Error("OIDC token is not yet valid.");
	}
	if (payload.iss !== options.expectedIssuer) {
		throw new Error(`Unexpected OIDC issuer "${payload.iss ?? "missing"}".`);
	}
	if (!audienceMatches(payload.aud, options.expectedAudience)) {
		throw new Error(`Unexpected OIDC audience.`);
	}

	const candidateKeys = header.kid
		? options.jwks.filter(k => k.kid === header.kid)
		: options.jwks.filter(k => k.kty === "RSA");
	if (candidateKeys.length === 0) {
		throw new Error(`No matching JWKS key found for kid "${header.kid ?? ""}".`);
	}

	const signingInput = new TextEncoder().encode(`${headerSeg}.${payloadSeg}`);
	const signature = base64UrlDecode(sigSeg);

	let verified = false;
	for (const jwk of candidateKeys) {
		try {
			const cryptoKey = await crypto.subtle.importKey(
				"jwk",
				jwk,
				{ name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
				false,
				["verify"],
			);
			if (await crypto.subtle.verify("RSASSA-PKCS1-v1_5", cryptoKey, signature, signingInput)) {
				verified = true;
				break;
			}
		} catch {
			// Try next candidate key
		}
	}

	if (!verified) {
		throw new Error("OIDC JWT signature verification failed.");
	}
	return payload;
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json; charset=utf-8" },
	});
}

/**
 * Creates a standard Fetch API handler implementing `POST /exchange_github_app_token`
 * and `GET /health`. Compatible with Cloudflare Workers and `Bun.serve()`.
 */
export function createGithubTokenBrokerHandler(
	config: GithubTokenBrokerConfig,
): (request: Request) => Promise<Response> {
	const fetchFn = config.fetchImpl ?? fetch;
	const expectedAudience = config.expectedAudience?.trim() || DEFAULT_EXPECTED_AUDIENCE;
	const expectedIssuer = (config.oidcIssuer?.trim() || GITHUB_OIDC_ISSUER).replace(/\/+$/, "");
	const jwksUrl = config.jwksUrl?.trim() || GITHUB_OIDC_JWKS_URL;
	const apiBaseUrl = (config.githubApiBaseUrl?.trim() || DEFAULT_GITHUB_API_BASE_URL).replace(/\/+$/, "");
	const appSlug = config.appSlug?.trim() || "musepibot";

	let cachedJwks: { fetchedAt: number; keys: JwkEntry[] } | undefined;

	async function loadJwks(forceRefresh = false): Promise<JwkEntry[]> {
		if (!forceRefresh && cachedJwks && Date.now() - cachedJwks.fetchedAt < JWKS_CACHE_TTL_MS) {
			return cachedJwks.keys;
		}
		const res = await fetchFn(jwksUrl, { headers: { Accept: "application/json" } });
		if (!res.ok) {
			throw new Error(`Failed to fetch OIDC JWKS (HTTP ${res.status})`);
		}
		const body = (await res.json()) as JwksResponse;
		const keys = Array.isArray(body.keys) ? body.keys : [];
		cachedJwks = { fetchedAt: Date.now(), keys };
		return keys;
	}

	return async (request: Request): Promise<Response> => {
		const url = new URL(request.url);
		if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/health")) {
			return jsonResponse({
				status: "ok",
				configured: Boolean(config.appId && config.privateKeyPem),
				audience: expectedAudience,
			});
		}

		if (request.method !== "POST" || url.pathname !== "/exchange_github_app_token") {
			return jsonResponse({ error: "Not Found" }, 404);
		}

		if (!config.appId || !config.privateKeyPem) {
			return jsonResponse(
				{ error: "GitHub App not configured (missing GITHUB_APP_ID or GITHUB_APP_PRIVATE_KEY)" },
				503,
			);
		}

		const authHeader = request.headers.get("Authorization");
		const oidcToken = authHeader?.startsWith("Bearer ") ? authHeader.slice("Bearer ".length).trim() : "";
		if (!oidcToken) {
			return jsonResponse({ error: "Authorization header is required" }, 401);
		}

		let repository: ParsedRepositoryClaim;
		try {
			let jwks = await loadJwks(false);
			let payload: OidcJwtPayload;
			try {
				payload = await verifyGithubOidcJwt({
					token: oidcToken,
					jwks,
					expectedIssuer,
					expectedAudience,
				});
			} catch {
				// Retry once with refreshed JWKS in case GitHub rotated signing keys.
				jwks = await loadJwks(true);
				payload = await verifyGithubOidcJwt({
					token: oidcToken,
					jwks,
					expectedIssuer,
					expectedAudience,
				});
			}
			repository = parseRepositoryClaim(payload);
		} catch {
			return jsonResponse({ error: "Invalid or expired OIDC token" }, 403);
		}

		let stage = "create_app_jwt";
		try {
			const appJwt = await createGithubAppJwt(config.appId, config.privateKeyPem);
			stage = "lookup_installation";
			const installRes = await fetchFn(`${apiBaseUrl}/repos/${repository.owner}/${repository.repo}/installation`, {
				headers: {
					Authorization: `Bearer ${appJwt}`,
					Accept: "application/vnd.github+json",
					"X-GitHub-Api-Version": "2022-11-28",
					"User-Agent": "musepi-github-broker",
				},
			});
			if (installRes.status === 404) {
				return jsonResponse(
					{
						error: `The MusePi GitHub App is not installed on ${repository.owner}/${repository.repo}. Install it at https://github.com/apps/${appSlug}`,
					},
					404,
				);
			}
			if (!installRes.ok) {
				return jsonResponse(
					{ error: `Failed to look up GitHub App installation (HTTP ${installRes.status})` },
					502,
				);
			}
			const installation = (await installRes.json()) as { id?: number };
			if (!installation.id) {
				return jsonResponse({ error: "GitHub App installation response missing id" }, 502);
			}

			stage = "mint_token";
			const scopeBody = repository.id ? { repository_ids: [repository.id] } : { repositories: [repository.repo] };
			const tokenRes = await fetchFn(`${apiBaseUrl}/app/installations/${installation.id}/access_tokens`, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${appJwt}`,
					Accept: "application/vnd.github+json",
					"Content-Type": "application/json",
					"X-GitHub-Api-Version": "2022-11-28",
					"User-Agent": "musepi-github-broker",
				},
				body: JSON.stringify(scopeBody),
			});
			if (!tokenRes.ok) {
				return jsonResponse(
					{ error: `Failed to mint GitHub App installation token (HTTP ${tokenRes.status})` },
					502,
				);
			}
			const minted = (await tokenRes.json()) as { token?: string; expires_at?: string };
			if (!minted.token) {
				return jsonResponse({ error: "GitHub installation token response missing token" }, 502);
			}
			return jsonResponse({ token: minted.token, expires_at: minted.expires_at });
		} catch (err) {
			const errorName = err instanceof Error ? err.name : "UnknownError";
			return jsonResponse(
				{
					error: `Failed to exchange GitHub App token for ${repository.owner}/${repository.repo}`,
					stage,
					reason: errorName,
				},
				502,
			);
		}
	};
}

export interface StartGithubBrokerServerOptions extends GithubTokenBrokerConfig {
	hostname?: string;
	port?: number;
}

export function startGithubTokenBrokerServer(options: StartGithubBrokerServerOptions): {
	url: string;
	stop: () => void;
} {
	const handler = createGithubTokenBrokerHandler(options);
	const server = Bun.serve({
		hostname: options.hostname ?? "0.0.0.0",
		port: options.port ?? 8787,
		fetch: handler,
	});
	return {
		url: `http://${server.hostname}:${server.port}`,
		stop: () => server.stop(),
	};
}
