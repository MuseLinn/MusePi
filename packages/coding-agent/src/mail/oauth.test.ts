import { describe, expect, test } from "bun:test";
import { buildAuthUrl, exchangeOAuthCode } from "./oauth";

describe("mail OAuth", () => {
	test("Google authorization asks for consent so a refresh token is issued", () => {
		const url = buildAuthUrl({
			provider: "google",
			clientId: "client",
			redirectUri: "http://127.0.0.1/callback",
			state: "state",
			challenge: "challenge",
		});
		expect(url).toContain("access_type=offline");
		expect(url).toContain("prompt=consent");
	});

	test("authorization-code exchange refuses a grant with no refresh token", async () => {
		await expect(
			exchangeOAuthCode(
				"google",
				{ clientId: "client", code: "code", verifier: "verifier", redirectUri: "http://127.0.0.1/callback" },
				(async () =>
					Response.json({
						access_token: "access",
						expires_in: 3600,
					})) as unknown as typeof fetch,
			),
		).rejects.toThrow("no refresh token");
	});
});
