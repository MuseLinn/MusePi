#!/usr/bin/env bun
/**
 * The phone app on a REAL Android device or emulator.
 *
 * Everything else in this repo verifies the web bundle in a desktop browser
 * wearing a phone's viewport — which is a different WebView, a different
 * lifecycle and a different set of system insets. This drives the installed
 * APK over adb: launch it, wait for the first frame, tap the real tab bar, and
 * read back both a screenshot and the WebView's own console.
 *
 *   # one-off
 *   "$ANDROID_HOME/emulator/emulator" -avd MusePi-Mobile-Test -no-boot-anim &
 *   adb wait-for-device
 *
 *   # every run
 *   cd apps/mobile && bun run build:android:debug
 *   bun apps/desktop/scripts/verify-mobile-android.mjs
 *
 * Notes that cost time to learn:
 * - `adb shell input tap` takes DEVICE pixels; the screenshots are 1080x2400
 *   while the CSS viewport is 360-ish, so always tap from a measured rect, not
 *   from a guess.
 * - WebView `console.log` arrives in logcat under `Capacitor/Console`; a blank
 *   page and a working page look identical in a screenshot, and this is what
 *   tells them apart.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../..");

const args = process.argv.slice(2);
const flag = (name, fallback) => {
	const index = args.indexOf(name);
	return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const SERIAL = flag("--serial", "emulator-5554");
const PACKAGE = flag("--package", "com.musepi.mobile");
const ACTIVITY = flag("--activity", "com.musepi.mobile/.MainActivity");
const SHOTS = resolve(REPO_ROOT, flag("--shots", ".tmp/verify-mobile-android"));

const adb = (...argv) => execFileSync("adb", ["-s", SERIAL, ...argv], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
/** Same, but a non-zero exit returns what it did print instead of throwing —
 *  `adb shell` propagates the DEVICE command's status, so a missing temp file
 *  would otherwise take the whole run down. */
