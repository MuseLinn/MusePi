import { expect, test } from "bun:test";
import {
	changelogMatchesAppVersion,
	daemonMethodProbeParams,
	isMissingDaemonExtensionError,
	isMissingDaemonMethodError,
	missingDaemonExtensions,
	missingDaemonMethods,
	projectRuntimeVersions,
	REQUIRED_DAEMON_EXTENSIONS,
	REQUIRED_DAEMON_METHODS,
	shouldRestartDaemon,
	shouldRestartForMissingExtensions,
	shouldRestartForMissingMethods,
} from "@musepi/client-core/src/lib/daemon-version";

test("restarts when the daemon was spawned by an older GUI (musepiVersion set, stale)", () => {
	expect(shouldRestartDaemon({ version: "0.4.18", musepiVersion: "0.4.18" }, "0.4.19")).toBe(true);
});

test("does not restart when the daemon matches the GUI (GUI-spawned, current)", () => {
	expect(shouldRestartDaemon({ version: "0.4.19", musepiVersion: "0.4.19" }, "0.4.19")).toBe(false);
});

test("restarts a CLI/self-started daemon with no MUSEPI_VERSION whose binary version is stale", () => {
	// musepiVersion:null → falls back to version; 0.4.18 binary ≠ 0.4.19 GUI.
	expect(shouldRestartDaemon({ version: "0.4.18", musepiVersion: null }, "0.4.19")).toBe(true);
});

test("does not restart a current CLI/self-started daemon that reports the same version", () => {
	expect(shouldRestartDaemon({ version: "0.4.19", musepiVersion: null }, "0.4.19")).toBe(false);
});

test("skips the gate when meta is unavailable or app version is unknown", () => {
	expect(shouldRestartDaemon(null, "0.4.19")).toBe(false);
	expect(shouldRestartDaemon({ version: "0.4.18", musepiVersion: null }, null)).toBe(false);
	expect(shouldRestartDaemon(null, null)).toBe(false);
});

// ── Capability probe: the same-version stale daemon (dev / worktree case) ──
// Version equality is not proof of currency: code advances while
// package.json stays put, so a daemon from before a feature landed reports
// the SAME version as the fresh GUI. Only a capability probe catches it.

test("reports missing methods when the daemon predates them at an identical version", () => {
	// Exactly the observed failure: daemon and GUI both say 0.4.33, yet the
	// daemon has no skills.marketplace.* — version check alone misses it.
	expect(shouldRestartDaemon({ version: "0.4.33", musepiVersion: "0.4.33" }, "0.4.33")).toBe(false);
	const answered = ["skills.list", "marketplace.list", "plugins.packages"];
	expect(missingDaemonMethods(answered)).toEqual([...REQUIRED_DAEMON_METHODS]);
	expect(shouldRestartForMissingMethods(answered)).toBe(true);
});

test("reports nothing missing once every required method answers", () => {
	expect(missingDaemonMethods(REQUIRED_DAEMON_METHODS)).toEqual([]);
	expect(shouldRestartForMissingMethods([...REQUIRED_DAEMON_METHODS, "skills.list"])).toBe(false);
});

test("reports only the methods that are actually absent", () => {
	expect(missingDaemonMethods(["skills.marketplace.query"])).toEqual(
		REQUIRED_DAEMON_METHODS.filter(m => m !== "skills.marketplace.query"),
	);
});

test("treats an empty answered set as a fully stale daemon", () => {
	expect(shouldRestartForMissingMethods([])).toBe(true);
});

test("uses side-effect-free params for each capability probe", () => {
	expect(daemonMethodProbeParams("skills.marketplace.query")).toEqual({ sources: [] });
	expect(daemonMethodProbeParams("session.compaction")).toEqual({ entryId: "__capability_probe__" });
	expect(daemonMethodProbeParams("browser.managedBridge")).toEqual({});
});

test("only an explicit unknown-method error proves a capability is absent", () => {
	expect(isMissingDaemonMethodError(new Error("Unknown method: session.compaction"))).toBe(true);
	expect(isMissingDaemonMethodError(new Error("Method not found"))).toBe(true);
	expect(isMissingDaemonMethodError(new Error("sessionId required"))).toBe(false);
	expect(isMissingDaemonMethodError(new Error("request timeout: skills.marketplace.query"))).toBe(false);
});

test("restarts a same-version daemon that cannot answer for the chat view extension", () => {
	expect(shouldRestartDaemon({ version: "0.4.33", musepiVersion: "0.4.33" }, "0.4.33")).toBe(false);
	expect(missingDaemonExtensions([])).toEqual([...REQUIRED_DAEMON_EXTENSIONS]);
	expect(shouldRestartForMissingExtensions([])).toBe(true);
});

test("does not restart when every required extension answers", () => {
	expect(missingDaemonExtensions(REQUIRED_DAEMON_EXTENSIONS)).toEqual([]);
	expect(shouldRestartForMissingExtensions(REQUIRED_DAEMON_EXTENSIONS)).toBe(false);
});

test("only an explicit unknown-extension error proves an extension is absent", () => {
	expect(isMissingDaemonExtensionError(new Error("unknown extension: chat-view"))).toBe(true);
	expect(isMissingDaemonExtensionError(new Error("request timeout: extensions.raw"))).toBe(false);
	expect(isMissingDaemonExtensionError(new Error("permission denied"))).toBe(false);
});

test("a current shell with an old daemon needs a service refresh, not an app update", () => {
	expect(
		projectRuntimeVersions({
			appVersion: "0.7.0",
			meta: { version: "0.6.4", musepiVersion: "0.6.4" },
			update: { current: "0.7.0", latest: "0.7.0", newer: false },
		}),
	).toEqual({
		displayVersion: "0.7.0",
		daemonVersion: "0.6.4",
		daemonRefreshNeeded: true,
		appUpdateAvailable: false,
		latestVersion: "0.7.0",
	});
});

test("an old shell keeps the app update state independent from the daemon", () => {
	const state = projectRuntimeVersions({
		appVersion: "0.6.4",
		meta: { version: "0.7.0", musepiVersion: "0.7.0" },
		update: { current: "0.6.4", latest: "0.7.0", newer: true },
	});
	expect(state.displayVersion).toBe("0.6.4");
	expect(state.daemonRefreshNeeded).toBe(true);
	expect(state.appUpdateAvailable).toBe(true);
	expect(state.latestVersion).toBe("0.7.0");
});

test("old daemon release notes are not presented as the current shell's new features", () => {
	expect(changelogMatchesAppVersion({ latestVersion: "0.6.4" }, "0.7.0")).toBe(false);
	expect(changelogMatchesAppVersion({ latestVersion: "0.7.0" }, "0.7.0")).toBe(true);
	expect(changelogMatchesAppVersion({ latestVersion: undefined }, "0.7.0")).toBe(true);
	expect(changelogMatchesAppVersion({ latestVersion: "0.7.0" }, null)).toBe(true);
});
