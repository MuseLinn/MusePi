import { describe, expect, test } from "bun:test";
// @ts-expect-error — untyped CJS module (electron/, outside tsconfig include)
import { createManifestCache, manifestMatchesVersion, selectManifestNotesForRange } from "../electron/update-logic.cjs";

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

	test("parses optional releases array and selects cumulative range notes with safe fallbacks", async () => {
		const releases = [
			{ version: "0.9.3-beta.3", date: "2027-01-03", notes: "## [0.9.3-beta.3]\n\nbeta 3" },
			{ version: "0.9.3-beta.2", date: "2027-01-02", notes: "## [0.9.3-beta.2]\n\nbeta 2" },
			{ version: "0.9.3-beta.1", date: "2027-01-01", notes: "## [0.9.3-beta.1]\n\nbeta 1" },
			{ version: "0.9.2", date: "2026-12-31", notes: "## [0.9.2]\n\nstable 0.9.2" },
			{ version: "0.9.1", date: "2026-12-30", notes: "## [0.9.1]\n\nstable 0.9.1" },
		];
		const store = createManifestCache({
			getUrl: () => "https://example.com/channel-beta/update-manifest.json",
			fetchImpl: async () =>
				new Response(
					JSON.stringify({
						version: "0.9.3-beta.3",
						notes: "## [0.9.3-beta.3]\n\nbeta 3",
						releases: [...releases, { version: "", notes: "bad" }, { version: "0.9.0" }],
					}),
					{ status: 200 },
				),
		});

		const manifest = await store.load();
		expect(manifest.releases).toHaveLength(5);

		// Multi-version jump (0.9.0 → 0.9.3-beta.3).
		expect(selectManifestNotesForRange(manifest, "0.9.0", "0.9.3-beta.3")).toBe(
			releases.map(r => r.notes).join("\n\n"),
		);
		// Multi-version jump from 0.9.0 → 0.9.3-beta.1 stops at targetVersion.
		expect(selectManifestNotesForRange(manifest, "0.9.0", "0.9.3-beta.1")).toBe(
			[releases[2]!.notes, releases[3]!.notes, releases[4]!.notes].join("\n\n"),
		);
		// Single-step jump (0.9.2 → 0.9.3-beta.1).
		expect(selectManifestNotesForRange(manifest, "0.9.2", "0.9.3-beta.1")).toBe(releases[2]!.notes);
		// Same-cycle beta jump (0.9.3-beta.1 → 0.9.3-beta.3).
		expect(selectManifestNotesForRange(manifest, "0.9.3-beta.1", "0.9.3-beta.3")).toBe(
			[releases[0]!.notes, releases[1]!.notes].join("\n\n"),
		);
		// Up-to-date or downgrade falls back to manifest.notes.
		expect(selectManifestNotesForRange(manifest, "0.9.3-beta.3", "0.9.3-beta.3")).toBe(manifest.notes);
		expect(selectManifestNotesForRange(manifest, "1.0.0", "0.9.3-beta.3")).toBe(manifest.notes);
		// Legacy manifest without releases falls back to manifest.notes.
		expect(selectManifestNotesForRange({ version: "0.9.3-beta.3", notes: "legacy" }, "0.9.0", "0.9.3-beta.3")).toBe(
			"legacy",
		);
		// Null manifest returns null.
		expect(selectManifestNotesForRange(null, "0.9.0", "0.9.3-beta.3")).toBeNull();
	});
});