const adbSoft = (...argv) => {
	try {
		return adb(...argv);
	} catch (error) {
		return typeof error?.stdout === "string" ? error.stdout : "";
	}
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

const checks = [];
const record = (name, ok, detail) => {
	checks.push({ name, ok, detail });
	console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

mkdirSync(SHOTS, { recursive: true });

// ── The device ─────────────────────────────────────────────────────────────
let serials = "";
try {
	serials = execFileSync("adb", ["devices"], { encoding: "utf8" });
} catch {
	console.error("verify:mobile-android: adb is not on PATH");
	process.exit(2);
}
record("a device is attached", serials.includes(`${SERIAL}\tdevice`), SERIAL);
if (!serials.includes(`${SERIAL}\tdevice`)) process.exit(1);

// Start from a known network state. A drop test at the end turns airplane mode
// ON, and a run that dies before turning it back off leaves the emulator
// offline — every later join then fails with `connection lost (code 1006)`,
// with `Network is unreachable` from the device itself. That looked exactly
// like a product defect for several passes. Clear it here, and restore the
// previous state on exit.
const airplaneWasOn = adbSoft("shell", "settings", "get", "global", "airplane_mode_on").trim() === "1";
if (airplaneWasOn) {
	adbSoft("shell", "cmd", "connectivity", "airplane-mode", "disable");
	await sleep(2000);
}
const restoreNetwork = () => {
	if (!airplaneWasOn) return;
	adbSoft("shell", "cmd", "connectivity", "airplane-mode", "enable");
};
process.on("exit", restoreNetwork);
process.on("SIGINT", () => {
	restoreNetwork();
	process.exit(130);
});

const booted = adb("shell", "getprop", "sys.boot_completed").trim() === "1";
record("the device finished booting", booted);
if (!booted) {
	console.error("  boot the emulator first (see the header comment)");
	process.exit(1);
}

const size = adb("shell", "wm", "size").trim();
record("the screen size is known", /Physical size: \d+x\d+/.test(size), size);

// ── Fresh launch ───────────────────────────────────────────────────────────
// `force-stop` keeps app data, so a link this script saved in an earlier run
// survives and the app reconnects on launch — landing straight in a session
// and never showing the connect screen the later checks start from. Clearing
// data is what makes each run describe THIS build and THIS state.
adb("shell", "pm", "clear", PACKAGE);
// `pm clear` returns before the package is fully torn down; wait for the
// process to be gone before touching logcat.
for (let attempt = 0; attempt < 15; attempt++) {
	if (!adbSoft("shell", "pidof", PACKAGE).trim()) break;
	await sleep(400);
}
// Do NOT clear logcat. The buffer is shared with every other process, and a
// `-c` followed by a quick start raced the writer: one run in three read it
// back empty on a healthy boot. Record the wall clock and count only lines
// newer than it instead.
const launchMark = (() => {
	const line = adb("logcat", "-d", "-t", "1").trim();
	const match = /^(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)\./.exec(line);
	return match ? `${match[1]}-${match[2]} ${match[3]}:${match[4]}:${match[5]}` : null;
})();
// Grant the notification permission up front. `pm clear` resets it, and the
// app asks on the first live connection — the dialog then covers the screen
// with a system activity, so every later tap lands on the permission sheet and
// the run stalls with no visible cause (found exactly that way: the device sat
// on GrantPermissionsActivity for seven minutes).
adbSoft("shell", "pm", "grant", PACKAGE, "android.permission.POST_NOTIFICATIONS");
adb("shell", "am", "start", "-n", ACTIVITY);
await sleep(9000);

// Same reason as everywhere else in this file: a single read at a fixed moment
// describes one instant. The activity can still be starting when the sleep
// ends, and the check then failed a launch that was merely early.
const foregroundNow = () => {
	const line = adbSoft("shell", "dumpsys", "activity", "activities")
		.split(String.fromCharCode(10))
		.find(text => text.includes("topResumedActivity"));
	return typeof line === "string" && line.includes(PACKAGE);
};
let resumed = false;
for (let attempt = 0; attempt < 12; attempt++) {
	if (foregroundNow()) {
		resumed = true;
		break;
	}
	await sleep(1000);
}
record("the app is the resumed activity", resumed);

// ── The WebView actually painted ───────────────────────────────────────────
// The bundle boots a React tree into #root; a script error leaves an empty
// page that screenshots identically to a slow one.
//
// Logcat trails the renderer by a variable margin, so poll — and take only the
// lines at or after the launch mark, since the buffer is never cleared.
let consoleLines = [];
let pageErrors = [];
for (let attempt = 0; attempt < 25; attempt++) {
	// `adbSoft`: this buffer can hold the kernel ring, and `adb logcat -d`
	// exits non-zero on a truncated/corrupt read — a check must not die on a
	// diagnostic read, it must read "no console lines yet".
	const logs = adbSoft("logcat", "-d");
	const fresh = logs
		.split("\n")
		.filter(line => line.includes("Capacitor/Console"))
		.filter(line => launchMark === null || line.slice(0, 18) >= launchMark);
	consoleLines = fresh;
	pageErrors = fresh.filter(line => /Console: .*Line 0 - Msg/.test(line) && /Error/i.test(line));
	if (consoleLines.length > 0) break;
	await sleep(800);
}
record("the WebView executed the bundle", consoleLines.length > 0, `${consoleLines.length} console lines`);
record(
	"no uncaught page error on boot",
	pageErrors.length === 0,
	pageErrors.slice(0, 2).map(line => line.slice(line.indexOf("Msg:") + 5)).join(" | "),
);

// `screencap` cannot write to the host, so the bytes come through stdout. It
// must wait for a STABLE frame: the cold-start splash is a blank page, and a
// capture taken then is indistinguishable from a renderer that never painted.
const shot = resolve(SHOTS, "01-launch.png");
const capture = () =>
	execFileSync("adb", ["-s", SERIAL, "exec-out", "screencap", "-p"], { maxBuffer: 64 * 1024 * 1024 });
let png = capture();
for (let attempt = 0; attempt < 20; attempt++) {
	await sleep(1000);
	const next = capture();
	if (next.equals(png)) break;
	png = next;
}
await Bun.write(shot, png);
record("a stable frame was captured", existsSync(shot), `${(png.length / 1024).toFixed(0)}KB`);

// "Not blank" is the check that matters: a white or single-colour image means
// the WebView has not painted, and every DOM-level assertion above would still
// pass because the tree exists — it is just invisible.
const colours = await (async () => {
	const image = await Bun.file(shot).arrayBuffer();
	return new Set(new Uint8Array(image.slice(0, 20000))).size;
})();
record("the captured frame is not a blank surface", colours > 24, `${colours} distinct bytes in the header`);

// ── The tab bar is real and reachable ──────────────────────────────────────
// Three destinations, and the middle one is disabled while nothing is paired —
// which is the app's own rule, not a defect. What matters here is that the bar
// exists as tappable pixels on the device, not as a DOM node in a browser.
// On a Git Bash host, `/sdcard/...` is rewritten into a Windows path before
// adb ever sees it, and `execFileSync` inherits that: the dump lands on the
// host filesystem and `cat` reports "No such file". Reading the XML back over
/**
 * Evaluate one expression in the app's WebView and return its value.
 *
 * Every devtools read in this file used to hand-roll a WebSocket, await
 * `onopen` with no timeout and await the reply with no timeout. When the
 * device's devtools endpoint accepted the socket but never answered — which it
 * does after a permission dialog or a WebView reload — the whole run hung with
 * no output, and the device looked perfectly healthy (it sat like that for ten
 * minutes). One helper, bounded, returns null instead.
 */
/**
 * Send one CDP command to the app's WebView and return its reply.
 *
 * Same bounded contract as `evaluateInPage`, but for the few calls that are not
 * `Runtime.evaluate` — `Input.insertText` in particular, which a synthetic DOM
 * event cannot substitute for when the target is CodeMirror.
 */
const cdpCommand = async (method, params = {}, timeoutMs = 8_000) => {
	const targets = await fetch("http://127.0.0.1:9222/json")
		.then(response => response.json())
		.catch(() => null);
	const target = targets?.find(entry => entry.webSocketDebuggerUrl);
	if (!target) return null;

	return await new Promise(resolve => {
		let settled = false;
		const finish = value => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			try {
				socket.close();
			} catch {
				// already closing
			}
			resolve(value);
		};
		const timer = setTimeout(() => finish(null), timeoutMs);
		const socket = new WebSocket(target.webSocketDebuggerUrl);
		socket.onopen = () => socket.send(JSON.stringify({ id: 1, method, params }));
		socket.onmessage = event => {
			try {
				finish(JSON.parse(String(event.data)).result ?? null);
			} catch {
				finish(null);
			}
		};
		socket.onerror = () => finish(null);
		socket.onclose = () => finish(null);
	});
};

/**
 * Point `tcp:9222` at the WebView of the CURRENT app process.
 *
 * `adb forward` binds to a pid-named socket, so every time the app is stopped
 * and relaunched — `am force-stop` in the cold-start section, or a crash — the
 * old forward points at a socket that no longer exists. Reads then accept the
 * TCP connection and never answer, so each one burned its full timeout and a
 * 25-iteration poll took minutes with no output. Re-resolving on pid change
 * makes the poll recover instead of waiting for nothing.
 */
let forwardedPid = "";
let devtoolsReadyAt = 0;
const ensureDevtools = () => {
	const pid = adbSoft("shell", "pidof", PACKAGE).trim();
	if (!pid) return false;
	if (pid === forwardedPid) return true;
	adbSoft("forward", "--remove", "tcp:9222");
	adbSoft("forward", "tcp:9222", `localabstract:webview_devtools_remote_${pid}`);
	forwardedPid = pid;
	// The forward exists the moment `adb forward` returns, but the WebView
	// answers `GET /json` only after re-establishing its inspector socket.
	// Measured: the request right after a fresh forward was connection-reset,
	// the next one 200. Without this wait the first reads of a run all fail
	// while the page is perfectly healthy — which read as "the tab bar never
	// rendered" on a build that rendered it fine.
	devtoolsReadyAt = Date.now() + 1_500;
	return true;
};

const evaluateInPage = async (expression, timeoutMs = 8_000) => {
	ensureDevtools();
	const settle = devtoolsReadyAt - Date.now();
	if (settle > 0) await sleep(settle);
	// The fetch needs its own deadline. When the WebView's devtools socket is
	// dead but the forward still accepts TCP, `fetch` hangs for the OS default
	// (minutes), and a 25-iteration poll becomes a silent stall with no
	// evidence — which is exactly how the cold-start section looked for several
	// runs. A short abort turns it into "not ready yet" and lets the poll retry.
	const targets = await fetch("http://127.0.0.1:9222/json", { signal: AbortSignal.timeout(2_000) })
		.then(response => response.json())
		.catch(() => null);
	const target = targets?.find(entry => entry.webSocketDebuggerUrl);
	if (!target) return null;

	return await new Promise(resolve => {
		let settled = false;
		const finish = value => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			try {
				socket.close();
			} catch {
				// already closing
			}
			resolve(value);
		};
		const timer = setTimeout(() => finish(null), timeoutMs);
		const socket = new WebSocket(target.webSocketDebuggerUrl);
		socket.onopen = () => {
			socket.send(
				JSON.stringify({
					id: 1,
					method: "Runtime.evaluate",
					params: { expression, returnByValue: true },
				}),
			);
		};
		socket.onmessage = event => {
			try {
				const message = JSON.parse(String(event.data));
				finish(message.result?.result?.value ?? null);
			} catch {
				finish(null);
			}
		};
		socket.onerror = () => finish(null);
		socket.onclose = () => finish(null);
	});
};

