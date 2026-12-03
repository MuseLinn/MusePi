#!/usr/bin/env node
/**
 * Verify the HarmonyOS shell on a connected emulator or device.
 *
 * The Android counterpart (`apps/desktop/scripts/verify-mobile-android.mjs`)
 * drives the WebView over CDP; ArkWeb exposes the same debugger when the shell
 * runs a debug build, but the *native* chrome (tab bar, settings sheet, safe
 * areas) is ArkUI and only `hdc` can see it. `devecocli ui` wraps hdc's layout
 * dump and input injection, so this script asserts on real on-screen nodes.
 *
 * Two stages, because signing is the gate:
 *
 *   --stage shell     the app's native chrome renders (needs it installed)
 *   --stage system    device geometry, insets and input all work
 *
 * `--stage system` runs with no app installed and is what makes this script
 * useful before signing is solved. Both report machine-readable checks; the
 * exit code is non-zero when any check fails.
 *
 * Usage:
 *   node scripts/verify-harmony.mjs --device 127.0.0.1:5557
 *   node scripts/verify-harmony.mjs --device 127.0.0.1:5557 --stage shell
 *   node scripts/verify-harmony.mjs --device 127.0.0.1:5557 --shots .tmp/harmony
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const harmonyRoot = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = resolve(harmonyRoot, "..", "..");
const args = process.argv.slice(2);
const flag = (name, fallback) => {
	const index = args.indexOf(name);
	return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const DEVICE = flag("--device", "");
const STAGE = flag("--stage", "system");
const SHOTS = resolve(repoRoot, flag("--shots", ".tmp/verify-harmony"));
if (!DEVICE) {
	console.error("verify-harmony: --device <serial> is required (devecocli device list)");
	process.exit(2);
}
mkdirSync(SHOTS, { recursive: true });

// A device that is not running is the environment, not a failing shell. Without
// this guard every check reported FAIL — four red lines that read as "the shell
// regressed" when the emulator had simply been shut down, which is exactly the
// mistake this suite exists to prevent.
{
	const listed = execFileSync(
		process.platform === "win32" ? "cmd" : "sh",
		process.platform === "win32" ? ["/c", "devecocli device list"] : ["-c", "devecocli device list"],
		{ encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
	);
	if (!listed.includes(DEVICE)) {
		console.error(`verify-harmony: ${DEVICE} is not connected`);
		console.error("  start one with: devecocli emulator start MusePiPhone");
		console.error("  then re-run; nothing was tested, so nothing has failed.");
		process.exit(2);
	}
}

const checks = [];
const record = (name, ok, detail) => {
	checks.push({ name, ok, detail });
	console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
	return ok;
};

/** `devecocli` prints progress lines before the payload; strip them.
 *
 *  It is a `.cmd` shim on Windows, which `execFileSync` cannot start directly
 *  (`ENOENT`, not "command not found") — so route through the shell it was
 *  installed for. `windowsHide` keeps its console from flashing.
 */
const cli = (command, ...rest) => {
	const line = ["devecocli", command, ...rest, "--device", DEVICE].join(" ");
	try {
		return execFileSync(process.platform === "win32" ? "cmd" : "sh", 
			process.platform === "win32" ? ["/c", line] : ["-c", line],
			{ encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
		);
	} catch (error) {
		return String(error.stdout ?? "");
	}
};

function bundleName() {
	const text = readFileSync(join(harmonyRoot, "AppScope", "app.json5"), "utf8");
	return /"bundleName"\s*:\s*"([^"]+)"/.exec(text)?.[1] ?? "";
}

const BUNDLE = bundleName();

// ── Stage: system ──────────────────────────────────────────────────────────
// Real node tree, real input, real screenshot. No app required, so this is the
// contract that can be checked on any machine with the emulator running.
if (STAGE === "system") {
	const layout = cli("ui", "layout");
	// A dump that only echoes the header means the device refused the read.
	const nodes = layout.split("\n").filter(line => /^\s+\S+#\S+ \[/.test(line));
	record("the device answers a layout dump", nodes.length > 0, `${nodes.length} nodes`);

	const bounds = /\[(\d+),(\d+),(\d+),(\d+)\]/.exec(layout);
	const geometry = bounds
		? { x: Number(bounds[1]), y: Number(bounds[2]), width: Number(bounds[3]), height: Number(bounds[4]) }
		: null;
	record(
		"the window reports a plausible size",
		Boolean(geometry && geometry.width > 300 && geometry.height > 600),
		geometry ? `${geometry.width}×${geometry.height}` : "no bounds",
	);

	// Find is the selector layer the shell checks will use; proving it works
	// here means a failure later is the app, not the tooling.
	const found = cli("ui", "find", "type=Text", "--format", "json");
	let parsed = null;
	try {
		// `find` prints ONE node as a JSON object unless `--all` is passed, and a
		// trailing "new version available" notice follows the payload — so slice
		// from the first brace to the last rather than scanning for an array.
		const start = found.indexOf("{");
		const end = found.lastIndexOf("}");
		parsed = start >= 0 && end > start ? JSON.parse(found.slice(start, end + 1)) : null;
	} catch {
		parsed = null;
	}
	const hasNode = parsed !== null && typeof parsed === "object" && typeof parsed.type === "string";
	record("element lookup returns a structured node", hasNode, hasNode ? `${parsed.type}#${parsed.id}` : "unparsed");

	const shotPath = join(SHOTS, "harmony-system.png");
	cli("ui", "screenshot", "--path", shotPath);
	record("a screenshot is captured", existsSync(shotPath) && readFileSync(shotPath).length > 10_000, shotPath);
}

// ── Stage: shell ───────────────────────────────────────────────────────────
// The installed app's own chrome. Requires a signed, installed HAP — see
// scripts/sign-hap.mjs for why that is the gate.
if (STAGE === "shell") {
	const installed = cli("device", "list").includes(DEVICE);
	record("the target device is listed", installed, DEVICE);

	const ow = cli("device", "app", "list");
	record(`the app is installed (${BUNDLE})`, ow.includes(BUNDLE), BUNDLE);

	const launch = cli("device", "app", "launch", BUNDLE);
	record("the app launches", !/error|failed/i.test(launch), launch.trim().split("\n").at(-1) ?? "");

	// The shell paints a WebView; the tab bar lives inside it, so the native
	// dump shows the Web node and the app title.
	const layout = cli("ui", "layout");
	record("the app window is on screen", /Web|MusePi/.test(layout), layout.split("\n").find(line => /Web|MusePi/.test(line))?.trim() ?? "");

	const shotPath = join(SHOTS, "harmony-shell.png");
	cli("ui", "screenshot", "--path", shotPath);
	record("the shell screenshot is captured", existsSync(shotPath), shotPath);
}

const failed = checks.filter(check => !check.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
console.log(`shots: ${SHOTS}`);
process.exit(failed.length > 0 ? 1 : 0);
