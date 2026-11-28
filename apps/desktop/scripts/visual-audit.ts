#!/usr/bin/env bun
/**
 * Visual hierarchy audit of the real desktop shell.
 *
 * Launches the packaged Electron build against a THROWAWAY profile (its own
 * user data and `PI_CONFIG_DIR`, so no real session store is read or written),
 * then drives the live window through the widths the shell actually has to
 * handle. At each width it captures a screenshot and measures the hierarchy the
 * design doc states: which surfaces are cards, what overlaps what, whether the
 * composer's glass sits inside its own boundary, and whether the three columns
 * keep readable widths.
 *
 * Measurements are the deliverable, screenshots are the evidence beside them —
 * "it looks cramped" is a guess, `column 271px < MIN_CHAT_WIDTH 320` is a cause.
 *
 * usage: bun apps/desktop/scripts/visual-audit.ts [--width 1440,1100,900,760]
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(scriptDir, "..");
const outDir = process.env.MUSEPI_VISUAL_AUDIT_OUT
	? path.resolve(process.env.MUSEPI_VISUAL_AUDIT_OUT)
	: path.join(desktopDir, ".tmp", "visual-audit");
const userDataDir = path.join(outDir, "user-data");
const require = createRequire(path.join(desktopDir, "package.json"));
const electronPath = require("electron");
const puppeteer = require("puppeteer-core");

const argv = process.argv.slice(2);
const widthFlag = argv.indexOf("--width");
const WIDTHS = (widthFlag >= 0 ? argv[widthFlag + 1] : "1440,1180,980,800").split(",").map(Number);

fs.mkdirSync(outDir, { recursive: true });
fs.rmSync(userDataDir, { recursive: true, force: true });
const report: { widths: Record<string, unknown>[]; shots: string[] } = { widths: [], shots: [] };

const child = spawn(electronPath, [".", "--no-sandbox"], {
	cwd: desktopDir,
	env: {
		...process.env,
		ELECTRON_RUN_AS_NODE: undefined,
		MUSEPI_CDP_PORT: "0",
		MUSEPI_VISUAL_AUDIT: "1",
		MUSEPI_GUI_USER_DATA: userDataDir,
		PI_CONFIG_DIR: path.join(userDataDir, "musepi"),
	},
	stdio: ["ignore", "pipe", "pipe"],
});
let stderr = "";
child.stderr.on("data", chunk => {
	stderr = (stderr + chunk.toString()).slice(-4000);
});
let exited = false;
child.on("exit", () => {
	exited = true;
});

async function findCdpPort() {
	const file = path.join(userDataDir, "DevToolsActivePort");
	for (let i = 0; i < 120 && !exited; i++) {
		try {
			const port = Number(fs.readFileSync(file, "utf8").split(/\r?\n/)[0]);
			if (Number.isInteger(port) && port > 0) {
				const res = await fetch(`http://127.0.0.1:${port}/json/version`);
				if (res.ok) return port;
			}
		} catch {
			// not published yet
		}
		await new Promise(r => setTimeout(r, 200));
	}
	throw new Error(`Electron CDP did not start. ${stderr}`);
}

/** Everything the audit reads, evaluated inside the live renderer. */
function measure() {
	const box = (el: Element | null) => {
		if (!el) return null;
		const r = el.getBoundingClientRect();
		return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
	};
	const q = (s: string) => document.querySelector(s);
	const sidebar = q(".gui-pane-side");
	const chatCol = q(".gui-chat-column, .gui-welcome-card, .gui-float-card");
	const docked =
		sidebar && getComputedStyle(sidebar).visibility !== "hidden" && sidebar.getBoundingClientRect().width > 40;
	const chat = q(".gui-chat-column") ?? q(".gui-welcome-card");
	const panel = q(".gui-pane-right--inner");
	const rail = q(".gui-right-rail");
	const composer = q(".gui-composer-frame");
	const frost = q(".gui-composer-frame .gui-liquid-glass-frost");
	const warp = q(".gui-composer-frame .gui-liquid-glass-warp");

	// Overlap probe: does the composer's own glass box stay inside the frame?
	const composerBox = box(composer);
	const frostBox = box(frost);
	const frostInset = composerBox && frostBox ? composerBox.w - frostBox.w : null;

	// Contrast of every small text run against its own card: a "needs a session
	// first" caption that reads as disabled is a hierarchy defect, and the ratio
	// is the honest measure of it.
	// Colors arrive in oklab/oklch here, so parse nothing: paint the value onto a
	// canvas once and read the pixel. That resolves every color space the engine
	// supports, which is the only honest way to compare two of them.
	const canvas = document.createElement("canvas");
	canvas.width = 1;
	canvas.height = 1;
	const ctx = canvas.getContext("2d", { willReadFrequently: true });
	const asRgb = (color: string): [number, number, number] => {
		if (!ctx) return [0, 0, 0];
		ctx.clearRect(0, 0, 1, 1);
		ctx.fillStyle = color;
		ctx.fillRect(0, 0, 1, 1);
		const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
		return [r, g, b];
	};
	const luminance = (color: string): number => {
		const [r, g, b] = asRgb(color).map(v => {
			const s = v / 255;
			return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
		});
		return 0.2126 * r + 0.7152 * g + 0.0722 * b;
	};
	const contrast = (fg: string, bg: string): number => {
		const a = luminance(fg);
		const b = luminance(bg);
		const [hi, lo] = a > b ? [a, b] : [b, a];
		return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
	};
	// Walk up to the first ancestor that actually paints a background: the tile
	// is transparent and the card behind it is the real backdrop.
	const paintedBackground = (el: HTMLElement): string => {
		const card = el.closest<HTMLElement>("[class*='card'], [class*='tile'], button, a") ?? el.parentElement;
		let node: HTMLElement | null = card;
		while (node) {
			const bg = getComputedStyle(node).backgroundColor;
			const [, a] = bg
				.match(/[\d.]+/g)
				?.slice(3)
				.map(Number) ?? [0, 1];
			if (bg !== "transparent" && !(a === 0)) return bg;
			node = node.parentElement;
		}
		return getComputedStyle(document.body).backgroundColor;
	};
	const captions = [...document.querySelectorAll<HTMLElement>(".gui-pane-right *")].filter(el => {
		const text = (el.textContent ?? "").trim();
		return text.length > 0 && text.length < 24 && el.children.length === 0;
	});
	const faintSamples = captions
		.map(el => {
			const style = getComputedStyle(el);
			const bg = paintedBackground(el);
			return {
				text: (el.textContent ?? "").trim(),
				color: style.color,
				size: style.fontSize,
				bg,
				ratio: contrast(style.color, bg),
			};
		})
		.slice(0, 14);

	return {
		windowWidth: window.innerWidth,
		windowHeight: window.innerHeight,
		narrowSidebar: q(".gui-main")?.getAttribute("data-narrow-sidebar") === "true",
		sidebar: box(sidebar),
		sidebarVisible: docked,
		chat: box(chat),
		chatColumnCount: document.querySelectorAll(".gui-chat-column").length,
		panel: box(panel),
		panelCollapsed: q(".gui-pane-right--inner")?.classList.contains("gui-pane-right--inner--closed") ?? null,
		rail: box(rail),
		composer: composerBox,
		composerGlass: {
			hasWarp: warp !== null,
			frostInset,
			warpOverflow: warp ? getComputedStyle(warp).overflow : null,
			frostBlur: frost ? getComputedStyle(frost).backdropFilter : null,
		},
		// The companion orb is absolutely positioned inside the composer column;
		// if its box crosses into the panel, it draws over another column's card.
		pet: box(q(".gui-composer-pet")),
		petOverlapsPanel: (() => {
			const pet = q(".gui-composer-pet");
			const pb = box(panel);
			const petBox = box(pet);
			if (!pb || !petBox) return null;
			const overlapX = Math.min(petBox.x + petBox.w, pb.x + pb.w) - Math.max(petBox.x, pb.x);
			return overlapX > 0 ? Math.round(overlapX) : 0;
		})(),
		// Anything painting above the composer that is not part of it.
		composerOverlaps: [...document.querySelectorAll<HTMLElement>("body *")]
			.filter(el => {
				const r = el.getBoundingClientRect();
				const c = composerBox;
				if (!c || r.width < 24 || r.height < 24) return false;
				if (el.contains(q(".gui-composer-frame") as Node) || q(".gui-composer-frame")?.contains(el)) return false;
				if (getComputedStyle(el).position !== "absolute" && getComputedStyle(el).position !== "fixed") return false;
				const ox = Math.min(r.right, c.x + c.w) - Math.max(r.left, c.x);
				const oy = Math.min(r.bottom, c.y + c.h) - Math.max(r.top, c.y);
				return ox > 40 && oy > 20;
			})
			.slice(0, 5)
			.map(el => ({ cls: el.className.toString().slice(0, 60), ...box(el) })),
		// Clipped / overflowing text: a label wider than the box that holds it is
		// the visible form of "this column is too narrow".
		clipped: [...document.querySelectorAll<HTMLElement>(".gui-scene *, .gui-composer-frame *")]
			.filter(el => {
				if (el.children.length > 0) return false;
				const text = (el.textContent ?? "").trim();
				if (text.length === 0) return false;
				return el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0;
			})
			.slice(0, 6)
			.map(el => ({
				text: (el.textContent ?? "").trim().slice(0, 24),
				clientW: el.clientWidth,
				scrollW: el.scrollWidth,
			})),
		// The welcome card's own children, to catch a card narrower than its copy.
		welcomeCard: box(q(".gui-welcome-card, .gui-scene-welcome .gui-liquid-glass")),
		// The model prompt row: a fixed-width CTA inside a flex row leaves the
		// copy a sliver once the chat column is narrow.
		promptRow: (() => {
			const row = q(".gui-welcome-card, .gui-scene-welcome");
			const cta = [...document.querySelectorAll<HTMLElement>("button, a")].find(el =>
				(el.textContent ?? "").includes("去添加模型"),
			);
			if (!cta) return null;
			const copy = cta.parentElement?.querySelector<HTMLElement>("p, span, div");
			return { cta: box(cta), copy: box(copy ?? null), rowDocked: q(".gui-session-info--dock") !== null };
		})(),
		// Collapsed surfaces still report a box; a panel that folded to 1–2px is
		// not usable, and a chip the companion orb covers cannot be clicked.
		panelUsable: (() => {
			const pb = box(panel);
			return pb ? pb.w >= 120 : null;
		})(),
		// Chip row vs orb: the orb is absolutely placed at the row's right end, so
		// on a narrow column it lands on top of the last chip instead of beside it.
		petVsChips: (() => {
			const pet = box(q(".gui-composer-pet"));
			if (!pet) return null;
			// What sits UNDER the orb's centre, ignoring the orb's own subtree.
			const under: string[] = [];
			for (const [dx, dy] of [
				[0.5, 0.5],
				[0.2, 0.5],
				[0.8, 0.5],
				[0.5, 0.85],
			]) {
				const el = document.elementFromPoint(pet.x + pet.w * dx, pet.y + pet.h * dy);
				const cls = el && !el.closest(".gui-composer-pet") ? el.className?.toString().slice(0, 40) : null;
				if (cls) under.push(cls);
			}
			return { pet, under };
		})(),
		headerBits: {
			menu: box(q(".gui-header-menu-btn")),
			devCapsule: box(q(".gui-header .gui-openin-capsule")),
			notif: box(q(".gui-header .gui-notif-center, .gui-header [aria-label*='通知']")),
			header: box(q(".gui-header")),
			spacer: box(q(".gui-header-spacer")),
		},
		// The panel's own width style, to tell "clamped" from "clamped then reset".
		panelStyleWidth: q(".gui-pane-right--inner") ? (q(".gui-pane-right--inner") as HTMLElement).style.width : null,
		panelResizeSeam: getComputedStyle(document.documentElement).getPropertyValue("--gui-pane-resize-seam").trim(),
		faintText: faintSamples,
		tokens: {
			cardGutter: getComputedStyle(document.documentElement).getPropertyValue("--gui-card-gutter").trim(),
			minChat: getComputedStyle(document.documentElement).getPropertyValue("--gui-chat-w-min").trim(),
			headerH: getComputedStyle(document.documentElement).getPropertyValue("--gui-header-h").trim(),
		},
	};
}

