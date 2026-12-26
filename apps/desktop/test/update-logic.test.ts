import { describe, expect, test } from "bun:test";
// update-logic.cjs lives outside tsconfig include (electron/) and has no
// types — same convention as the daemon.cjs test imports.
import {
	candidateChannelsFor,
	classifyUpdateError,
	idleRestartStep,
	isAllowedInstallerUrl,
	isMissingUpdateFeedError,
	isNetworkError,
	isNewerVersion,
	nextPollDelayMs,
	normalizeUpdateChannel,
	pickNewerReleaseCandidate,
	releaseChannelForVersion,
	releaseDownloadUrl,
	shouldAutoRestart,
	UPDATE_IDLE_SAMPLE_MS,
	UPDATE_IDLE_SAMPLES,
	UPDATE_IDLE_UNKNOWN_LIMIT,
	UPDATE_POLL_BASE_MS,
	UPDATE_POLL_JITTER,
	UPDATE_POLL_MAX_MS,
	updateFeedForVersion,
	updateInFlightCount,
	updateManifestUrlForVersion,
	updateRestartBlockers,
	// @ts-expect-error — untyped CJS module (electron/, outside tsconfig include)
} from "../electron/update-logic.cjs";

/**
 * Updater pure-logic contracts:
 *
 *  - classifyUpdateError: every raw updater failure maps to a stable
 *    semantic kind ({check|download|install} × {network|other}) — the UI
 *    copy keys off the kind, so an unstable enum would ship raw English
 *    diagnostics as the user-facing message.
 *  - nextPollDelayMs: failure ×2 backoff capped at 6h with ±20% jitter —
 *    a wrong cap or missing jitter would hammer a flapping feed forever or
 *    schedule checks at deterministic, thundering-herd times.
 */
describe("classifyUpdateError", () => {
	test("maps each operation to its base kind on a non-network error", () => {
		for (const op of ["check", "download", "install"] as const) {
			const out = classifyUpdateError(op, new Error("something exploded"));
			expect(out.kind).toBe(op);
			expect(out.message).toBe("something exploded");
		}
	});

	test("tags socket-level codes as network failures for each operation", () => {
		for (const op of ["check", "download", "install"] as const) {
			// electron-updater flattens Chromium/Node socket codes into the
			// message text (no err.code) — the classifier must read it.
			const out = classifyUpdateError(op, new Error("Request failed: ETIMEDOUT"));
			expect(out.kind).toBe(`${op}-network`);
		}
		expect(classifyUpdateError("download", new Error("getaddrinfo ENOTFOUND github.com")).kind).toBe(
			"download-network",
		);
		expect(classifyUpdateError("check", new Error("fetch failed")).kind).toBe("check-network");
	});

	test("carries the raw message as technicalDetails only for Error inputs", () => {
		const err = new Error("signature verification failed");
		const out = classifyUpdateError("install", err);
		expect(out.technicalDetails).toContain("signature verification failed");
		// A bare string failure has no stack to fold in.
		expect(classifyUpdateError("check", "404 not found").technicalDetails).toBeUndefined();
	});

	test("falls back to the check operation for an unknown op and survives junk errors", () => {
		expect(classifyUpdateError("bogus" as "check", new Error("x")).kind).toBe("check");
		expect(classifyUpdateError("check", undefined).message.length).toBeGreaterThan(0);
	});
});

describe("isNetworkError", () => {
	test("matches common socket codes and connection wording", () => {
		for (const msg of [
			"ERR_CONNECTION_RESET",
			"ECONNREFUSED 127.0.0.1:443",
			"network changed mid-download",
			"socket hang up",
			"Request timed out after 30000ms",
		]) {
			expect(isNetworkError(msg)).toBe(true);
		}
	});

	test("does not tag local validation failures as network", () => {
		expect(isNetworkError("signature verification failed")).toBe(false);
		expect(isNetworkError("")).toBe(false);
	});
});

