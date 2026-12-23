import { describe, expect, it } from "bun:test";
import type { webcrypto } from "node:crypto";
import {
	createGithubAppJwt,
	createGithubTokenBrokerHandler,
	parseRepositoryClaim,
	revokeGithubAppToken,
} from "../../src/github";

function toBase64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const b of bytes) binary += String.fromCharCode(b);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function generateRsaFixtures(): Promise<{
	oidcPrivateKey: CryptoKey;
	oidcPublicJwk: webcrypto.JsonWebKey & { kid: string; alg: string; use: string };
	appPrivatePem: string;
	appPublicKey: CryptoKey;
}> {
	const oidcPair = await crypto.subtle.generateKey(
		{
			name: "RSASSA-PKCS1-v1_5",
			modulusLength: 2048,
			publicExponent: new Uint8Array([1, 0, 1]),
			hash: "SHA-256",
		},
		true,
		["sign", "verify"],
	);
	const oidcPublicJwk = {
		...(await crypto.subtle.exportKey("jwk", oidcPair.publicKey)),
		kid: "test-kid-1",
		alg: "RS256",
		use: "sig",
	};

	const appPair = await crypto.subtle.generateKey(
		{
			name: "RSASSA-PKCS1-v1_5",
			modulusLength: 2048,
			publicExponent: new Uint8Array([1, 0, 1]),
			hash: "SHA-256",
		},
		true,
		["sign", "verify"],
	);
	const pkcs8Bytes = new Uint8Array(await crypto.subtle.exportKey("pkcs8", appPair.privateKey));
	let binary = "";
	for (const b of pkcs8Bytes) binary += String.fromCharCode(b);
	const b64 =
		btoa(binary)
			.match(/.{1,64}/g)
			?.join("\n") ?? "";
	const appPrivatePem = `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----`;

	return {
		oidcPrivateKey: oidcPair.privateKey,
		oidcPublicJwk,
		appPrivatePem,
		appPublicKey: appPair.publicKey,
	};
}

async function signOidcJwt(
	privateKey: CryptoKey,
	payload: Record<string, unknown>,
	kid = "test-kid-1",
): Promise<string> {
	const header = toBase64Url(new TextEncoder().encode(JSON.stringify({ alg: "RS256", typ: "JWT", kid })));
	const body = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
	const signingInput = `${header}.${body}`;
	const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(signingInput));
	return `${signingInput}.${toBase64Url(new Uint8Array(sig))}`;
}