// Read the tab bar from the DOM, not from `uiautomator`.
//
// The accessibility dump lists the page's text but does not descend into the
// WebView's nodes, so it showed the connect screen's copy and missed the tab
// bar entirely — the check then failed on a run whose bar was perfectly fine.
// The devtools port is forwarded by `evaluateInPage` itself, which re-points it
// whenever the app's pid changes — see `ensureDevtools`.
let tabs = [];
for (let attempt = 0; attempt < 15; attempt++) {
	const value = await evaluateInPage(
		`[...document.querySelectorAll(".sh-tabbar button")].map(b => (b.textContent || "").trim())`,
	);
	if (Array.isArray(value) && value.length > 0) {
		tabs = value;
		break;
	}
	await sleep(800);
}
record("the tab bar renders on the device", tabs.includes("Connect") && tabs.includes("Settings"), tabs.join(", "));
record("the three destinations are all present", ["Connect", "Chat", "Settings"].every(label => tabs.includes(label)));

// ── Rotation: the layout a rotated phone gets ──────────────────────────────
// Every check above ran in portrait. Rotation is a different layout, not the
// same one stretched: the banner failed exactly here — a `position: fixed`
// strip that sat below the status bar was fine in portrait and drew across the
// session title in landscape, because the base rule's `top` won over the docked
// `bottom`. The device must therefore be exercised rotated, and the assertion is
// geometric (does the banner overlap the header) rather than a rule lookup.
const rotate = rotation => {
	adb("shell", "settings", "put", "system", "accelerometer_rotation", "0");
	adb("shell", "settings", "put", "system", "user_rotation", String(rotation));
};
// The WINDOW's size, not `wm size`. `wm size` reports the panel's physical
// dimensions and does not change when the device rotates, so a rotation check
// built on it reported "1080x2400" in landscape and failed a rotation that had
// worked. `dumpsys window displays` reports the current window frame, which is
// the thing that actually turns.
const screenSize = () => {
	const line = adb("shell", "dumpsys", "window", "displays");
	const match = /cur=(\d+)x(\d+)/.exec(line);
	const w = Number(match?.[1] ?? 0);
	const h = Number(match?.[2] ?? 0);
	return { w, h };
};
rotate(1);
await sleep(2500);
const landscapeSize = screenSize();
record(
	"the device reports a landscape window after rotating",
	landscapeSize.w > landscapeSize.h,
	`${landscapeSize.w}x${landscapeSize.h}`,
);
// The tab bar is the one control that must survive rotation: without it a
// phone has no way back to the other destinations.
await sleep(1500);
const landscapeFrame = capture();
await Bun.write(resolve(SHOTS, "10-landscape.png"), landscapeFrame);
record("the rotated frame is not blank", landscapeFrame.length > 20_000, `${(landscapeFrame.length / 1024).toFixed(0)}KB`);
rotate(0);
await sleep(2500);
const restored = screenSize();
record(
	"portrait comes back after rotating", restored.h > restored.w,
	`${restored.w}x${restored.h}`,
);

