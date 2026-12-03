#!/usr/bin/env node
/**
 * Screenshot a HarmonyOS device and pull the image back.
 *
 * Usage:
 *   node scripts/harmony-shot.mjs [--device 127.0.0.1:5557] [--out .tmp/hm.jpeg]
 *   node scripts/harmony-shot.mjs --cdp            # capture the WebView layer instead
 *
 * Why this exists: `snapshot_display` captures what the compositor presents,
 * and on the emulator the page's WebView runs under ASYNC_RENDER (see
 * renderMode() in Index.ets). Async surfaces present the first frame and then
 * stop updating, so `snapshot_display` returns a FROZEN image while the DOM
 * keeps changing. Two different builds produced byte-identical JPEGs that way,
 * and a CSS fix was reported as "not loading on device" for several rounds.
 *
 * `--cdp` attaches to the page's WebView over CDP and captures the layer the
 * engine actually painted, which is the honest picture of the web content. It
 * cannot see native ArkUI chrome (header, tab bar, sheets) — use the display
 * snapshot for those, and treat a stale-but-plausible frame as suspect whenever
 * a web-layer change does not show up there.
 *
 * Exit codes: 0 ok, 1 no device / capture failed, 2 CDP target not found.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
	const i = args.indexOf(`--${name}`);
	return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : fallback;
};
const has = (name) => args.includes(`--${name}`);

const DEVICE = flag("device", "127.0.0.1:5557");
const OUT = resolve(flag("out", ".tmp/harmony-shot.jpeg"));
const HDC = process.env.HDC ?? join(homedir(), "deveco-clt/command-line-tools/sdk/default/openharmony/toolchains/hdc.exe");

if (!existsSync(HDC)) {
	console.error(`[harmony-shot] hdc not found at ${HDC} — set HDC=<path to hdc>`);
	process.exit(1);
}

const hdc = (...a) =>
	execFileSync(HDC, ["-t", DEVICE, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

mkdirSync(dirname(OUT), { recursive: true });

if (!has("cdp")) {
	const remote = "/data/local/tmp/musepi-shot.jpeg";
	hdc("shell", `snapshot_display -f ${remote}`);
	hdc("file", "recv", `/${remote}`, OUT);
	console.log(`[harmony-shot] display frame -> ${OUT}`);
	console.log("[harmony-shot] note: the compositor frame can be stale on the emulator; use --cdp to see the web layer.");
	process.exit(0);
}

// --- CDP path: the page's own painted layer -------------------------------
const pidLine = hdc("shell", "ps -ef | grep com.musepi.mobile").split("\n");
const socket = hdc("shell", "cat /proc/net/unix | grep webview_devtools_remote").trim();
const socketPid = /webview_devtools_remote_(\d+)/.exec(socket)?.[1];
if (!socketPid) {
	console.error("[harmony-shot] no webview devtools socket — is the app running?");
	process.exit(2);
}
const port = Number(flag("port", "9601"));
hdc("fport", `tcp:${port}`, `localabstract:webview_devtools_remote_${socketPid}`);

const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = list.find((t) => t.type === "page");
if (!page) {
	console.error("[harmony-shot] no page target");
	process.exit(2);
}

const image = await new Promise((resolve, reject) => {
	const ws = new WebSocket(page.webSocketDebuggerUrl);
	let id = 0;
	const pending = new Map();
	const call = (method, params = {}) =>
		new Promise((res) => {
			const i = ++id;
			pending.set(i, res);
			ws.send(JSON.stringify({ id: i, method, params }));
		});
	ws.onmessage = (e) => {
		const m = JSON.parse(e.data);
		if (m.id && pending.has(m.id)) {
			pending.get(m.id)(m);
			pending.delete(m.id);
		}
	};
	ws.onerror = reject;
	ws.onopen = async () => {
		await call("Page.enable");
		const r = await call("Page.captureScreenshot", { format: "png" });
		ws.close();
		r.result?.data ? resolve(Buffer.from(r.result.data, "base64")) : reject(new Error(JSON.stringify(r).slice(0, 200)));
	};
});
writeFileSync(OUT, image);
console.log(`[harmony-shot] web layer -> ${OUT}`);
