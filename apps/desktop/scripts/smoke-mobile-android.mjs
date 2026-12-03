#!/usr/bin/env bun
/**
 * Run the Android device suite against a disposable daemon.
 *
 * The suite needs a host whose model resolves, and three things went wrong
 * repeatedly when that host was started by hand:
 *
 *  - an earlier daemon was still bound to the LAN-share port (7654), so
 *    `collab.start` failed inside a socket handler and the run died with a
 *    stack trace instead of a check;
 *  - the daemon's own timeout expired mid-run, and the next check failed with
 *    "daemon not reachable" — indistinguishable from a broken app;
 *  - the fixture directories leaked between runs, so a stale session list
 *    changed what the phone rendered.
 *
 * This owns all of that: fresh directories, free ports, a fake model that
 * answers with a known string, readiness polling instead of a sleep, and a
 * teardown that always runs.
 *
 * Usage:
 *   bun apps/desktop/scripts/smoke-mobile-android.mjs [--serial emulator-5554]
 *                                                      [--reply reply-smoke]
 *                                                      [--shots .tmp/smoke-android]
 *                                                      [--skip-device]
 */
import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const REPO_ROOT = resolve(HERE, "../../..");
const args = process.argv.slice(2);
const flag = (name, fallback) => {
	const index = args.indexOf(name);
	return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const SERIAL = flag("--serial", "emulator-5554");
/** The package the suite drives; also what the staleness check inspects. */
const APP_ID = "com.musepi.mobile";
const REPLY = flag("--reply", "reply-smoke");
const SHOTS = flag("--shots", ".tmp/smoke-android");
const MODEL_PORT = Number(flag("--model-port", "9588"));
const DAEMON_PORT = Number(flag("--daemon-port", "9361"));
const FIXTURE = resolve(REPO_ROOT, ".tmp/smoke-android-fixture");
/** Rebuild and install the app before running, so the suite tests THIS tree. */
const INSTALL = args.includes("--install");

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Port already in use means a previous run leaked; fail loud, do not guess. */
async function portOpen(port) {
	try {
		const socket = new WebSocket(`ws://127.0.0.1:${port}`);
		await new Promise((res, rej) => {
			socket.onopen = res;
			socket.onerror = () => rej(new Error("closed"));
			setTimeout(() => rej(new Error("timeout")), 1200);
		});
		socket.close();
		return true;
	} catch {
		return false;
	}
}

/**
 * Print how old the installed app is, next to the assets it would ship from.
 *
 * A warning, not a failure: re-running against an installed build is a
 * legitimate way to check something, and failing here would break that. What
 * must not happen is reading a stale screenshot as evidence about new code.
 */
/**
 * Run a preflight step, showing its output only when it fails.
 *
 * `inherit` on a gradle build buries the suite's verdict under hundreds of
 * UP-TO-DATE lines; `ignore` loses the reason a failure happened. Capturing
 * both and replaying them on a non-zero exit gives one readable run and a
 * diagnosable failure.
 */
function runQuiet(label, command) {
	console.log(label);
	const result = Bun.spawnSync(command, { cwd: REPO_ROOT, stdout: "pipe", stderr: "pipe" });
	if ((result.exitCode ?? 1) === 0) return;
	const output = `${result.stdout?.toString() ?? ""}${result.stderr?.toString() ?? ""}`.trim();
	console.error(`${label} failed (exit ${result.exitCode ?? "?"})`);
	if (output) console.error(output.split("\n").slice(-40).join("\n"));
	throw new Error(`${label} failed`);
}

function reportBundleAge() {
	const assetDir = resolve(REPO_ROOT, "apps/mobile/android/app/src/main/assets/public");
	let assetMtime = 0;
	try {
		assetMtime = statSync(assetDir).mtimeMs;
	} catch {
		// No built assets: the check has nothing to compare against.
	}
	// Compare EPOCHS, never formatted dates. `dumpsys` prints lastUpdateTime in
	// the device's own timezone (GMT on this emulator) while the host stat is
	// local, so the two strings differ by the offset and the comparison called a
	// fresh install stale. The device clock itself is accurate, so asking it for
	// the seconds since epoch and subtracting the age it reports is exact.
	const skew = (() => {
		const hostNow = Math.floor(Date.now() / 1000);
		const deviceNow = Number(
			Bun.spawnSync(["adb", "-s", SERIAL, "shell", "date", "+%s"], { stdout: "pipe", stderr: "ignore" })
				.stdout?.toString()
				.trim(),
		);
		return Number.isFinite(deviceNow) && deviceNow > 0 ? deviceNow - hostNow : 0;
	})();
	const installed = Bun.spawnSync(["adb", "-s", SERIAL, "shell", "dumpsys", "package", APP_ID], {
		stdout: "pipe",
		stderr: "ignore",
	});
	const text = installed.stdout?.toString() ?? "";
	const match = /lastUpdateTime=(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/.exec(text);
	if (match === null || assetMtime === 0) {
		console.log("smoke: could not compare the installed build with the shipped assets");
		return;
	}
	// Interpret the device-local timestamp as if it were UTC, then correct by the
	// measured skew: that removes both the timezone offset and any clock drift.
	const installedAtMs = Date.parse(match[1].replace(" ", "T") + "Z") - skew * 1000;
	const ageMinutes = Math.round((assetMtime - installedAtMs) / 60_000);
	if (assetMtime > installedAtMs + 60_000) {
		console.log(
			`smoke: WARNING the installed APK is ${ageMinutes} min older than apps/mobile/android/app/src/main/assets/public — screenshots describe the OLD build. Re-run with --install to test this tree.`,
		);
	} else {
		console.log("smoke: installed APK is at least as new as the shipped assets");
	}
}

function stopOnPort(port) {
	// Windows: find the pid listening on the port and end it. A leaked daemon
	// from an earlier run is the single most common cause of a red suite.
	const out = Bun.spawnSync(["cmd", "/c", `netstat -ano | findstr :${port}`], { stdout: "pipe" });
	const pids = new Set(
		String(out.stdout)
			.split("\n")
			.map(line => line.trim().split(/\s+/).at(-1))
			.filter(pid => pid && /^\d+$/.test(pid)),
	);
	for (const pid of pids) Bun.spawnSync(["cmd", "/c", `taskkill /PID ${pid} /F`], { stdout: "ignore", stderr: "ignore" });
	return pids.size;
}

rmSync(FIXTURE, { recursive: true, force: true });
mkdirSync(resolve(FIXTURE, "agent"), { recursive: true });
mkdirSync(resolve(FIXTURE, "daemon"), { recursive: true });

// ── Fake model: answers every completion with a fixed string ───────────────
const modelFile = resolve(FIXTURE, "fake-model.mjs");
await Bun.write(
	modelFile,
	`const TEXT = ${JSON.stringify(REPLY)};
const server = Bun.serve({
	port: ${MODEL_PORT},
	hostname: "127.0.0.1",
	async fetch(request) {
		const url = new URL(request.url);
		if (!url.pathname.endsWith("/chat/completions")) return new Response("not found", { status: 404 });
		const body = await request.json().catch(() => ({}));
		const model = body.model ?? "fake-model";
		const chunk = (delta, finish) => JSON.stringify({
			id: "fake", object: "chat.completion.chunk", created: 1, model,
			choices: [{ index: 0, delta, finish_reason: finish ?? null }],
		});
		const stream = new ReadableStream({
			start(controller) {
				const encoder = new TextEncoder();
				for (const frame of [chunk({ role: "assistant", content: TEXT }), chunk({}, "stop")]) {
					controller.enqueue(encoder.encode(\`data: \${frame}\\n\\n\`));
				}
				controller.enqueue(encoder.encode("data: [DONE]\\n\\n"));
				controller.close();
			},
		});
		return new Response(stream, { headers: { "content-type": "text/event-stream" } });
	},
});
console.log(\`fake model on \${server.port}\`);
`,
);
await Bun.write(
	resolve(FIXTURE, "agent", "models.yml"),
	`providers:
  fake:
    baseUrl: http://127.0.0.1:${MODEL_PORT}/v1
    apiKey: k
    api: openai-completions
    models:
      - id: fake-model
        name: Fake
        reasoning: false
        input: [text]
        supportsTools: true
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
        contextWindow: 128000
        maxTokens: 4096
`,
);

const children = [];
const spawn = (command, options) => {
	const child = Bun.spawn(command, { ...options, stdout: "pipe", stderr: "pipe" });
	children.push(child);
	return child;
};

let exitCode = 1;
try {
	if (await portOpen(MODEL_PORT)) {
		console.log(`smoke: freeing ${MODEL_PORT} from a previous run (${stopOnPort(MODEL_PORT)} pid)`);
		await sleep(800);
	}
	if (await portOpen(DAEMON_PORT)) {
		console.log(`smoke: freeing ${DAEMON_PORT} from a previous run (${stopOnPort(DAEMON_PORT)} pid)`);
		await sleep(800);
	}
	// The LAN share relays on its own fixed port pair. A relay left by an
	// earlier run keeps that port, so the new daemon's share silently fails to
	// bind and the phone connects to the OLD relay: the room key does not match,
	// the socket closes with code 1006, and the guest then ends on the welcome
	// timeout — a failure that looks like "the phone cannot join" and is not.
	for (const relayPort of [7654, 7655]) {
		const freed = stopOnPort(relayPort);
		if (freed > 0) {
			console.log(`smoke: freeing relay port ${relayPort} from a previous run (${freed} pid)`);
			await sleep(500);
		}
	}

	// The suite drives whatever APK is on the device. Without `--install` that
	// can be an older build, which already produced one wrong verdict: a
	// screenshot looked broken, the fix was blamed, and the emulator was simply
	// running a bundle from hours earlier. With `--install` the app is rebuilt
	// from this tree first, so the asserted behaviour and the observed pixels
	// are the same code.
	if (INSTALL) {
		// Each step is quiet unless it fails, then its whole log is printed. The
		// gradle output is a few hundred lines of "UP-TO-DATE" and the suite's own
		// checks are what this run is here to show; a step that fails is the one
		// case where its log matters.
		runQuiet("smoke: building the app", ["bun", "run", "--cwd", "apps/mobile", "build:android:debug"]);
		runQuiet("smoke: installing the app", ["bun", "run", "--cwd", "apps/mobile", "android:install"]);
	}
	reportBundleAge();

	console.log("smoke: starting the fake model");
	spawn([process.execPath, modelFile], { env: process.env });
	for (let attempt = 0; attempt < 40; attempt++) {
		if (await portOpen(MODEL_PORT)) break;
		await sleep(250);
	}

	console.log("smoke: starting the daemon");
	spawn(
		[
			process.execPath,
			resolve(REPO_ROOT, "packages/coding-agent/src/musepi.ts"),
			"serve",
			"--port",
			String(DAEMON_PORT),
		],
		{
			env: {
				...process.env,
				PI_CODING_AGENT_DIR: resolve(FIXTURE, "agent"),
				MUSEPI_DAEMON_DIR: resolve(FIXTURE, "daemon"),
			},
			cwd: REPO_ROOT,
		},
	);
	// The daemon prints "browser GUI: ws://…" only after it can serve RPC.
	let ready = false;
	for (let attempt = 0; attempt < 120; attempt++) {
		if (await portOpen(DAEMON_PORT)) {
			ready = true;
			break;
		}
		await sleep(500);
	}
	if (!ready) throw new Error(`daemon never listened on ${DAEMON_PORT}`);

	console.log(`smoke: running the device suite against :${DAEMON_PORT}`);
	const suite = Bun.spawnSync(
		[
			process.execPath,
			resolve(REPO_ROOT, "apps/desktop/scripts/verify-mobile-android.mjs"),
			"--serial",
			SERIAL,
			"--daemon-port",
			String(DAEMON_PORT),
			"--expect-reply",
			REPLY,
			"--shots",
			SHOTS,
		],
		{ cwd: REPO_ROOT, stdout: "inherit", stderr: "inherit" },
	);
	exitCode = suite.exitCode ?? 1;
} finally {
	for (const child of children) {
		try {
			child.kill();
		} catch {
			// already gone
		}
	}
	// A killed daemon can still hold its directory open for a moment on
	// Windows, and a thrown cleanup must never replace the suite's own verdict.
	if (existsSync(FIXTURE)) {
		for (let attempt = 0; attempt < 10; attempt++) {
			try {
				rmSync(FIXTURE, { recursive: true, force: true });
				break;
			} catch {
				await sleep(300);
			}
		}
	}
}

process.exit(exitCode);
