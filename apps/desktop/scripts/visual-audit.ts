#!/usr/bin/env bun
/**
 * Visual audit of the real desktop shell.
 *
 * Launches the packaged Electron build against a THROWAWAY profile (its own
 * user data and `PI_CONFIG_DIR`, so no real session store is read or written),
 * then drives the LIVE window through the widths the shell has to handle. At
 * each width it captures a screenshot and measures the hierarchy the design
 * doc states: which surfaces are cards, how wide each column is, whether the
 * composer's glass stays inside its own boundary, and what text a narrow
 * column clips.
 *
 * Two rules this tool learned the hard way:
 *
 *   · Widths come from the REAL window (`setWindowSize`), never from
 *     `Emulation.setDeviceMetricsOverride`: emulation changes the viewport
 *     without firing `window.resize`, which is exactly what the shell's narrow
 *     layout listens to, so an emulated run measures a state the product never
 *     enters.
 *   · Renderer exceptions are reported, including `console.error` — a React
 *     error boundary reports there, so a caught throw otherwise only shows up
 *     as "the header is missing": a measurement of a dead frame that reads
 *     like a layout bug.
 *
 * usage: bun apps/desktop/scripts/visual-audit.ts [--width 1440,1100,900,760]
 *                                                [--open-menu] [--open-sub N]
 *                                                [--out DIR]
 *
 * `--open-menu` opens the header's app menu with a real press; `--open-sub N`
 * then opens the Nth group's flyout.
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
const WIDTHS = (flag("--width") ?? "1440,1180,1040,980,900,800").split(",").map(Number);
const OPEN_MENU = argv.includes("--open-menu");
const OPEN_SUB = argv.indexOf("--open-sub");
const outDir = flag("--out") ? path.resolve(flag("--out") as string) : path.join(desktopDir, ".tmp", "visual-audit");
const userDataDir = path.join(outDir, "user-data");

fs.mkdirSync(outDir, { recursive: true });
fs.rmSync(userDataDir, { recursive: true, force: true });

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const require = createRequire(path.join(desktopDir, "package.json"));
const electronPath = require("electron");

// ── Electron ───────────────────────────────────────────────────────────────
const child = spawn(
	electronPath,
	[
		".",
		"--no-sandbox",
		// Stop Chromium from throttling an occluded audit window: rAF suspension
		// freezes every two-phase menu enter, and the run then measures a popup
		// that is open in state but painted at opacity 0.
		"--disable-backgrounding-occluded-windows",
		"--disable-renderer-backgrounding",
	],
	{
		cwd: desktopDir,
		env: {
			...process.env,
			ELECTRON_RUN_AS_NODE: undefined,
			MUSEPI_CDP_PORT: "0",
			MUSEPI_GUI_USER_DATA: userDataDir,
			PI_CONFIG_DIR: path.join(userDataDir, "musepi"),
			// The one window-resize channel main exposes, gated on this switch.
			MUSEPI_VISUAL_AUDIT: "1",
		},
		stdio: ["ignore", "pipe", "pipe"],
	},
);
let stderr = "";
child.stderr?.on("data", chunk => {
	stderr = (stderr + String(chunk)).slice(-4000);
});
let exited = false;
child.on("exit", () => {
	exited = true;
});

async function findTarget(): Promise<{ webSocketDebuggerUrl: string }> {
	const portFile = path.join(userDataDir, "DevToolsActivePort");
	for (let i = 0; i < 120 && !exited; i++) {
		try {
			const port = Number(fs.readFileSync(portFile, "utf8").split(/\r?\n/)[0]);
			if (Number.isInteger(port) && port > 0) {
				const res = await fetch(`http://127.0.0.1:${port}/json/list`);
				if (res.ok) {
					const targets = (await res.json()) as { type: string; webSocketDebuggerUrl?: string }[];
					const page = targets.find(t => t.type === "page" && t.webSocketDebuggerUrl);
					if (page?.webSocketDebuggerUrl) return { webSocketDebuggerUrl: page.webSocketDebuggerUrl };
				}
			}
		} catch {
			// Electron has not published its endpoint yet.
		}
		await sleep(200);
	}
	throw new Error(`Electron CDP did not start. ${stderr}`);
}

// ── Minimal CDP client (page target) ───────────────────────────────────────
class Cdp {
	/** Renderer exceptions seen while attached. */
	static readonly errors: string[] = [];
	#ws: WebSocket;
	#seq = 0;
	#pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();

	static async open(url: string): Promise<Cdp> {
		const ws = new WebSocket(url);
		await new Promise((resolve, reject) => {
			ws.addEventListener("open", resolve, { once: true });
			ws.addEventListener("error", reject, { once: true });
		});
		return new Cdp(ws);
	}

	private constructor(ws: WebSocket) {
		this.#ws = ws;
		ws.addEventListener("message", event => {
			const msg = JSON.parse(String(event.data)) as {
				id?: number;
				method?: string;
				params?: {
					exceptionDetails?: { text?: string; exception?: { description?: string } };
					type?: string;
					args?: { value?: unknown; description?: string }[];
				};
				result?: unknown;
				error?: { message: string };
			};
			if (msg.id === undefined) {
				if (msg.method === "Runtime.exceptionThrown") {
					const details = msg.params?.exceptionDetails;
					Cdp.errors.push(details?.exception?.description ?? details?.text ?? "unknown exception");
				}
				// React error boundaries log through `console.error`, not
				// `exceptionThrown`; without this the shell's recovery screen
				// looks like a layout regression.
				if (msg.method === "Runtime.consoleAPICalled" && msg.params?.type === "error") {
					const text = (msg.params.args ?? [])
						.map(arg => (typeof arg.value === "string" ? arg.value : (arg.description ?? "")))
						.join(" ");
					Cdp.errors.push(`console.error: ${text}`);
				}
				return;
			}
			const pending = this.#pending.get(msg.id);
			if (!pending) return;
			this.#pending.delete(msg.id);
			if (msg.error) pending.reject(new Error(msg.error.message));
			else pending.resolve(msg.result);
		});
	}

	send<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
		const id = ++this.#seq;
		return new Promise<T>((resolve, reject) => {
			this.#pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
			this.#ws.send(JSON.stringify({ id, method, params }));
		});
	}

	close(): void {
		this.#ws.close();
	}
}