describe("isMissingUpdateFeedError", () => {
	test("treats a 404 on the channel file as 'no feed published'", () => {
		// The exact GitHub-provider wording a missing latest.yml produces
		// (observed on 0.5.3 against the asset-less 0.6.0 release).
		expect(
			isMissingUpdateFeedError(
				new Error(
					"Cannot find latest.yml in the latest release artifacts (https://github.com/MuseLinn/MusePi/releases/download/v0.6.0/latest.yml): HttpError: 404 ",
				),
			),
		).toBe(true);
		// Generic-provider wording for a channel file that was never published.
		expect(isMissingUpdateFeedError(new Error('Cannot find channel "beta.yml" update info'))).toBe(true);
	});

	test("keeps genuine network failures and download-phase failures out of the missing-feed verdict", () => {
		// DNS failure is the user's network, not a missing release.
		expect(isMissingUpdateFeedError(new Error("getaddrinfo ENOTFOUND github.com"))).toBe(false);
		expect(isMissingUpdateFeedError(new Error("Request failed: ETIMEDOUT"))).toBe(false);
		// A 404 on the installer ASSET mid-download must stay a download error:
		// the bare status wording is intentionally not a missing-feed signal.
		expect(isMissingUpdateFeedError(new Error("Cannot download MusePi-0.6.0-setup.exe: HttpError: 404"))).toBe(false);
		expect(isMissingUpdateFeedError("Request failed with status code 404")).toBe(false);
		expect(isMissingUpdateFeedError(undefined)).toBe(false);
	});
});

describe("release channels", () => {
	test("offers only stable releases newer than the current daemon", () => {
		expect(isNewerVersion("0.6.4", "0.7.0")).toBe(false);
		expect(isNewerVersion("0.7.0", "0.6.4")).toBe(true);
		expect(isNewerVersion("0.7.0", "0.7.0")).toBe(false);
		expect(isNewerVersion("not-a-version", "0.7.0")).toBe(false);
	});

	test("orders numbered betas before their stable release", () => {
		expect(isNewerVersion("0.6.4-beta.2", "0.6.4-beta.1")).toBe(true);
		expect(isNewerVersion("0.6.4-beta.10", "0.6.4-beta.2")).toBe(true);
		expect(isNewerVersion("0.6.4-beta.1", "0.6.4-beta.2")).toBe(false);
		expect(isNewerVersion("0.6.4", "0.6.4-beta.2")).toBe(true);
		expect(isNewerVersion("0.6.4-beta.2", "0.6.4")).toBe(false);
	});

	test("routes beta feeds and manifests to channel-beta", () => {
		expect(releaseChannelForVersion("0.6.4-beta.1")).toBe("beta");
		expect(releaseChannelForVersion("0.6.3")).toBe("stable");
		expect(updateFeedForVersion("0.6.4-beta.1")).toEqual({
			provider: "generic",
			url: "https://github.com/MuseLinn/MusePi/releases/download/channel-beta",
			channel: "beta",
		});
		// Stable resolves to the packaged electron-builder feed, so runtime
		// switching back from beta has an explicit feed to restore.
		expect(updateFeedForVersion("0.6.3")).toEqual({
			provider: "github",
			owner: "MuseLinn",
			repo: "MusePi",
			channel: "latest",
		});
		expect(updateManifestUrlForVersion("0.6.4-beta.1")).toBe(
			"https://github.com/MuseLinn/MusePi/releases/download/channel-beta/update-manifest.json",
		);
		expect(updateManifestUrlForVersion("0.6.3")).toBe(
			"https://github.com/MuseLinn/MusePi/releases/latest/download/update-manifest.json",
		);
	});

	test("a requested channel moves a stable build and never moves a beta build", () => {
		expect(releaseChannelForVersion("0.6.3", "beta")).toBe("beta");
		expect(updateFeedForVersion("0.6.3", "beta")?.url).toBe(
			"https://github.com/MuseLinn/MusePi/releases/download/channel-beta",
		);
		expect(updateManifestUrlForVersion("0.6.3", "beta")).toContain("/channel-beta/");
		// A beta build is already newer than the stable line: asking for stable
		// must not point it at a feed that can only answer "no update".
		expect(releaseChannelForVersion("0.6.4-beta.1", "stable")).toBe("beta");
		expect(updateFeedForVersion("0.6.4-beta.1", "stable")?.channel).toBe("beta");
		expect(normalizeUpdateChannel("canary")).toBe("stable");
		expect(normalizeUpdateChannel(undefined)).toBe("stable");
	});
});