/** Minimal CDP client: the page target exposes Runtime/Page/Emulation only. */
class Cdp {
	#ws;
	#seq = 0;
	#pending = new Map();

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
			const msg = JSON.parse(String(event.data)) as { id?: number; result?: unknown; error?: { message: string } };
			if (msg.id === undefined) return;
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

const main = async () => {
	const port = await findCdpPort();
	let targets: { type: string; url: string; webSocketDebuggerUrl: string }[] = [];
	for (let i = 0; i < 120; i++) {
		targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as typeof targets;
		if (targets.some(t => t.type === "page" && t.webSocketDebuggerUrl)) break;
		await new Promise(r => setTimeout(r, 200));
	}
	const target = targets.find(t => t.type === "page" && t.webSocketDebuggerUrl);
	if (!target) throw new Error(`no renderer target: ${JSON.stringify(targets)}`);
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

	// A throwaway profile is a first run, and the first-run overlay covers the
	// shell. Mark it done before the app reads it, so the audit sees the real
	// workspace instead of the primer.
	await evaluate(`localStorage.setItem("musepi-gui-onboarding-done", "1")`);
	await cdp.send("Page.reload", { ignoreCache: false });
	await new Promise(r => setTimeout(r, 800));

	// The shell mounts asynchronously (session store read, glass filter build).
	for (let i = 0; i < 60; i++) {
		if (await evaluate<boolean>("document.querySelector('.gui-main') !== null")) break;
		await new Promise(r => setTimeout(r, 250));
	}
	await new Promise(r => setTimeout(r, 1200));

	for (const width of WIDTHS) {
		// Resize the REAL window (audit-only IPC). Emulation changes the viewport
		// without firing `window.resize`, which is what the shell's narrow layout
		// listens to, so an emulated run measures a state the product never enters.
		await evaluate<boolean>(`window.electronAPI?.setWindowSize?.(${width}, 900) === true`);
		// Wait for the shell to be RENDERED and then for the columns to stop
		// moving. "Stable" alone is not enough: a scene that has not mounted yet
		// reports 0:0 twice and the loop would accept a loading screen as final
		// (measured: a 900px run captured the splash, a 1px panel and no orb).
		let previous = "";
		for (let i = 0; i < 60; i++) {
			const snapshot = await evaluate<string>(
				`(() => {
					const chat = document.querySelector(".gui-chat-column, .gui-welcome-card");
					const panel = document.querySelector(".gui-pane-right--inner");
					const composer = document.querySelector(".gui-composer-frame");
					const r = el => (el ? Math.round(el.getBoundingClientRect().width) : 0);
					return r(chat) + ':' + r(panel) + ':' + r(composer);
				})()`,
			);
			const [chatWidth, , composerWidth] = snapshot.split(":").map(Number);
			const rendered = chatWidth > 0 && composerWidth > 0;
			if (rendered && snapshot === previous) break;
			previous = snapshot;
			await new Promise(r => setTimeout(r, 150));
		}
		// The narrow-window class is decided from a resize handler, so the render settles a beat after the columns do.
		await new Promise(r => setTimeout(r, 900));
		const shot = path.join(outDir, `shell-${width}.png`);
		const { data } = await cdp.send<{ data: string }>("Page.captureScreenshot", { format: "png" });
		fs.writeFileSync(shot, Buffer.from(data, "base64"));
		report.shots.push(shot);
		const metrics = await evaluate<Record<string, unknown>>(`(${measure.toString()})()`);
		console.error(
			`  measured ${width}: innerWidth=${(metrics as { windowWidth: number }).windowWidth} narrow=${(metrics as { narrowSidebar: boolean }).narrowSidebar}`,
		);
		report.widths.push({ requested: width, ...metrics });
		console.log(`
=== ${width}px ===`);
		console.log(JSON.stringify(metrics, null, 2));
	}

	fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 2));
	cdp.close();
};

const stop = () => {
	if (exited) return;
	if (process.platform === "win32")
		spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
	else child.kill("SIGKILL");
};

try {
	await main();
} catch (error) {
	console.error("visual-audit failed:", error);
	process.exitCode = 1;
} finally {
	stop();
	await new Promise(r => setTimeout(r, 600));
}
process.exit(process.exitCode ?? 0);