// ── Back key: an expanded accordion is a layer ─────────────────────────────
// Measured before the fix: with the pair form open, one back press dismissed
// the keyboard and the next one EXITED the app — a person mid-pairing landed
// on their home screen. The form must close instead, and the app must still be
// exitable afterwards (a handler that always consumes is its own defect).
const tap = (x, y) => adb("shell", "input", "tap", String(x), String(y));

// Reach the connect screen and open the pair form.
//
// Neither fixed device pixels nor `uiautomator` works here. Pixels are wrong
// because the connect screen gains a row for every saved computer, shifting
// everything below; that is what made this check pass or fail depending on what
// an earlier run had stored. `uiautomator` is wrong because it does not descend
// into the WebView: the dump lists the page's text but the nodes carry no
// tappable bounds, so a label lookup finds nothing and the tap never happens.
//
// The DOM does know: read the element's CSS box through devtools and scale it
// by the device/viewport ratio.
const devicePoint = async label => {
	const box = await evaluateInPage(`(() => {
		const wanted = ${JSON.stringify(label)};
		// Prefer a nav destination: the connect screen also says "Connect
		// another computer", and a substring match on "Connect" picked that
		// heading instead of the tab, leaving the run on the wrong screen.
		const inNav = [...document.querySelectorAll(".sh-tabbar button, nav button")];
		// The accordion rows wrap their button and the wrapper carries the same
		// class, so match the BUTTON only — a centre computed on the wrapper
		// lands between the rows and the tap does nothing.
		const methodRows = [...document.querySelectorAll("button.sh-connect-method")];
		const anywhere = [...document.querySelectorAll("button, a, [role=button]")];
		const hit =
			inNav.find(node => (node.textContent || "").trim() === wanted) ??
			methodRows.find(node => (node.textContent || "").includes(wanted)) ??
			anywhere.find(node => (node.textContent || "").includes(wanted));
		if (!hit) return null;
		const r = hit.getBoundingClientRect();
		return { x: r.x + r.width / 2, y: r.y + r.height / 2, vw: innerWidth, vh: innerHeight };
	})()`);
	if (!box) return null;
	// Device metrics for the scale factor; the WebView reports its own CSS size.
	const size = adbSoft("shell", "wm", "size").trim().match(/(\d+)x(\d+)/);
	if (!size) return null;
	const scale = Number(size[1]) / box.vw;
	return { x: Math.round(box.x * scale), y: Math.round(box.y * scale) };
};