/** Everything the audit reads, evaluated inside the live renderer. */
function measure() {
	const box = (el: Element | null) => {
		if (!el) return null;
		const r = el.getBoundingClientRect();
		return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
	};
	const q = (s: string) => document.querySelector(s);

	// Colors arrive in oklab/oklch, sometimes with an alpha. Paint them on the
	// canvas and read the pixel: parsing those syntaxes by hand mis-read the
	// alpha, and a 6%-tinted glass surface then measured as if it were opaque
	// (a caption on it reported a 1.02 contrast ratio no eye could reproduce).
	const canvas = document.createElement("canvas");
	canvas.width = 1;
	canvas.height = 1;
	const ctx = canvas.getContext("2d", { willReadFrequently: true });
	const sample = (color: string, under?: string): { rgb: string; alpha: number } => {
		if (!ctx) return { rgb: color, alpha: 1 };
		ctx.clearRect(0, 0, 1, 1);
		if (under) {
			ctx.fillStyle = under;
			ctx.fillRect(0, 0, 1, 1);
		}
		ctx.fillStyle = color;
		ctx.fillRect(0, 0, 1, 1);
		const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
		return { rgb: `rgb(${r} ${g} ${b})`, alpha: a / 255 };
	};
	const luminance = (color: string): number => {
		const rgb = sample(color, "#000")
			.rgb.match(/[\d.]+/g)
			?.map(Number) ?? [0, 0, 0];
		const ch = rgb.slice(0, 3).map(v => {
			const s = v / 255;
			return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
		});
		return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
	};
	const contrast = (fg: string, bg: string): number => {
		const a = luminance(fg);
		const b = luminance(bg);
		const [hi, lo] = a > b ? [a, b] : [b, a];
		return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
	};
	const paintedBackground = (el: HTMLElement): string => {
		const page = sample(getComputedStyle(document.body).backgroundColor || "#000", "#000").rgb;
		let node: HTMLElement | null = el;
		while (node) {
			const bg = getComputedStyle(node).backgroundColor;
			// A translucent surface is a tint over the page, not a color of its
			// own: composite it onto the page instead of stopping there.
			if (sample(bg).alpha > 0.02) return sample(bg, page).rgb;
			node = node.parentElement;
		}
		return page;
	};

	const sidebar = q(".gui-pane-side");
	const panel = q(".gui-pane-right--inner");
	const rail = q(".gui-right-rail");
	const chat = q(".gui-chat-column") ?? q(".gui-welcome-card");
	const composer = q(".gui-composer-frame");
	const frost = q(".gui-composer-frame .gui-liquid-glass-frost");
	const warp = q(".gui-composer-frame .gui-liquid-glass-warp");
	const composerBox = box(composer);
	const frostBox = box(frost);

	const captions = [...document.querySelectorAll<HTMLElement>(".gui-pane-right *, .gui-getting-started *")].filter(
		el => (el.textContent ?? "").trim().length > 0 && el.children.length === 0,
	);

	return {
		windowWidth: window.innerWidth,
		windowHeight: window.innerHeight,
		narrowSidebar: q(".gui-main")?.getAttribute("data-narrow-sidebar") === "true",
		sidebar: box(sidebar),
		sidebarVisible: sidebar !== null && getComputedStyle(sidebar).visibility !== "hidden",
		chat: box(chat),
		panel: box(panel),
		panelCollapsed: panel?.classList.contains("gui-pane-right--inner--closed") ?? null,
		panelUsable: panel ? Math.round(panel.getBoundingClientRect().width) >= 120 : null,
		rail: box(rail),
		composer: composerBox,
		composerGlass: {
			hasWarp: warp !== null,
			frostInset: composerBox && frostBox ? composerBox.w - frostBox.w : null,
			warpOverflow: warp ? getComputedStyle(warp).overflow : null,
			frostBlur: frost ? getComputedStyle(frost).backdropFilter : null,
		},
		headerBits: {
			header: box(q(".gui-header")),
			menu: box(q(".gui-header-menu-btn")),
			devCapsule: box(q(".gui-header .gui-openin-capsule")),
			menuOpen: q(".gui-app-menu-list") !== null,
			menuGroups: [...document.querySelectorAll(".gui-app-menu-row--group")].map(el =>
				(el.textContent ?? "").trim(),
			),
			flyouts: document.querySelectorAll(".gui-app-menu--sub").length,
		},
		// What the narrow column actually clips.
		clipped: [...document.querySelectorAll<HTMLElement>(".gui-scene *, .gui-composer-frame *")]
			.filter(el => el.children.length === 0 && (el.textContent ?? "").trim().length > 0)
			.filter(el => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2)
			.slice(0, 6)
			.map(el => ({
				text: (el.textContent ?? "").trim().slice(0, 20),
				clientW: el.clientWidth,
				scrollW: el.scrollWidth,
			})),
		// Text that is hard to read against its own surface (< AA for small copy).
		faintText: captions
			.map(el => ({
				text: (el.textContent ?? "").trim().slice(0, 18),
				size: getComputedStyle(el).fontSize,
				ratio: contrast(getComputedStyle(el).color, paintedBackground(el)),
			}))
			.filter(s => s.ratio < 4.5)
			.slice(0, 6),
		tokens: {
			cardGutter: getComputedStyle(document.documentElement).getPropertyValue("--gui-card-gutter").trim(),
			chatMin: getComputedStyle(document.documentElement).getPropertyValue("--gui-chat-w-min").trim(),
			headerH: getComputedStyle(document.documentElement).getPropertyValue("--gui-header-h").trim(),
		},
	};
}

