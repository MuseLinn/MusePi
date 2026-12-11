/**
 * Repo-daemon process matching + sweep, shared by relaunch-gui.mjs (full
 * dev relaunch) and dev-desktop.mjs (window stays open, daemon restarts).
 *
 * A dev daemon's command line is `bun <repo>/packages/coding-agent/src/cli.ts
 * serve …`. Matching that exact path keeps every other daemon (packaged
 * installs, PATH binaries, other checkouts) untouched.
 */
import { execFileSync } from "node:child_process";
import { lstatSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { waitForPidsExit } from "./graceful-quit.mjs";

export const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");
const DAEMON_CLI = `${REPO_ROOT.replace(/\\/g, "/").toLowerCase()}/packages/coding-agent/src/cli.ts`;

/** Does this command line belong to a daemon spawned from THIS checkout? */
export function isRepoDaemonCommandLine(commandLine) {
	const lower = commandLine.replace(/\\/g, "/").toLowerCase();
	return lower.includes(DAEMON_CLI) && lower.includes(" serve");
}

/** PIDs of repo daemons (empty when enumeration fails — never fatal). */
export function repoDaemonPids() {
	const pids = [];
	try {
		if (process.platform === "win32") {
			const needle = DAEMON_CLI.replace(/'/g, "''");
			const out = execFileSync(
				"powershell",
				[
					"-NoProfile",
					"-Command",
					`Get-CimInstance Win32_Process -Filter "Name='bun.exe'" | Where-Object { $_.CommandLine -and ($_.CommandLine -replace '\\\\','/').ToLower().Contains('${needle}') } | ForEach-Object { $_.ProcessId }`,
				],
				{ encoding: "utf8" },
			);
			for (const line of out.split(/\r?\n/)) {
				const pid = Number.parseInt(line.trim(), 10);
				if (Number.isFinite(pid) && pid !== process.pid) pids.push(pid);
			}
			return pids;
		}
		const out = execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" });
		for (const line of out.split("\n")) {
			if (!isRepoDaemonCommandLine(line)) continue;
			const pid = Number.parseInt(line.trim().split(/\s+/)[0], 10);
			if (Number.isFinite(pid) && pid !== process.pid) pids.push(pid);
		}
	} catch {
		// Enumeration failure is not fatal: callers proceed with what they have.
	}
	return pids;
}

/** Terminate repo daemons (SIGTERM ladder → SIGKILL). Returns killed PIDs. */
export async function killRepoDaemons() {
	const targets = repoDaemonPids();
	if (targets.length === 0) return [];
	console.log(`stopping stale repo daemon(s) ${targets.join(", ")}…`);
	for (const pid of targets) {
		try {
			process.kill(pid, "SIGTERM");
		} catch {}
	}
	await waitForPidsExit(targets, repoDaemonPids, 3000);
	const still = repoDaemonPids();
	for (const pid of still) {
		try {
			process.kill(pid, "SIGKILL");
		} catch {}
	}
	await waitForPidsExit(still, repoDaemonPids, 2000);
	return targets;
}

/** Source trees compiled into the daemon process (bun runs them from disk). */
const DAEMON_SOURCE_DIRS = [
	"packages/coding-agent/src",
	"packages/ai/src",
	"packages/catalog/src",
	"packages/agent/src",
	"packages/utils/src",
	"packages/wire/src",
];

function newestMtime(paths) {
	let newest = 0;
	const walk = p => {
		let st;
		try {
			st = lstatSync(p);
		} catch {
			return;
		}
		if (st.isSymbolicLink()) return;
		if (st.isDirectory()) {
			for (const entry of readdirSync(p)) {
				if (entry === "node_modules") continue;
				walk(join(p, entry));
			}
			return;
		}
		if (st.isFile() && st.mtimeMs > newest) newest = st.mtimeMs;
	};
	for (const p of paths) walk(p);
	return newest;
}

/**
 * Poll daemon source mtimes; fire `onChange` once per detected edit burst
 * (3s cooldown after each fire so a multi-file save respawns once). Returns
 * a stop function. The running GUI respawns the daemon itself when the old
 * process dies — the window never closes.
 */
export function watchDaemonSources(repoRoot, onChange, intervalMs = 1000) {
	const dirs = DAEMON_SOURCE_DIRS.map(d => join(repoRoot, d));
	let lastSeen = newestMtime(dirs);
	let cooldownUntil = 0;
	const timer = setInterval(() => {
		const now = Date.now();
		const newest = newestMtime(dirs);
		if (newest <= lastSeen) return;
		lastSeen = newest;
		if (now < cooldownUntil) return;
		cooldownUntil = now + 3000;
		onChange();
	}, intervalMs);
	timer.unref?.();
	return () => clearInterval(timer);
}
