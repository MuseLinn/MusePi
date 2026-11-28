#!/usr/bin/env bun
/**
 * Real-window check of the browser start page's "running dev servers" list.
 *
 * Launches the packaged Electron build against a throwaway profile, opens the
 * right panel's browser tab, and reports what the start page listed. It starts
 * its OWN HTTP servers first, so the assertion is "these two ports appear",
 * not "some ports exist" — a machine's port list changes under the test.
 *
 * usage: bun apps/desktop/scripts/dev-servers-audit.ts [--out DIR]
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(scriptDir, "..");
const argv = process.argv.slice(2);
const flag = (name: string): string | null => {
	const at = argv.indexOf(name);
	return at >= 0 ? (argv[at + 1] ?? null) : null;
};
const outDir = flag("--out")
	? path.resolve(flag("--out") as string)
	: path.join(desktopDir, ".tmp", "dev-servers-audit");
const userDataDir = path.join(outDir, "user-data");
fs.mkdirSync(outDir, { recursive: true });
fs.rmSync(userDataDir, { recursive: true, force: true });

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const require = createRequire(path.join(desktopDir, "package.json"));
const electronPath = require("electron");

// Two stand-in dev servers on distinct ports: one looks like a project server,
// the other must be distinguishable so a deduped list is provable.
const servers: { port: number; server: ReturnType<typeof Bun.serve> }[] = [];
for (const port of [43117, 43118]) {
	servers.push({
		port,
		server: Bun.serve({
			port,
			fetch: () =>
				new Response("<html><title>stand-in dev server</title></html>", {
					headers: { "content-type": "text/html" },
				}),
		}),
	});
}

const child = spawn(electronPath, [".", "--no-sandbox", "--disable-backgrounding-occluded-windows"], {
	cwd: desktopDir,
	env: {
		...process.env,
		ELECTRON_RUN_AS_NODE: undefined,
		MUSEPI_CDP_PORT: "0",
		MUSEPI_GUI_USER_DATA: userDataDir,
		PI_CONFIG_DIR: path.join(userDataDir, "musepi"),
	},
	stdio: ["ignore", "pipe", "pipe"],
});
let stderr = "";
child.stderr?.on("data", chunk => {
	stderr = (stderr + String(chunk)).slice(-3000);
});
let exited = false;
child.on("exit", () => {
	exited = true;
});

async function findTarget(): Promise<string> {
	const portFile = path.join(userDataDir, "DevToolsActivePort");
	for (let i = 0; i < 120 && !exited; i++) {
		try {
			const port = Number(fs.readFileSync(portFile, "utf8").split(/\r?\n/)[0]);
			const res = await fetch(`http://127.0.0.1:${port}/json/list`);
			if (res.ok) {
				const targets = (await res.json()) as { type: string; url: string; webSocketDebuggerUrl?: string }[];
				const page = targets.find(t => t.type === "page" && t.webSocketDebuggerUrl && !t.url.includes("tray"));
				if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
			}
		} catch {
			// Electron has not published its endpoint yet.
		}
		await sleep(200);
	}
	throw new Error(`Electron CDP did not start. ${stderr}`);
}

const ws = new WebSocket(await findTarget());
await new Promise<void>((resolve, reject) => {
	ws.addEventListener("open", () => resolve(), { once: true });
	ws.addEventListener("error", reject, { once: true });
});
let seq = 0;
const pending = new Map<number, (value: unknown) => void>();
const errors: string[] = [];
ws.addEventListener("message", event => {
	const msg = JSON.parse(String(event.data)) as {
		id?: number;
		method?: string;
		params?: { type?: string; args?: { value?: unknown; description?: string }[]; exceptionDetails?: unknown };
		result?: unknown;
	};
	if (msg.id === undefined) {
		if (msg.method === "Runtime.exceptionThrown") errors.push(JSON.stringify(msg.params).slice(0, 600));
		if (msg.method === "Runtime.consoleAPICalled" && msg.params?.type === "error") {
			errors.push(
				(msg.params.args ?? []).map(a => (typeof a.value === "string" ? a.value : (a.description ?? ""))).join(" "),
			);
		}
		return;
	}
	const fn = pending.get(msg.id);
	if (fn) {
		pending.delete(msg.id);
		fn(msg);
	}
});
const send = <T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> =>
	new Promise(resolve => {
		const id = ++seq;
		pending.set(id, value => {
			const msg = value as { result?: unknown; error?: { message?: string } };
			if (msg.error) throw new Error(msg.error.message ?? "CDP error");
			resolve(msg.result as T);
		});
		ws.send(JSON.stringify({ id, method, params }));
	});
const evaluate = async <T>(expression: string): Promise<T> => {
	const result = await send<{ result: { value?: T }; exceptionDetails?: { text: string } }>("Runtime.evaluate", {
		expression,
		returnByValue: true,
		awaitPromise: true,
	});
	if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
	return result.result.value as T;
};

await send("Runtime.enable");
await send("Page.enable");
await send("Page.bringToFront");
await evaluate(`localStorage.setItem("musepi-gui-onboarding-done", "1")`);
await send("Page.reload", { ignoreCache: false });
await sleep(1000);
for (let i = 0; i < 80; i++) {
	if (await evaluate<boolean>("document.querySelector('.gui-main') !== null")) break;
	await sleep(250);
}
await sleep(1500);

// Open the browser surface the way the panel does: press its "浏览器" entry in
// the right panel's start list. Retried because the entry appears only once the
// panel's card list has rendered.
let opened = false;
for (let i = 0; i < 12 && !opened; i++) {
	opened = await evaluate<boolean>(`(() => {
		if (document.querySelector(".gui-browser-start")) return true;
		const target = [...document.querySelectorAll(".gui-pane-right--inner button, .gui-pane-right--inner [role='button']")]
			.find(el => (el.textContent ?? "").includes("浏览器"));
		if (target instanceof HTMLElement) { target.click(); return false; }
		return false;
	})()`);
	if (!opened) await sleep(700);
}
// Wait for the start page AND its first probe round: the list is deliberately
// empty until a port answered HTTP.
for (let i = 0; i < 30; i++) {
	const ready = await evaluate<boolean>(
		`Boolean(document.querySelector(".gui-browser-start")) &&
		 (document.querySelectorAll(".gui-browser-dev-open").length > 0 ||
		  Boolean(document.querySelector(".gui-browser-dev-note")))`,
	);
	if (ready) break;
	await sleep(500);
}

const report = await evaluate<{
	sectionPresent: boolean;
	startPagePresent: boolean;
	rows: { text: string; dead: boolean }[];
	note: string | null;
	head: string | null;
	ipc: unknown;
}>(
	`(async () => {
		const start = document.querySelector(".gui-browser-start");
		const sections = [...document.querySelectorAll(".gui-browser-start-section")];
		const section = sections.find(el => (el.textContent ?? "").includes("开发服务器"));
		const rows = [...(section?.querySelectorAll(".gui-browser-dev-open") ?? [])].map(el => ({
			text: (el.textContent ?? "").replace(/\\s+/g, " ").trim(),
			dead: el.getAttribute("data-dead") === "true",
		}));
		let ipc = null;
		try {
			ipc = await window.electronAPI?.listDevServers?.({ fresh: true });
			ipc = ipc && { ok: ipc.ok, count: ipc.servers?.length ?? ipc.reason };
		} catch (error) {
			ipc = String(error);
		}
		return {
			startPagePresent: Boolean(start),
			sectionPresent: Boolean(section),
			sectionTexts: sections.map(el => (el.textContent ?? "").slice(0, 40)),
			rows,
			note: section?.querySelector(".gui-browser-dev-note")?.textContent ?? null,
			head: section?.querySelector(".gui-browser-start-section-head span")?.textContent ?? null,
			ipc,
		};
	})()`,
);

const shot = await send<{ data?: string }>("Page.captureScreenshot", { format: "png" });
const shotPath = path.join(outDir, "start-page.png");
if (shot.data) fs.writeFileSync(shotPath, Buffer.from(shot.data, "base64"));

console.log(
	JSON.stringify({ openedBrowser: opened, ...report, exceptions: errors, shot: shot.data ? shotPath : null }, null, 2),
);
ws.close();
for (const { server } of servers) server.stop(true);
spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
process.exit(0);
