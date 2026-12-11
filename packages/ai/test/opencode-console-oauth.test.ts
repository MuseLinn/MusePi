import { describe, expect, test, vi } from "bun:test";
import { getOAuthProviders } from "@musepi/pi-ai/oauth";
import { loginOpenCodeConsole, refreshOpenCodeConsole } from "@musepi/pi-ai/registry/oauth/opencode-console";
import type { FetchImpl } from "@musepi/pi-ai/types";

function jsonResponse(payload: unknown, status = 200): Response {
	return new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } });
}

const DEVICE_PAYLOAD = {
	device_code: "device-secret",
	user_code: "ABCD-EFGH",
	verification_uri_complete: "/console/device?user_code=ABCD-EFGH",
	expires_in: 600,
	interval: 1,
};

describe("OpenCode Console device login", () => {
	test("polls through pending to issued tokens and surfaces the device code", async () => {
		let tokenPolls = 0;
		const bodies: Record<string, unknown>[] = [];
		const fetchMock: FetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
			const url = typeof input === "string" ? input : input.toString();
			if (init?.body) bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
			if (url === "https://opencode.ai/console/auth/device/code") {
				return jsonResponse(DEVICE_PAYLOAD);
			}
			if (url === "https://opencode.ai/console/api/user") {
				return jsonResponse({ id: "user-42", email: "universe_yuan@icloud.com" });
			}
			if (url === "https://opencode.ai/console/api/orgs") {
				return jsonResponse([{ id: "org-42", name: "Default" }]);
			}
			expect(url).toBe("https://opencode.ai/console/auth/device/token");
			tokenPolls++;
			if (tokenPolls === 1) return jsonResponse({ error: "authorization_pending" }, 400);
			return jsonResponse({
				access_token: "access-1",
				refresh_token: "refresh-1",
				expires_in: 3600,
				org_id: "org-42",
			});
		});

		const authUrls: string[] = [];
		const authUserCodes: (string | undefined)[] = [];
		const instructions: string[] = [];
		const before = Date.now();
		const credentials = await loginOpenCodeConsole({
			onAuth: info => {
				authUrls.push(info.url);
				authUserCodes.push(info.userCode);
				if (info.instructions) instructions.push(info.instructions);
			},
			onPrompt: async () => "",
			fetch: fetchMock,
		});

		expect(authUrls).toEqual(["https://opencode.ai/console/device?user_code=ABCD-EFGH"]);
		// The code rides structurally so UIs can render it as a copy target.
		expect(authUserCodes).toEqual(["ABCD-EFGH"]);
		expect(instructions[0]).toContain("ABCD-EFGH");
		expect(credentials.access).toBe("access-1");
		expect(credentials.refresh).toBe("refresh-1");
		expect(credentials.orgId).toBe("org-42");
		// Identity attached from /api/user + /api/orgs (credential label + dedupe).
		expect(credentials.email).toBe("universe_yuan@icloud.com");
		expect(credentials.accountId).toBe("user-42");
		expect(credentials.orgName).toBe("Default");
		// 5-minute client skew keeps the stored expiry conservative.
		expect(credentials.expires).toBeGreaterThanOrEqual(before + 3600_000 - 300_000 - 5_000);
		expect(credentials.expires).toBeLessThanOrEqual(Date.now() + 3600_000 - 300_000 + 5_000);
		expect(bodies[0]).toEqual({ client_id: "musepi", supports_org_scope: true });
		expect(bodies[1]).toEqual({
			grant_type: "urn:ietf:params:oauth:grant-type:device_code",
			device_code: "device-secret",
			client_id: "musepi",
		});
		expect(tokenPolls).toBe(2);
	});

	test("denied device authorization fails the login", async () => {
		const fetchMock: FetchImpl = vi.fn(async (input: string | URL | Request) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url.endsWith("/auth/device/code")) return jsonResponse(DEVICE_PAYLOAD);
			return jsonResponse({ error: "access_denied" }, 400);
		});
		await expect(
			loginOpenCodeConsole({ onAuth: () => {}, onPrompt: async () => "", fetch: fetchMock }),
		).rejects.toThrow(/denied/i);
	});

	test("a verification URL off the opencode.ai origin is rejected", async () => {
		const fetchMock: FetchImpl = vi.fn(async () =>
			jsonResponse({ ...DEVICE_PAYLOAD, verification_uri_complete: "https://evil.example/phish" }),
		);
		await expect(
			loginOpenCodeConsole({ onAuth: () => {}, onPrompt: async () => "", fetch: fetchMock }),
		).rejects.toThrow(/verification URL/i);
	});

	test("refresh rotates tokens and preserves the workspace when the response omits it", async () => {
		const fetchMock: FetchImpl = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
			const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
			expect(body).toEqual({ grant_type: "refresh_token", refresh_token: "refresh-1", client_id: "musepi" });
			return jsonResponse({ access_token: "access-2", refresh_token: "refresh-2", expires_in: 3600 });
		});
		const refreshed = await refreshOpenCodeConsole(
			{ access: "access-1", refresh: "refresh-1", expires: 0, orgId: "org-42" },
			fetchMock,
		);
		expect(refreshed.access).toBe("access-2");
		expect(refreshed.refresh).toBe("refresh-2");
		expect(refreshed.orgId).toBe("org-42");
	});

	test("refresh without a refresh token asks for sign-in again", async () => {
		await expect(refreshOpenCodeConsole({ access: "access-1", refresh: "  ", expires: 0 })).rejects.toThrow(
			/sign in again/i,
		);
	});
});

describe("OpenCode provider registry wiring", () => {
	test("opencode-go and opencode-zen advertise oauth login", () => {
		const providers = getOAuthProviders();
		for (const id of ["opencode-go", "opencode-zen"]) {
			const info = providers.find(p => p.id === id);
			expect(info?.loginKind).toBe("oauth");
		}
	});
});
