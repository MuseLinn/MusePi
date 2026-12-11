#!/usr/bin/env bun
/**
 * Kill any already-running MusePi Electron instance before `desktop` spawns a
 * fresh one. The dist bundle is rebuilt by `desktop` (rm -rf dist), but an
 * old window process keeps serving the previous bundle forever — with no
 * single-instance lock, `electron .` just stacks another window on top and
 * the stale one stays visible. Match only Electron binaries inside this repo
 * so unrelated apps (Kimi, etc.) are never touched.
 */
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { requestGracefulQuit, waitForPidsExit } from "./graceful-quit.mjs";
import { repoElectronPids } from "./repo-electron.mjs";

/**
 * Repo daemons (`bun <repo>/packages/coding-agent/src/cli.ts serve …`) still
 * alive after the GUI sweep. The daemon is a detached process: an owned one
 * dies with its GUI's graceful quit, but an ADOPTED one (spawned by a
 * terminal, the PATH binary, or left by a crashed shell) survives every
 * relaunch — and the GUI's staleness gate cannot see code changes in dev
 * (same package version, no new RPCs to probe), so the old daemon keeps
 * serving old code indefinitely (user report: `bun run desktop` never
 * picked up daemon-side fixes). The dev loop relaunches both halves, so
 * sweep repo daemons too; packaged installs run their daemon from the app
 * bundle, never this path, and are untouched.
 */
const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");
const DAEMON_CLI = `${REPO_ROOT.replace(/\\/g, "/").toLowerCase()}/packages/coding-agent/src/cli.ts`;

function repoDaemonPids() {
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
				if (Number.isFinite(pid)) pids.push(pid);
			}
			return pids;
		}
		const out = execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" });
		for (const line of out.split("\n")) {
			const lower = line.toLowerCase();
			if (!lower.includes(DAEMON_CLI) || !lower.includes(" serve")) continue;
			const pid = Number.parseInt(line.trim().split(/\s+/)[0], 10);
			if (Number.isFinite(pid)) pids.push(pid);
		}
	} catch {
		// Enumeration failure is not fatal: the GUI attach/probe path still
		// finds (or spawns) a daemon, it just may be the adopted stale one.
	}
	return pids;
}

async function sweepRepoDaemons() {
	const targets = repoDaemonPids().filter(pid => pid !== process.pid);
	if (targets.length === 0) return;
	console.log(`relaunch: stopping stale repo daemon(s) ${targets.join(", ")}…`);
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
}

async function waitExit(pids, timeoutMs = 4000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const alive = pids.filter((pid) => repoElectronPids().includes(pid));
		if (alive.length === 0) return;
		await new Promise((r) => setTimeout(r, 150));
	}
}

const targets = repoElectronPids();
if (targets.length > 0) {
	console.log(`relaunch: asking running GUI instance(s) ${targets.join(", ")} to quit…`);
	// Graceful first: the helper routes through the single-instance lock so
	// the running instance executes its normal quit path (daemon teardown
	// included). Generous window: the owned-daemon shutdown ladder can take
	// a few seconds; stragglers (or instances predating the handler) fall
	// through to the force-kill sweep below.
	requestGracefulQuit();
	await waitForPidsExit(targets, repoElectronPids, 9000);
}
const remaining = repoElectronPids();
if (remaining.length > 0) {
	console.log(`relaunch: stopping stale GUI instance(s) ${remaining.join(", ")}…`);
	for (const pid of remaining) {
		try {
			process.kill(pid, "SIGTERM");
		} catch {
			// already gone
		}
	}
	await waitExit(remaining);
	const still = repoElectronPids();
	for (const pid of still) {
		try {
			process.kill(pid, "SIGKILL");
		} catch {
			// already gone
		}
	}
	await waitExit(still, 2000);
	console.log("relaunch: stale instance(s) stopped.");
}

// After the GUI sweep: any surviving repo daemon is an adopted/orphaned one
// running old code — the dev launch must start from current sources.
await sweepRepoDaemons();
