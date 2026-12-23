import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

let tmpDir = "";
let feedLatestVersion = "0.8.4";
const fetchCalls: string[] = [];

const fakeAutoUpdater = {
	autoDownload: false,
	autoInstallOnAppQuit: false,
	channel: "latest",
	setFeedURL: () => {},
	on: () => fakeAutoUpdater,
	removeListener: () => fakeAutoUpdater,
	checkForUpdates: async () => ({ updateInfo: { version: feedLatestVersion } }),
};

mock.module("electron", () => ({
	app: {
		getVersion: () => "0.8.4",
		getPath: () => tmpDir,
	},
	BrowserWindow: { getAllWindows: () => [] },
	session: { defaultSession: {} },
	shell: { openPath: async () => "" },
}));

mock.module("electron-updater", () => ({
	autoUpdater: fakeAutoUpdater,
}));

describe("updater manifest cache", () => {
	const originalFetch = globalThis.fetch;

	beforeEach(() => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-updater-test-"));
		fetchCalls.length = 0;
		feedLatestVersion = "0.8.4";
	});

	afterEach(() => {
		globalThis.fetch = originalFetch;
		fs.rmSync(tmpDir, { recursive: true, force: true });
	});

	test("invalidates cached stable notes when switching to beta and rejects mismatched version notes", async () => {
		const updater = await import("../electron/updater.cjs");
		updater.clearManifestCache();

		globalThis.fetch = (async (input: string | URL | Request) => {
			const url = String(input);
			fetchCalls.push(url);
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
		}) as unknown as typeof fetch;

		updater.setChannel("stable");
		const stableRes = await updater.checkForUpdates();
		expect(stableRes.notes).toContain("0.8.4");

		// Switch to beta: cache must be cleared and beta manifest fetched.
		feedLatestVersion = "0.8.5-beta.2";
		updater.setChannel("beta");
		const betaRes = await updater.checkForUpdates();
		expect(betaRes.latest).toBe("0.8.5-beta.2");
		expect(betaRes.notes).toContain("0.8.5-beta.2");
		expect(betaRes.notes).not.toContain("0.8.4");

		// If the manifest version still disagrees with the feed version, drop stale notes.
		feedLatestVersion = "0.8.5-beta.3";
		const mismatchRes = await updater.checkForUpdates();
		expect(mismatchRes.latest).toBe("0.8.5-beta.3");
		expect(mismatchRes.notes).toBeNull();
	});
});