describe("dual-feed beta channel resolution", () => {
	test("candidateChannelsFor expands beta to both stable and beta feeds", () => {
		expect(candidateChannelsFor("beta")).toEqual(["stable", "beta"]);
		expect(candidateChannelsFor("stable")).toEqual(["stable"]);
		expect(candidateChannelsFor("canary")).toEqual(["stable"]);
		expect(candidateChannelsFor(undefined)).toEqual(["stable"]);
	});

	test("scenario 1: 0.8.6 on beta against stable=0.8.6 & beta=0.8.5-beta.5 picks stable 0.8.6 (newer: false)", () => {
		const winner = pickNewerReleaseCandidate([
			{ channel: "beta", version: "0.8.5-beta.5" },
			{ channel: "stable", version: "0.8.6" },
		]);
		expect(winner).toEqual({ channel: "stable", version: "0.8.6" });
		expect(isNewerVersion(winner.version, "0.8.6")).toBe(false);
	});

	test("scenario 2: 0.8.5-beta.5 on beta against stable=0.8.6 & beta=0.8.5-beta.5 upgrades to stable 0.8.6", () => {
		const winner = pickNewerReleaseCandidate([
			{ channel: "beta", version: "0.8.5-beta.5" },
			{ channel: "stable", version: "0.8.6" },
		]);
		expect(winner).toEqual({ channel: "stable", version: "0.8.6" });
		expect(isNewerVersion(winner.version, "0.8.5-beta.5")).toBe(true);
	});

	test("scenario 3: 0.8.6 on beta against stable=0.8.6 & beta=0.8.7-beta.1 upgrades to beta 0.8.7-beta.1", () => {
		const winner = pickNewerReleaseCandidate([
			{ channel: "stable", version: "0.8.6" },
			{ channel: "beta", version: "0.8.7-beta.1" },
		]);
		expect(winner).toEqual({ channel: "beta", version: "0.8.7-beta.1" });
		expect(isNewerVersion(winner.version, "0.8.6")).toBe(true);
	});

	test("scenario 4: 0.8.6 on stable only queries stable even when beta=0.8.7-beta.1 exists", () => {
		const feeds = {
			stable: { channel: "stable", version: "0.8.6" },
			beta: { channel: "beta", version: "0.8.7-beta.1" },
		};
		const queried = candidateChannelsFor("stable");
		expect(queried).toEqual(["stable"]);
		const winner = pickNewerReleaseCandidate(queried.map(ch => feeds[ch as "stable" | "beta"]));
		expect(winner).toEqual({ channel: "stable", version: "0.8.6" });
		expect(isNewerVersion(winner.version, "0.8.6")).toBe(false);
	});

	test("scenario 5: 0.8.6 on beta with missing beta feed falls back to stable 0.8.7", () => {
		const winner = pickNewerReleaseCandidate([
			{ channel: "beta", version: null },
			{ channel: "stable", version: "0.8.7" },
		]);
		expect(winner).toEqual({ channel: "stable", version: "0.8.7" });
		expect(isNewerVersion(winner.version, "0.8.6")).toBe(true);
	});

	test("prefers stable on an exact version tie and ignores invalid versions", () => {
		expect(
			pickNewerReleaseCandidate([
				{ channel: "beta", version: "0.8.6" },
				{ channel: "stable", version: "v0.8.6" },
			]),
		).toEqual({ channel: "stable", version: "v0.8.6" });
		expect(
			pickNewerReleaseCandidate([
				{ channel: "beta", version: "invalid" },
				null,
				{ channel: "stable", version: undefined },
			]),
		).toBeNull();
		expect(pickNewerReleaseCandidate([])).toBeNull();
	});
});