describe("GitHub OIDC token broker", () => {
	it("parses repository and repository_id claims accurately", () => {
		expect(parseRepositoryClaim({ repository: "MuseLinn/MusePi", repository_id: "12345" })).toEqual({
			owner: "MuseLinn",
			repo: "MusePi",
			id: 12345,
		});
		expect(() => parseRepositoryClaim({ repository: "invalid" })).toThrow();
		expect(() => parseRepositoryClaim({ repository: "MuseLinn/.." })).toThrow();
		expect(() => parseRepositoryClaim({ repository: "../etc" })).toThrow();
		expect(() => parseRepositoryClaim({ repository: "MuseLinn/foo/../../bar" })).toThrow();
	});

	it("signs a verifiable RS256 GitHub App JWT from PEM", async () => {
		const { appPrivatePem, appPublicKey } = await generateRsaFixtures();
		const jwt = await createGithubAppJwt("98765", appPrivatePem, 1_700_000_000);
		const [headerSeg, payloadSeg, sigSeg] = jwt.split(".");
		const payload = JSON.parse(atob(payloadSeg.replace(/-/g, "+").replace(/_/g, "/"))) as {
			iss: string;
			iat: number;
			exp: number;
		};
		expect(payload.iss).toBe("98765");
		expect(payload.iat).toBe(1_700_000_000 - 60);
		expect(payload.exp).toBe(1_700_000_000 + 540);

		const padded = sigSeg.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (sigSeg.length % 4)) % 4);
		const sigBin = atob(padded);
		const sigBytes = new Uint8Array(sigBin.length);
		for (let i = 0; i < sigBin.length; i++) sigBytes[i] = sigBin.charCodeAt(i);
		const ok = await crypto.subtle.verify(
			"RSASSA-PKCS1-v1_5",
			appPublicKey,
			sigBytes,
			new TextEncoder().encode(`${headerSeg}.${payloadSeg}`),
		);
		expect(ok).toBe(true);
	});

	it("exchanges a valid OIDC JWT for a single-repo scoped installation token", async () => {
		const { oidcPrivateKey, oidcPublicJwk, appPrivatePem } = await generateRsaFixtures();
		const now = Math.floor(Date.now() / 1000);
		const oidcJwt = await signOidcJwt(oidcPrivateKey, {
			iss: "http://localhost:8790",
			aud: "musepi-github-agent",
			iat: now - 10,
			exp: now + 300,
			repository: "MuseLinn/MusePi",
			repository_id: "424242",
		});

		let capturedTokenBody: string | undefined;
		const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			if (url === "http://localhost:8790/.well-known/jwks") {
				return new Response(JSON.stringify({ keys: [oidcPublicJwk] }), { status: 200 });
			}
			if (url === "http://localhost:8791/repos/MuseLinn/MusePi/installation") {
				return new Response(JSON.stringify({ id: 777 }), { status: 200 });
			}
			if (url === "http://localhost:8791/app/installations/777/access_tokens") {
				capturedTokenBody = typeof init?.body === "string" ? init.body : undefined;
				return new Response(
					JSON.stringify({ token: "ghs_scoped_installation_token", expires_at: "2026-12-22T20:00:00Z" }),
					{ status: 201 },
				);
			}
			return new Response("Not Found", { status: 404 });
		}) as typeof fetch;

		const handler = createGithubTokenBrokerHandler({
			appId: "12345",
			privateKeyPem: appPrivatePem,
			oidcIssuer: "http://localhost:8790",
			jwksUrl: "http://localhost:8790/.well-known/jwks",
			githubApiBaseUrl: "http://localhost:8791",
			fetchImpl: mockFetch,
		});

		const res = await handler(
			new Request("http://localhost:8787/exchange_github_app_token", {
				method: "POST",
				headers: { Authorization: `Bearer ${oidcJwt}` },
			}),
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { token?: string };
		expect(body.token).toBe("ghs_scoped_installation_token");
		expect(capturedTokenBody).toBe(JSON.stringify({ repository_ids: [424242] }));
	});

	it("fails closed on missing auth, wrong audience, expired JWT, unconfigured app, and uninstalled repo", async () => {
		const { oidcPrivateKey, oidcPublicJwk, appPrivatePem } = await generateRsaFixtures();
		const now = Math.floor(Date.now() / 1000);

		const unconfigured = createGithubTokenBrokerHandler({});
		const r503 = await unconfigured(
			new Request("http://localhost:8787/exchange_github_app_token", { method: "POST" }),
		);
		expect(r503.status).toBe(503);

		const mockFetch = (async (input: string | URL | Request) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			if (url === "http://localhost:8790/.well-known/jwks") {
				return new Response(JSON.stringify({ keys: [oidcPublicJwk] }), { status: 200 });
			}
			if (url.endsWith("/installation")) {
				return new Response("Not Found", { status: 404 });
			}
			return new Response("Not Found", { status: 404 });
		}) as typeof fetch;

		const handler = createGithubTokenBrokerHandler({
			appId: "12345",
			privateKeyPem: appPrivatePem,
			appSlug: "musepibot",
			oidcIssuer: "http://localhost:8790",
			jwksUrl: "http://localhost:8790/.well-known/jwks",
			githubApiBaseUrl: "http://localhost:8791",
			fetchImpl: mockFetch,
		});

		// Missing Authorization header -> 401
		const r401 = await handler(new Request("http://localhost:8787/exchange_github_app_token", { method: "POST" }));
		expect(r401.status).toBe(401);

		// Wrong audience -> 403
		const wrongAudJwt = await signOidcJwt(oidcPrivateKey, {
			iss: "http://localhost:8790",
			aud: "other-app",
			exp: now + 300,
			repository: "MuseLinn/MusePi",
		});
		const r403Aud = await handler(
			new Request("http://localhost:8787/exchange_github_app_token", {
				method: "POST",
				headers: { Authorization: `Bearer ${wrongAudJwt}` },
			}),
		);
		expect(r403Aud.status).toBe(403);

		// Expired JWT -> 403
		const expiredJwt = await signOidcJwt(oidcPrivateKey, {
			iss: "http://localhost:8790",
			aud: "musepi-github-agent",
			exp: now - 10,
			repository: "MuseLinn/MusePi",
		});
		const r403Exp = await handler(
			new Request("http://localhost:8787/exchange_github_app_token", {
				method: "POST",
				headers: { Authorization: `Bearer ${expiredJwt}` },
			}),
		);
		expect(r403Exp.status).toBe(403);

		// Valid JWT but app not installed -> 404 with install URL
		const validJwt = await signOidcJwt(oidcPrivateKey, {
			iss: "http://localhost:8790",
			aud: "musepi-github-agent",
			exp: now + 300,
			repository: "MuseLinn/MusePi",
		});
		const r404 = await handler(
			new Request("http://localhost:8787/exchange_github_app_token", {
				method: "POST",
				headers: { Authorization: `Bearer ${validJwt}` },
			}),
		);
		expect(r404.status).toBe(404);
		const body404 = (await r404.json()) as { error?: string };
		expect(body404.error).toContain("musepibot");
	});

	it("revokes temporary GitHub App installation token via DELETE /installation/token", async () => {
		let capturedMethod = "";
		let capturedUrl = "";
		const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
			capturedUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			capturedMethod = init?.method ?? "GET";
			return new Response(null, { status: 204 });
		}) as typeof fetch;

		const revoked = await revokeGithubAppToken("ghs_temp", {
			apiBaseUrl: "http://localhost:8791",
			fetchImpl: mockFetch,
		});
		expect(revoked).toBe(true);
		expect(capturedMethod).toBe("DELETE");
		expect(capturedUrl).toBe("http://localhost:8791/installation/token");
	});
});