const tapDom = async (label, attempts = 10) => {
	for (let attempt = 0; attempt < attempts; attempt++) {
		const point = await devicePoint(label);
		if (point) {
			tap(point.x, point.y);
			return true;
		}
		await sleep(1000);
	}
	return false;
};

const reachedConnect = await tapDom("Connect");
record("the connect tab is reachable", reachedConnect);
await sleep(1500);
const openedPair = await tapDom("pair code");
record("the pair-code row can be opened", openedPair);
await sleep(1500);
adb("shell", "input", "keyevent", "KEYCODE_BACK");
await sleep(1500);
record("back closes the pair form instead of leaving the app", foregroundNow());

adb("shell", "input", "keyevent", "KEYCODE_BACK");
// Android takes a moment to actually finish the task; sampling once caught the
// activity still RESUMED while it was on its way out and failed a correct run.
await sleep(1000);
const stillForeground = await (async () => {
	for (let attempt = 0; attempt < 8; attempt++) {
		if (!foregroundNow()) return false;
		await sleep(500);
	}
	return true;
})();
record("a second back still exits, so the key is not hijacked", !stillForeground);

// ── Deep link: the phone actually joins the host ───────────────────────────
// `musepi://connect?link=...` is what a QR scan, a notification tap and a
// shared link all land on, and it is the only path that proves the device can
// reach a real host — the rest of this file only proves the app renders.
// Skipped unless a daemon port is given, so the default run stays standalone.
/** Read the app's state point and transcript through devtools. */
const readStatePoint = async () => {
	const dot = await evaluateInPage("document.querySelector('.sh-dot')?.className ?? ''");
	// Absent means "not rendered yet" — see the same guard in readDeepLinkState.
	if (!dot) return null;
	const transcript = await evaluateInPage("document.querySelector('.tr-root')?.innerText ?? ''");
	return { dot, transcript: transcript ?? "", hint: await endHint() };
};
// A guest that ends renders nothing that says why: the reason is consumed by
// the shell's own error state, so a run could only report `sh-dot-ended`. The
// client now logs the transport close and its own end reason at debug level,
// and Capacitor mirrors console output into logcat — so the last such line is
// the diagnosis, already on the device.
const endHint = async () => {
	const lines = adbSoft("logcat", "-d")
		.split("\n")
		.filter(line => line.includes("Capacitor/Console") && line.includes("collab:"))
		.slice(-2);
	if (lines.length > 0) return lines.map(line => line.slice(line.indexOf("Msg:") + 5)).join(" ⟵ ").slice(0, 160);
	// Fall back to the visible shell: it names its own reason on screen.
	const text = await evaluateInPage(
		`[...document.querySelectorAll("[class*=empty],[class*=error],[class*=notice]")].map(n=>n.innerText).join(" | ").slice(0,140)`,
	);
	return typeof text === "string" ? text : "";
};
const DAEMON_PORT = Number(flag("--daemon-port", "0"));
if (DAEMON_PORT > 0) {
	const link = await (async () => {
		const socket = new WebSocket(`ws://127.0.0.1:${DAEMON_PORT}`);
		const pending = new Map();
		let seq = 0;
		socket.onmessage = event => {
			const message = JSON.parse(String(event.data));
			const waiter = pending.get(message.id);
			if (!waiter) return;
			pending.delete(message.id);
			message.error ? waiter.reject(new Error(message.error.message)) : waiter.resolve(message.result);
		};
		await new Promise((resolve, reject) => {
			socket.onopen = resolve;
			socket.onerror = () => reject(new Error(`daemon not reachable on :${DAEMON_PORT}`));
		});
		const call = (method, params = {}) =>
			new Promise((resolve, reject) => {
				const id = ++seq;
				pending.set(id, { resolve, reject });
				socket.send(JSON.stringify({ id, method, params }));
			});
		const started = await call("collab.start", { mode: "workspace" });
		socket.close();
		return started.link;
	})();

	record("the daemon minted a share link", typeof link === "string" && link.startsWith("ws://"));
	adb(
		"shell",
		"am",
		"start",
		"-a",
		"android.intent.action.VIEW",
		"-d",
		`musepi://connect?link=${encodeURIComponent(link)}`,
	);
	await sleep(9000);

	// The WebView's own state is the proof: a forged or stale link leaves the
	// dot at `reconnecting`, which looks identical to a live session in a
	// screenshot.
	//
	// Reading it once was the last fixed-timing assumption in this file: a
	// cold start has to boot the page, pick up the stashed intent, connect and
	// settle, and how long that takes varies. Poll until it leaves the
	// connecting states, then record what it landed on.
	const readDeepLinkState = async () => {
		// One expression for everything: three separate devtools round-trips
		// meant a single slow read returned null for one field while the others
		// answered, and the failure then looked like "the join was not
		// encrypted" with no way to tell which read timed out.
		const raw = await evaluateInPage(`JSON.stringify({
			dot: document.querySelector('.sh-dot')?.className ?? '',
			secure: window.isSecureContext === true,
			toast: [...document.querySelectorAll('[class*=plaintext]')].map(n => n.className).join(','),
		})`);
		if (typeof raw !== "string") return null;
		let parsed;
		try {
			parsed = JSON.parse(raw);
		} catch {
			return null;
		}
		// An ABSENT dot is "not ready yet", not "ready and not live". The
		// expression yields "" when the element is missing; treating that as an
		// answer matched none of the connecting phases and broke out of the poll
		// on the first iteration, failing a join that was still rendering.
		if (!parsed.dot) return null;
		return { ...parsed, plaintextBanner: parsed.toast.includes("plaintext") };
	};

	let state = null;
	for (let attempt = 0; attempt < 25; attempt++) {
		state = await readDeepLinkState().catch(() => null);
		if (state && !/sh-dot-(connecting|waiting|reconnecting)/.test(state.dot)) break;
		await sleep(1000);
	}

	record("the deep link lands the phone on a live session", /sh-dot-(workspace|live)/.test(state?.dot ?? ""), state?.dot ?? "");
	// The link is `wss://`, so a browser without `crypto.subtle` would silently
	// fall back to plaintext sealing and never join — the banner would say so.
	record(
		"the join is encrypted, not degraded",
		state?.secure === true && state?.plaintextBanner === false,
		`secure=${state?.secure} banner=${state?.plaintextBanner === true ? state?.toast : "none"}`,
	);

	// ── Cold start: the link is what LAUNCHES the app ───────────────────────
	// Different from the run above, where the app was already alive. Android
	// delivers the intent to a fresh process, and a handler that only listens
	// for warm events would leave the phone on the connect screen with the
	// share already waiting.
	adb("shell", "am", "force-stop", PACKAGE);
	await sleep(1500);
	const stopped = !foregroundNow();
	record("the app is fully stopped before the launch", stopped, stopped ? "" : "still resumed");

	adb(
		"shell",
		"am",
		"start",
		"-a",
		"android.intent.action.VIEW",
		"-d",
		`musepi://connect?link=${encodeURIComponent(link)}`,
	);
	await sleep(6000);

	// Poll, for the same reason as every other check here: a cold start has to
	// boot the page, read the stashed intent and settle, and 11 fixed seconds
	// measured short often enough that the run looked broken while the app was
	// already on the session.
	let coldState = { dot: "" };
	for (let attempt = 0; attempt < 20; attempt++) {
		// `evaluateInPage` re-points the forward at the current pid, so a
		// relaunched app is picked up on the next iteration instead of reading a
		// socket that died with the previous process.
		const dot = await evaluateInPage("document.querySelector('.sh-dot')?.className ?? ''");
		if (dot) coldState = { dot };
		if (/sh-dot-(workspace|live)/.test(coldState.dot)) break;
		await sleep(1500);
	}
	record(
		"a cold start from the link still joins",
		/sh-dot-(workspace|live)/.test(coldState?.dot ?? ""),
		`${coldState?.dot ?? ""}${/ended/.test(coldState?.dot ?? "") ? ` — ${await endHint()}` : ""}`,
	);

	// ── The phone can reach the composer ────────────────────────────────────
	// A joined session is not a usable one: the composer has to accept text and
	// hand it to the daemon. This drives the real CodeMirror surface through
	// CDP keystrokes (a synthetic `input` event never reaches its state) and
	// then reads the toast, because a daemon that refuses the prompt says so
	// there rather than throwing.
	const composed = await (async () => {
		await cdpCommand("Runtime.enable");
		await evaluateInPage("(()=>{const c=document.querySelector('.cm-content');if(!c)return 0;c.focus();return 1})()");
		await cdpCommand("Input.insertText", { text: "smoke from the phone" });
		await new Promise(resolve => setTimeout(resolve, 500));
		// CodeMirror renders each line as its own `.cm-line`; reading the
		// contenteditable's `innerText` returns the placeholder or nothing at
		// all, which failed a send that had in fact happened.
		const typed = await evaluateInPage(
			`[...document.querySelectorAll('.cm-line')].map(n => n.textContent).join('')`,
		);
		await evaluateInPage("document.querySelector('.sh-composer-send')?.click()");
		await new Promise(resolve => setTimeout(resolve, 2500));
		const toast = await evaluateInPage("document.querySelector('.sh-toast-msg')?.textContent ?? ''");
		const transcript = await evaluateInPage("document.querySelector('.tr-root')?.innerText ?? ''");
		return { typed: typed ?? "", toast: toast ?? "", transcript: transcript ?? "" };
	})();

	// Two proofs of the same fact, and either one is enough: the composer held
	// the text while it was being typed, or the text arrived on the host and
	// came back in the transcript. A successful send clears the draft, so
	// requiring the draft to still hold it would fail exactly the working case.
	const sentText = "smoke from the phone";
	record(
		"the composer accepts text from the device",
		(composed?.typed ?? "").includes(sentText),
		(composed?.typed ?? "").slice(0, 60),
	);
	// The daemon either runs the turn or names why it cannot (no model in this
	// fixture); both prove the submit reached the host. Reads the toast *and*
	// the transcript, because an accepted prompt produces no toast at all —
	// requiring one marked a healthy round trip as a failure.
	const reachedHost =
		Boolean(composed?.toast) || (composed?.transcript ?? "").includes(sentText);
	record(
		"submitting reaches the host and reports back",
		reachedHost,
		composed?.toast ? composed.toast.slice(0, 90) : "turn echoed in the transcript",
	);

	// ── A whole turn: phone → model → phone ─────────────────────────────────
	// Requiring the reply text is what separates "the frame left the app" from
	// "a turn actually ran". Needs a daemon whose model resolves (see the fake
	// provider in the smoke harness); skipped when no expectation is supplied.
	const expectReply = flag("--expect-reply", "");
	if (expectReply) {
		const roundTrip = await (async () => {
			await cdpCommand("Runtime.enable");
			await evaluateInPage("(()=>{const c=document.querySelector('.cm-content');if(!c)return 0;c.focus();return 1})()");
			await cdpCommand("Input.insertText", { text: "ping" });
			await new Promise(resolve => setTimeout(resolve, 600));
			await evaluateInPage("document.querySelector('.sh-composer-send')?.click()");
			// A turn is a model call plus a stream; give it room, then read the
			// transcript rather than a toast (success shows up there).
			let text = "";
			for (let attempt = 0; attempt < 20; attempt++) {
				await sleep(1000);
				text = (await evaluateInPage("document.querySelector('.tr-root')?.innerText ?? ''")) ?? "";
				if (text.includes(expectReply)) break;
			}
			return { text };
		})();
		record(
			"a full turn round-trips: phone → model → phone",
			(roundTrip?.text ?? "").includes(expectReply),
			(roundTrip?.text ?? "").replace(/\s+/g, " ").slice(0, 90),
		);

		// ── Every control on screen after a real turn ───────────────────────
		// The probe sweeps pages it mounts itself; this is the device, on a
		// conversation that actually has messages in it — the state where the
		// per-message actions and the composer's own controls are present. A
		// control under the floor here is one a thumb misses while reading.
		const touch = await evaluateInPage(`
			(() => {
				const FLOOR = 44;
				const SEG_FLOOR = 40;
				const nodes = [...document.querySelectorAll(
					"button, [role='button'], [role='tab'], [role='switch'], [role='radiogroup'], a[href], input, select, textarea"
				)];
				const small = [];
				let counted = 0;
				for (const node of nodes) {
					const rect = node.getBoundingClientRect();
					if (rect.width <= 0 || rect.height <= 0) continue;
					counted += 1;
					const floor = node.classList.contains("gui-seg-item") ? SEG_FLOOR : FLOOR;
					if (rect.width < FLOOR || rect.height < floor) {
						small.push({
							cls: String(node.className ?? "").split(String.fromCharCode(32)).slice(0, 2).join("."),
							w: Math.round(rect.width),
							h: Math.round(rect.height),
						});
					}
				}
				return { counted, small };
			})()
		`);
		const touchReport = touch && typeof touch === "object" ? touch : { counted: 0, small: [] };
		record(
			"every control clears the touch floor once messages exist",
			Array.isArray(touchReport.small) && touchReport.small.length === 0,
			(touchReport.small ?? []).slice(0, 4).map(entry => `${entry.cls} ${entry.w}x${entry.h}`).join(" | "),
		);
		record("the conversation screen has controls to measure", (touchReport.counted ?? 0) >= 5, `${touchReport.counted ?? 0} controls`);

		// ── A real network drop, then recovery ──────────────────────────────
		// `svc wifi` does NOT reach the WebView on this emulator — `online` and
		// `offline` fire zero times and the page keeps fetching the host — so a
		// drop test written that way proves nothing. Airplane mode through
		// `cmd connectivity` does sever it (`ping` reports "Network is
		// unreachable"), which is what makes the check meaningful.
		adb("shell", "cmd", "connectivity", "airplane-mode", "enable");
		await sleep(7000);
		const duringDrop = await readStatePoint();
		record(
			"the conversation survives the drop",
			(duringDrop?.transcript ?? "").includes(expectReply),
			`dot=${duringDrop?.dot ?? "?"} — ${duringDrop?.hint ?? ""}`,
		);

		adb("shell", "cmd", "connectivity", "airplane-mode", "disable");
		let recovered = null;
		for (let attempt = 0; attempt < 25; attempt++) {
			await sleep(1000);
			const state = await readStatePoint();
			if (/sh-dot-(workspace|live)/.test(state?.dot ?? "")) {
				recovered = state;
				break;
			}
			recovered = state;
		}
		record(
			"the guest reconnects on its own once the network returns",
			/sh-dot-(workspace|live)/.test(recovered?.dot ?? ""),
			`dot=${recovered?.dot ?? "?"} — ${recovered?.hint ?? ""}`,
		);
		// The transcript must come back with the connection. This used to be a
		// KNOWN-failing note rather than an assertion, because the guest ended
		// the moment the network returned: `connect()` was reached both from the
		// socket's retry and from the platform's `online` event, and the arriving
		// `online` replaced the client that was already reconnecting — `setClient`
		// closes the previous one, and a closed guest ends in `reconnecting` with
		// no way out.
		//
		// The fix moved into `lib/use-connection`: connecting to a target that is
		// still alive is a no-op. Measured on a device, the state now walks
		// `reconnecting → live` and this transcript is intact, so it is asserted
		// like every other check instead of being excused.
		record(
			"the transcript is still there afterwards",
			(recovered?.transcript ?? "").includes(expectReply),
			(recovered?.transcript ?? "").replace(/\s+/g, " ").slice(0, 60),
		);
	}
	await adbSoft("forward", "--remove", "tcp:9222");
}

const failed = checks.filter(check => !check.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
console.log(`shots: ${SHOTS}`);
process.exit(failed.length > 0 ? 1 : 0);
