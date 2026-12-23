import { describe, expect, test } from "bun:test";
// @ts-expect-error — untyped CJS module (electron/, outside tsconfig include)
import { createManifestCache, manifestMatchesVersion } from "../electron/update-logic.cjs";

describe("updater manifest cache", () => {
	test("keys cache by URL, invalidates on clear(), and detects version mismatches", async () => {
		let channel: "stable" | "beta" = "stable";
		const calls: string[] = [];

		const store = createManifestCache({
			getUrl: () =>
				channel === "beta"
					? "https://example.com/channel-beta/update-manifest.json"
					: "https://example.com/latest/update-manifest.json",
			fetchImpl: async (input: string | URL | Request) => {
				const url = String(input);
				calls.push(url);
				if (url.includes("channel-beta")) {
					return new Response(
						JSON.stringify({
							version: "0.8.5-beta.2",
							notes: "## [0.8.5-beta.2] Beta notes",
							url: "https://example.com/beta.dmg",
							downloads: { "win32-x64": "https://example.com/beta.exe" },
						}),
						{ status: 200 },
					);
				}
				return new Response(
					JSON.stringify({
						version: "0.8.4",
						notes: "## [0.8.4] Stable notes",
						url: "https://example.com/stable.dmg",
						downloads: { "win32-x64": "https://example.com/stable.exe" },
					}),
					{ status: 200 },
				);
			},
		});

		const firstStable = await store.load();
		expect(firstStable.version).toBe("0.8.4");
		expect(firstStable.notes).toContain("0.8.4");
		await store.load();
		expect(calls.length).toBe(1);

		// Switching channel URL bypasses stale stable cache automatically.
		channel = "beta";
		const betaMeta = await store.load();
		expect(calls.length).toBe(2);
		expect(betaMeta.version).toBe("0.8.5-beta.2");
		expect(betaMeta.notes).toContain("0.8.5-beta.2");

		// Explicit clear() forces refetch on same URL.
		store.clear();
		await store.load();
		expect(calls.length).toBe(3);

		// Version mismatch helper refuses to pair stale notes with another version.
		expect(manifestMatchesVersion(betaMeta, "0.8.5-beta.2")).toBe(true);
		expect(manifestMatchesVersion(betaMeta, "0.8.5-beta.3")).toBe(false);
		expect(manifestMatchesVersion({ version: null, notes: "notes" }, "0.8.5-beta.3")).toBe(true);
	});
});