describe("release download URLs", () => {
	const releasesPage = "https://github.com/MuseLinn/MusePi/releases/latest";
	const manifest = {
		url: "https://github.com/MuseLinn/MusePi/releases/download/v0.6.4/MusePi-0.6.4-arm64.dmg",
		downloads: {
			"darwin-arm64": "https://github.com/MuseLinn/MusePi/releases/download/v0.6.4/MusePi-0.6.4-arm64.dmg",
			"win32-x64": "https://github.com/MuseLinn/MusePi/releases/download/v0.6.4/MusePi-0.6.4-setup.exe",
			"win32-arm64": "https://github.com/MuseLinn/MusePi/releases/download/v0.6.4/MusePi-0.6.4-arm64-setup.exe",
		},
	};

	test("selects the installer for the current Windows architecture", () => {
		expect(releaseDownloadUrl(manifest, "win32", "x64", releasesPage)).toBe(manifest.downloads["win32-x64"]);
		expect(releaseDownloadUrl(manifest, "win32", "arm64", releasesPage)).toBe(manifest.downloads["win32-arm64"]);
	});

	test("keeps the legacy macOS URL off other platforms", () => {
		const legacy = { url: manifest.url };
		expect(releaseDownloadUrl(legacy, "darwin", "arm64", releasesPage)).toBe(manifest.url);
		expect(releaseDownloadUrl(legacy, "win32", "x64", releasesPage)).toBe(releasesPage);
	});
});

describe("nextPollDelayMs", () => {
	const BASE = UPDATE_POLL_BASE_MS;
	const MAX = UPDATE_POLL_MAX_MS;

	test("success (0 failures) schedules the base interval, jittered ±20%", () => {
		expect(nextPollDelayMs(0, { random: () => 0 })).toBe(Math.round(BASE * (1 - UPDATE_POLL_JITTER)));
		expect(nextPollDelayMs(0, { random: () => 1 })).toBe(Math.round(BASE * (1 + UPDATE_POLL_JITTER)));
		expect(nextPollDelayMs(0, { random: () => 0.5 })).toBe(BASE);
	});

	test("consecutive failures double the delay up to the 6h cap", () => {
		const mid = (f: number): number => nextPollDelayMs(f, { random: () => 0.5 });
		expect(mid(1)).toBe(BASE * 2);
		expect(mid(2)).toBe(BASE * 4);
		// 8h would exceed the 6h cap: the delay clamps to 6h and the positive
		// jitter side clamps to the cap too (dsh schedule parity), so mid sits
		// at 0.9 × 6h.
		expect(mid(3)).toBe(Math.round(MAX * 0.9));
		expect(mid(4)).toBe(Math.round(MAX * 0.9));
		expect(mid(9)).toBe(Math.round(MAX * 0.9));
	});

	test("jitter stays inside ±20% and never exceeds the cap upward", () => {
		for (let failures = 1; failures <= 6; failures++) {
			const low = nextPollDelayMs(failures, { random: () => 0 });
			const high = nextPollDelayMs(failures, { random: () => 1 });
			const delay = Math.min(MAX, BASE * 2 ** failures);
			expect(low).toBe(Math.round(delay * (1 - UPDATE_POLL_JITTER)));
			expect(high).toBeLessThanOrEqual(MAX);
		}
	});

	test("rejects negative garbage failure counts back to the base interval", () => {
		expect(nextPollDelayMs(-3, { random: () => 0.5 })).toBe(BASE);
	});
});

/**
 * After-download idle restart (dsh `updateTasks` parity):
 *
 *  - a single idle sample must not restart the app — a turn that settles and
 *    then starts again would be interrupted;
 *  - an unanswering daemon must never be read as idle;
 *  - armed reminders block the automatic path (they would be dropped);
 *  - the manual installer path has nothing to restart into.
 */
describe("updateInFlightCount", () => {
	test("counts sessions, jobs and approvals as units of work", () => {
		expect(updateInFlightCount({ activeSessions: 1, runningJobs: 2, pendingApprovals: 1 })).toBe(4);
	});

	test("does not double-count queued messages behind a busy session", () => {
		expect(updateInFlightCount({ activeSessions: 1, queuedMessages: 3 })).toBe(1);
	});

	test("answers null when the daemon did not report a summary", () => {
		expect(updateInFlightCount("unknown") === null).toBe(true);
		expect(updateInFlightCount(null) === null).toBe(true);
	});
});