/** A real press at a point: a synthetic `click()` leaves the pointer elsewhere,
 *  so any later move reads as a fresh gesture. */
async function pressAt(cdp: Cdp, point: { x: number; y: number }): Promise<void> {
	await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y, buttons: 0 });
	await cdp.send("Input.dispatchMouseEvent", {
		type: "mousePressed",
		x: point.x,
		y: point.y,
		button: "left",
		buttons: 1,
		clickCount: 1,
	});
	await cdp.send("Input.dispatchMouseEvent", {
		type: "mouseReleased",
		x: point.x,
		y: point.y,
		button: "left",
		buttons: 0,
		clickCount: 1,
	});
}

const report: { widths: Record<string, unknown>[]; shots: string[] } = { widths: [], shots: [] };

async function waitFor(check: () => Promise<boolean>, timeoutMs: number): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (await check()) return true;
		await sleep(100);
	}
	return false;
}

async function main(): Promise<void> {
	const target = await findTarget();
	const cdp = await Cdp.open(target.webSocketDebuggerUrl);
	await cdp.send("Page.enable");
	await cdp.send("Runtime.enable");

	const evaluate = async <T>(expression: string): Promise<T> => {
		const result = await cdp.send<{ result: { value?: T }; exceptionDetails?: { text: string } }>(
			"Runtime.evaluate",
			{ expression, returnByValue: true, awaitPromise: true },
		);
		if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
		return result.result.value as T;
	};

	// A throwaway profile is a first run: mark the primer done, then reload so
	// the app boots WITH the Runtime domain attached (a boot-time throw would
	// otherwise be invisible and look like a missing header).
	await evaluate(`localStorage.setItem("musepi-gui-onboarding-done", "1")`);
	await cdp.send("Page.reload", { ignoreCache: false });
	await sleep(800);
	for (let i = 0; i < 60; i++) {
		if (await evaluate<boolean>("document.querySelector('.gui-main') !== null")) break;
		await sleep(250);
	}
	await sleep(900);

	for (const width of WIDTHS) {
		// Real window size: emulation does not fire `window.resize`.
		await evaluate<boolean>(`window.electronAPI?.setWindowSize?.(${width}, 900) === true`);

		// Wait for the shell to be RENDERED, then for the columns to settle.
		// "Stable" alone accepts a loading screen: it reports 0:0 twice.
		let previous = "";
		for (let i = 0; i < 60; i++) {
			const snapshot = await evaluate<string>(`(() => {
				const chat = document.querySelector(".gui-chat-column, .gui-welcome-card");
				const composer = document.querySelector(".gui-composer-frame");
				const r = el => (el ? Math.round(el.getBoundingClientRect().width) : 0);
				return r(chat) + ":" + r(composer);
			})()`);
			const [chatWidth, composerWidth] = snapshot.split(":").map(Number);
			if (chatWidth > 0 && composerWidth > 0 && snapshot === previous) break;
			previous = snapshot;
			await sleep(150);
		}
		await sleep(700);

		if (OPEN_MENU) {
			// An occluded Electron window throttles requestAnimationFrame, and
			// the popup becomes visible and hit-testable only after its
			// two-phase enter runs on the next frame. Without a front-most
			// window the menu opens in state but paints at opacity 0 — a run
			// that reads as "the menu is broken" when the tool is at fault.
			await cdp.send("Page.bringToFront");
			const button = await evaluate<{ x: number; y: number } | null>(`(() => {
				const el = document.querySelector(".gui-header-menu-btn");
				if (!(el instanceof HTMLElement)) return null;
				const r = el.getBoundingClientRect();
				return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
			})()`);
			if (button) {
				await pressAt(cdp, button);
				const entered = await waitFor(
					() => evaluate<boolean>(`!!document.querySelector(".gui-menu-popup--entered")`),
					2000,
				);
				if (!entered) console.warn("app menu did not become visible (two-phase enter never ran)");
				await sleep(300);
			}
			if (OPEN_SUB >= 0) {
				const index = Number(argv[OPEN_SUB + 1] ?? 0);
				const row = await evaluate<{ x: number; y: number } | null>(`(() => {
					const rows = [...document.querySelectorAll(".gui-app-menu-row--group")];
					const el = rows[${index}];
					if (!(el instanceof HTMLElement)) return null;
					const r = el.getBoundingClientRect();
					return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
				})()`);
				if (row) {
					await pressAt(cdp, row);
					const flyout = await waitFor(
						() => evaluate<boolean>(`!!document.querySelector(".gui-app-menu--sub.gui-menu-popup--entered")`),
						2000,
					);
					if (!flyout) console.warn("group flyout did not become visible");
					await sleep(400);
				}
			}
		}

		const shot = path.join(outDir, `shell-${width}.png`);
		const { data } = await cdp.send<{ data: string }>("Page.captureScreenshot", { format: "png" });
		fs.writeFileSync(shot, Buffer.from(data, "base64"));
		report.shots.push(shot);

		const metrics = await evaluate<Record<string, unknown>>(`(${measure.toString()})()`);
		report.widths.push({ requested: width, ...metrics });
		console.log(`\n=== ${width}px ===`);
		console.log(JSON.stringify(metrics, null, 2));
	}

	fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 2));
	cdp.close();

	if (Cdp.errors.length > 0) {
		console.error(`\nrenderer exceptions: ${Cdp.errors.length}`);
		for (const message of Cdp.errors.slice(0, 3)) console.error(message.split("\n").slice(0, 6).join("\n"));
		process.exitCode = 1;
	}
}

function stop(): void {
	if (exited) return;
	if (process.platform === "win32")
		spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
	else child.kill("SIGKILL");
}

try {
	await main();
} catch (error) {
	console.error("visual-audit failed:", error);
	process.exitCode = 1;
} finally {
	stop();
	await sleep(600);
}
process.exit(process.exitCode ?? 0);