describe("updateRestartBlockers", () => {
	test("names every kind of work with a stable id", () => {
		expect(
			updateRestartBlockers({
				activeSessions: 1,
				queuedMessages: 1,
				runningJobs: 1,
				pendingApprovals: 1,
				armedSchedules: 1,
			}),
		).toEqual(["active-sessions", "queued-messages", "running-jobs", "pending-approvals", "scheduled-reminders"]);
	});

	test("is empty for an idle daemon", () => {
		expect(updateRestartBlockers({ activeSessions: 0, armedSchedules: 0 })).toEqual([]);
	});

	test("keeps an unanswered daemon unknown instead of idle", () => {
		expect(updateRestartBlockers("unknown")).toEqual(["unknown"]);
	});
});

describe("idleRestartStep", () => {
	test("waits one sample before restarting an idle app", () => {
		const first = idleRestartStep({ summary: { activeSessions: 0 } });
		expect(first).toMatchObject({ action: "wait", streak: 1, inFlight: 0, blockers: [] });
		expect(idleRestartStep({ summary: { activeSessions: 0 }, streak: first.streak }).action).toBe("restart");
	});

	test("resets the streak when work appears between samples", () => {
		const step = idleRestartStep({ summary: { activeSessions: 1 }, streak: 1 });
		expect(step).toMatchObject({ action: "wait", streak: 0, inFlight: 1, blockers: ["active-sessions"] });
	});

	test("treats a missing daemon as idle (nothing left to interrupt)", () => {
		const first = idleRestartStep({ summary: null });
		expect(first).toMatchObject({ action: "wait", streak: 1 });
		expect(idleRestartStep({ summary: null, streak: first.streak }).action).toBe("restart");
	});

	test("never restarts over an unanswering daemon and gives up after the limit", () => {
		let unknownStreak = 0;
		for (let i = 0; i < UPDATE_IDLE_UNKNOWN_LIMIT; i++) {
			const step = idleRestartStep({ summary: "unknown", unknownStreak });
			expect(step.action).toBe("wait");
			expect(step.blockers).toEqual(["unknown"]);
			unknownStreak = step.unknownStreak;
		}
		expect(idleRestartStep({ summary: "unknown", unknownStreak }).giveUp).toBe(true);
	});

	test("an armed reminder blocks the automatic restart", () => {
		const step = idleRestartStep({ summary: { armedSchedules: 1 }, streak: 1 });
		expect(step).toMatchObject({ action: "wait", streak: 0, blockers: ["scheduled-reminders"] });
	});

	test("honours a caller's sample requirement", () => {
		expect(idleRestartStep({ summary: { activeSessions: 0 }, requiredSamples: 1 }).action).toBe("restart");
	});

	test("samples often enough to stay inside a short handoff", () => {
		expect(UPDATE_IDLE_SAMPLE_MS).toBeLessThanOrEqual(5_000);
		expect(UPDATE_IDLE_SAMPLES).toBeGreaterThanOrEqual(2);
	});
});

describe("shouldAutoRestart", () => {
	const downloaded = { status: "downloaded", mode: "ota", autoRestart: true, otaCapable: true };

	test("arms only for a downloaded OTA package with the setting on", () => {
		expect(shouldAutoRestart(downloaded)).toBe(true);
	});

	test("never arms while downloading, for the manual installer, or when OTA cannot install", () => {
		expect(shouldAutoRestart({ ...downloaded, status: "downloading" })).toBe(false);
		expect(shouldAutoRestart({ ...downloaded, mode: "installer" })).toBe(false);
		expect(shouldAutoRestart({ ...downloaded, otaCapable: false })).toBe(false);
	});

	test("respects the setting being off", () => {
		expect(shouldAutoRestart({ ...downloaded, autoRestart: false })).toBe(false);
	});
});

describe("manual installer URL allowlist", () => {
	test("accepts MusePi GitHub release URLs and rejects other hosts", () => {
		expect(isAllowedInstallerUrl("https://github.com/MuseLinn/MusePi/releases/latest")).toBe(true);
		expect(isAllowedInstallerUrl("https://github.com/MuseLinn/MusePi/releases/download/v1.0.0/MusePi.dmg")).toBe(
			true,
		);
		expect(isAllowedInstallerUrl("https://evil.example/MusePi.dmg")).toBe(false);
		expect(isAllowedInstallerUrl("http://github.com/MuseLinn/MusePi/releases/latest")).toBe(false);
	});
});
