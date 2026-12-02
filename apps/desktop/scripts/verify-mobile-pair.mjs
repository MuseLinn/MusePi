#!/usr/bin/env bun
/**
 * End-to-end: pair a phone the way a person does, then use the app.
 *
 * Every other check in this repo proves one half in isolation — the pair
 * endpoint answers (daemon test), the connect card lays out (probe) — and
 * neither proves the phone's own wiring: that `pair.resolve` yields a link
 * this client can actually open, that the welcome frame arrives, and that a
 * prompt sent afterwards lands on a session.
 *
 * So this drives the REAL client at a phone's width against a REAL daemon,
 * and asserts on the DOM a user would see.
 *
 *   # terminal 1 — isolated, never the user's daemon
 *   PI_CODING_AGENT_DIR=$PWD/.tmp/pair-e2e/agent \
 *   MUSEPI_DAEMON_DIR=$PWD/.tmp/pair-e2e/daemon \
 *     bun packages/coding-agent/src/musepi.ts serve --port 8399
 *
 *   # terminal 2
 *   bun apps/desktop/scripts/verify-mobile-pair.mjs --daemon-port 8399
 *
 * The daemon half (share + 6-digit code) is minted over the same RPC the
 * desktop GUI uses, so the code this script types is a real one.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../..");

const args = process.argv.slice(2);
const flag = (name, fallback) => {
	const index = args.indexOf(name);
	return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const DAEMON_PORT = Number(flag("--daemon-port", "8399"));
const APP_DIR = resolve(REPO_ROOT, flag("--app", "apps/mobile/dist"));
const SHOTS = resolve(REPO_ROOT, flag("--shots", ".tmp/verify-mobile-pair"));
const CHROME = flag(
	"--chrome",
	[
		process.env.MUSEPI_CHROME,
		"C:/Program Files/Google/Chrome/Application/chrome.exe",
		"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
	].find(file => file && existsSync(file)) ?? "",
);

if (!CHROME) {
	console.error("verify:mobile-pair: no Chrome/Edge found (pass --chrome <path>)");
	process.exit(2);
}
if (!existsSync(resolve(APP_DIR, "index.html"))) {
	console.error(`verify:mobile-pair: ${APP_DIR} is not built`);
	console.error("  run `cd apps/mobile && bun run sync` first (it builds client-core and lays out dist/)");
	process.exit(2);
}
mkdirSync(SHOTS, { recursive: true });

const checks = [];
const record = (name, ok, detail) => {
	checks.push({ name, ok, detail });
	console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
	return ok;
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitFor(fn, description, timeoutMs = 20_000) {
	const started = Date.now();
	for (;;) {
		const value = await fn();
		if (value) return value;
		if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${description}`);
		await sleep(150);
	}
}

/** Mint a share and a pair code over the daemon's browser RPC. */
async function mintCode() {
	const ws = new WebSocket(`ws://127.0.0.1:${DAEMON_PORT}`);
	const pending = new Map();
	let seq = 0;
	const call = (method, params = {}) =>
		new Promise((res, rej) => {
			const id = ++seq;
			pending.set(id, { res, rej });
			ws.send(JSON.stringify({ id, method, params }));
		});
	ws.onmessage = event => {
		let msg;
		try {
			msg = JSON.parse(String(event.data));
		} catch {
			return;
		}
		const waiter = pending.get(msg.id);
		if (!waiter) return;
		pending.delete(msg.id);
		if (msg.error) waiter.rej(new Error(msg.error.message ?? "rpc error"));
		else waiter.res(msg.result);
	};
	await new Promise((res, rej) => {
		ws.onopen = res;
		ws.onerror = () => rej(new Error(`daemon not reachable on :${DAEMON_PORT}`));
	});
	const started = await call("collab.start", { mode: "workspace" });
	// Bots the lane must show. They have never spoken, which is exactly the
	// case the sheet exists for — a bot with a session is already reachable
	// through the session list.
	for (const bot of [
		{ id: "e2e-alpha", name: "Alpha", color: "#d97706" },
		{ id: "e2e-beta", name: "Beta", color: "#2563eb" },
	]) {
		await call("bot.upsert", bot).catch(() => {});
	}
	const pair = await call("collab.pair.generate", {});
	ws.close();
	return { webLink: started.webLink, link: started.link, code: pair.code, lanPort: pair.lanPort };
}

const minted = await mintCode();
record("daemon mints a share and a 6-digit code", /^\d{6}$/.test(minted.code), `code ${minted.code}`);

// Serve the phone bundle ourselves. The daemon's `--web-port` serves the
// DESKTOP host renderer (it paints the session directory, not the connect
// guide), so pointing the phone at it measures a surface a phone never runs.
const MIME = {
	".css": "text/css; charset=utf-8",
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".png": "image/png",
	".svg": "image/svg+xml",
	".webmanifest": "application/manifest+json",
	".webp": "image/webp",
	".woff2": "font/woff2",
};
const server = Bun.serve({
	port: 0,
	hostname: "127.0.0.1",
	fetch(request) {
		const pathname = decodeURIComponent(new URL(request.url).pathname);
		const file = resolve(APP_DIR, `.${pathname === "/" ? "/index.html" : pathname}`);
		// Anything outside the bundle is a path the phone should never request.
		if (!file.startsWith(APP_DIR) || !existsSync(file)) return new Response("not found", { status: 404 });
		const ext = file.slice(file.lastIndexOf("."));
		return new Response(Bun.file(file), {
			headers: { "content-type": MIME[ext] ?? "application/octet-stream" },
		});
	},
});
const APP_URL = `http://127.0.0.1:${server.port}/`;
/**
 * Where the APP under test is loaded from.
 *
 * It must be a secure origin. `crypto.subtle` exists only on https/localhost;
 * the link is `wss://`, and on plain http the client silently degrades to
 * plaintext sealing that a wss room cannot answer — the app then sits in
 * "reconnecting" forever. A phone never hits that path: its bundle comes from
 * the relay over TLS, so the relay's own `/mobile.html` is the honest origin.
 */
const SECURE_APP_URL = `${minted.webLink.split("#")[0]}mobile.html`;

const browser = await puppeteer.launch({
	executablePath: CHROME,
	headless: true,
	// The share's TLS relay uses a self-signed cert that covers the LAN
	// address; a phone accepts it once from the browser warning. Accepting it
	// here is the same decision made once, not a bypass of a real failure.
	args: ["--no-sandbox", "--disable-dev-shm-usage", "--force-color-profile=srgb", "--ignore-certificate-errors"],
});

let exitCode = 0;
try {
	const page = await browser.newPage();
	// A phone, not a narrow desktop window: the shell branches on touch and on
	// a coarse pointer, so the emulation has to be set, not just the width.
	await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
	await page.setUserAgent(
		"Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36",
	);
	const errors = [];
	page.on("pageerror", error => errors.push(String(error)));

	await page.goto(SECURE_APP_URL, { waitUntil: "domcontentloaded", timeout: 60_000 });
	// The renderer is a large bundle; the connect card is the first thing it paints.
	const card = await waitFor(() => page.$(".sh-connect"), "the connect screen", 45_000);
	record("the phone lands on the connect screen", Boolean(card));

	const firstShot = resolve(SHOTS, "01-connect.png");
	await page.screenshot({ path: firstShot });
	writeFileSync(resolve(SHOTS, "connect.png"), "");
	record("connect screen captured", existsSync(firstShot));

	// Open the pair-code route the way a person does: tap the row.
	const opened = await page.evaluate(() => {
		const rows = [...document.querySelectorAll("button.sh-connect-method")];
		const row = rows.find(node => (node.textContent ?? "").includes("配对码"));
		if (!row) return false;
		row.click();
		return true;
	});
	record("the pair-code row is reachable and tappable", opened);

	const input = await waitFor(
		() => page.$('input[inputmode="numeric"]'),
		"the pair-code input",
		10_000,
	).catch(() => null);
	record("the pair-code input appears when the row opens", Boolean(input));

	if (input) {
		// Type like a person: focus, then digits. A Ctrl+A first was the
		// problem here — modifier chords do not reach a page reliably under
		// touch emulation, and the controlled input stayed empty while the
		// address field (plain focus + type) filled correctly.
		await page.focus('input[inputmode="numeric"]');
		await page.keyboard.type(minted.code, { delay: 25 });

		// The address field is the second input in the same row. A person
		// reading the dialog types the host the desktop showed them; leaving it
		// empty keeps the submit disabled, which is correct behaviour and must
		// not be mistaken for a failed pairing.
		const hostFilled = await page.evaluate(address => {
			const form = document.querySelector("form.sh-connect-pair");
			const host = form?.querySelectorAll("input")[1];
			if (!(host instanceof HTMLInputElement)) return false;
			// The controlled input reacts to the native setter plus an input
			// event; assigning `.value` alone leaves React's state unchanged and
			// the submit stays disabled.
			const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
			setter?.call(host, address);
			host.dispatchEvent(new Event("input", { bubbles: true }));
			return true;
		}, `127.0.0.1:${minted.lanPort}`);
		record("the computer's address can be typed in", hostFilled);
		// React needs the controlled state to settle before the button re-enables.
		await sleep(300);
		await page.screenshot({ path: resolve(SHOTS, "02-code-entered.png") });

		const codeValue = await page.$eval('input[inputmode="numeric"]', node => node.value);
		record("the typed code reaches the field", codeValue === minted.code, `field=${codeValue}`);

		// Submit the form itself — the button is the form's own child, so a
		// person's tap lands here and not on some other "connect" label.
		const submitState = await page.evaluate(() => {
			const form = document.querySelector("form.sh-connect-pair");
			const button = form?.querySelector("button[type=submit]");
			return {
				found: Boolean(button),
				disabled: button instanceof HTMLButtonElement ? button.disabled : null,
				values: form ? [...form.querySelectorAll("input")].map(input => input.value) : [],
			};
		});
		const submitted = await page.evaluate(() => {
			const button = document.querySelector("form.sh-connect-pair button[type=submit]");
			if (!(button instanceof HTMLButtonElement) || button.disabled) return false;
			button.click();
			return true;
		});
		record(
			"the pair form accepts the typed code and host",
			submitted,
			submitted ? "" : `disabled=${submitState.disabled} values=${JSON.stringify(submitState.values)}`,
		);

		// Paired = the connect card is GONE **and** something took its place.
		// Checking only that the card left accepted a blank page: the shell
		// unmounts the card first, so for a moment that is the only thing true,
		// and an assertion written on it alone passed on a white screen.
		const paired = await waitFor(
			async () => {
				const gone = (await page.$(".sh-connect")) === null;
				const content = await page.evaluate(() => {
					const shell = document.querySelector(".sh-app, .sh-tabbar, .sh-header, .sh-transcript");
					const dot = document.querySelector(".sh-dot")?.className ?? "";
					const text = (document.body.innerText ?? "").trim();
					return {
						shell: Boolean(shell),
						settled: dot.includes("sh-dot-workspace") || dot.includes("sh-dot-live"),
						textLength: text.length,
					};
				});
				return gone && content.shell && content.settled && content.textLength > 0;
			},
			"the paired shell to settle on a live session",
			45_000,
		).catch(() => false);

		const after = await page.evaluate(() => ({
			card: Boolean(document.querySelector(".sh-connect")),
			shell: Boolean(document.querySelector(".sh-app, .sh-tabbar, .sh-header")),
			// A paired guest reaches `workspace`/`live`; `reconnecting` means the
			// socket never settled, which used to be invisible behind a "shell
			// rendered" check.
			phase: document.querySelector(".sh-dot")?.className ?? "",
			textLength: (document.body.innerText ?? "").trim().length,
		}));
		const settled = after.phase.includes("sh-dot-workspace") || after.phase.includes("sh-dot-live");
		record(
			"the phone pairs into a live session, not a blank or reconnecting page",
			Boolean(paired) && settled,
			Boolean(paired) && settled ? "" : `card=${after.card} phase=${after.phase} text=${after.textLength}`,
		);
		if (!paired) {
			const errorText = await page.$eval(".sh-connect-error, [role=alert]", n => n.textContent?.trim() ?? "").catch(
				() => "",
			);
			if (errorText) console.log(`    screen error: ${errorText}`);
		}

		await page.screenshot({ path: resolve(SHOTS, "03-paired.png"), fullPage: false });

		// ── The bot lane, on the phone ──────────────────────────────────────
		// The sheet is the only place a phone can reach a bot at all: the
		// directory frame carries sessions, not identities. It must list bots
		// that have never spoken, and it must be reachable — a title that
		// silently degrades to a plain span (which it did whenever the
		// workspace list was null) leaves the whole lane unreachable with no
		// error anywhere.
		if (paired) {
			const sheetOpened = await page.evaluate(() => {
				const trigger = document.querySelector(".sh-title-btn");
				if (!trigger) return false;
				trigger.click();
				return true;
			});
			record("the session sheet is reachable from the header", sheetOpened);

			// The lane is fetched when the sheet opens, so the rows arrive one
			// RPC later; reading immediately measured the empty first paint.
			const lane = await waitFor(
				async () => {
					const probe = await page.evaluate(() => ({
						rows: document.querySelectorAll("[data-lane-identity]").length,
						avatars: document.querySelectorAll(".ss-item-avatar").length,
						createBot: document.querySelectorAll("[data-lane-action=create-bot]").length,
					}));
					return probe.rows > 0 ? probe : null;
				},
				"the lane rows",
				15_000,
			).catch(() => ({ rows: 0, avatars: 0, createBot: 0 }));
			record(
				"the lane lists bots that have never spoken",
				lane.rows > 0,
				`rows=${lane.rows} avatars=${lane.avatars}`,
			);
			record("a bot can be created from the phone", lane.createBot > 0);
			await page.screenshot({ path: resolve(SHOTS, "04-bot-lane.png") });
		
	// ── Every panel, opened at phone width ───────────────────────────────
	// The panels are reachable from the header's menu, and nothing has ever
	// rendered them at a phone's width. This records what each one looks like
	// and whether it overflows, so a "the phone feels thin" report can be
	// answered with a list rather than an opinion. Set PANEL_AUDIT=1 to write
	// the screenshots; the measurements print either way.
	{
		// Read the menu first, then drive the audit from what it actually holds.
		// A positional mapping broke as soon as the menu legitimately dropped an
		// empty entry: every later panel was measured under the wrong name.
		const menuLabels = await page.evaluate(async () => {
			const wait = ms => new Promise(r => setTimeout(r, ms));
			const icons = [...document.querySelectorAll(".sh-header button.sh-btn-icon")];
			const trigger = icons.find(n => /panel|面板/i.test(n.getAttribute("aria-label") ?? n.title ?? "")) ?? icons[0];
			if (!trigger) return [];
			trigger.dispatchEvent(new MouseEvent("click", { bubbles: true }));
			for (let step = 0; step < 12; step++) {
				await wait(150);
				const items = [...document.querySelectorAll(".sh-panel-menu-item")];
				if (items.length > 0) {
					const labels = items.map(n => n.textContent.trim());
					// close again so the first panel open starts from a clean state
					trigger.dispatchEvent(new MouseEvent("click", { bubbles: true }));
					return labels;
				}
			}
			return [];
		});
		console.log(`  panel menu: ${JSON.stringify(menuLabels)}`);
		const PANELS = menuLabels.map((label, index) => ({ label, index }));
		for (const { label, index } of PANELS) {
				const opened = await page.evaluate(async index => {
				const wait = ms => new Promise(r => setTimeout(r, ms));
				const labelsOf = () => [...document.querySelectorAll("button")].map(n => n.getAttribute("aria-label") ?? n.title ?? "").filter(Boolean);
				// Match the trigger by SHAPE, not by its label: the aria-label is
				// translated (「面板」 in zh-CN), so an English match found nothing and
				// every panel reported "not opened" while the menu worked fine.
				const report = { labels: labelsOf(), menuItems: 0, clicked: false };
				const icons = [...document.querySelectorAll(".sh-header button.sh-btn-icon")];
				const trigger = icons.find(n => /panel|面板/i.test(n.getAttribute("aria-label") ?? n.title ?? "")) ?? icons[0];
				if (!trigger) return report;
				trigger.dispatchEvent(new MouseEvent("click", { bubbles: true }));
				report.clicked = true;
				for (let step = 0; step < 12; step++) {
					await wait(150);
					const all = [...document.querySelectorAll(".sh-panel-menu-item")];
					report.menuItems = all.length;
					// The menu's items are translated as well, so the audit maps a
					// stable index to the label it reports; the order is the one the
					// header defines (PANEL_MENU_GROUPS).
					// HeaderBar defines three GROUPS —
					//   [board, scheduled, files, dock], [marketplace, voice], [settings]
					// — and querySelectorAll flattens them into that order. An
					// earlier list here followed the buttons' definition order
					// instead, so "marketplace" selected the dock slot and reported
					// an empty panel: the measurement was wrong, not the panel.
					const item = all[index];
					if (!item) continue;
					item.dispatchEvent(new MouseEvent("click", { bubbles: true }));
					// Let the panel mount AND settle before the caller measures or
					// screenshots. The sheet above the menu also closes on this
					// click, and capturing before it finishes leaves the sheet in
					// the shot while the measurement reads the panel underneath.
					await wait(2600);
					report.opened = index;
					report.itemCount = all.length;
					report.itemTexts = all.map(n => n.textContent.trim());
					return report;
				}
				return report;
			}, index);
			if (!opened.opened) console.log(`  ${label}: labels=${JSON.stringify(opened.labels)} clicked=${opened.clicked} items=${opened.menuItems}`);
			const measured = await page.evaluate(() => {
				const panel = document.querySelector(".sh-panel");
				if (!panel) return { error: "no panel" };
				const box = panel.getBoundingClientRect();
				const style = getComputedStyle(panel);
				const shell = document.querySelector(".mp-grid-shell");
				return {
					w: Math.round(box.width),
					h: Math.round(box.height),
					overflowX: panel.scrollWidth > panel.clientWidth + 1,
					textLength: (panel.textContent ?? "").trim().length,
					firstChild: String(panel.children[0]?.className ?? "").slice(0, 40),
					// Distinguish "rendered empty" from "never mounted": the shell
					// is the marketplace's own root, and its absence means the
					// panel branch did not run at all.
					shell: shell ? { w: Math.round(shell.getBoundingClientRect().width), text: (shell.innerText ?? "").slice(0, 60) } : null,
					panelCount: document.querySelectorAll(".sh-panel > *").length,
				};
			});
			console.log(`  panel ${label.padEnd(14)} ${opened ? "" : "(not opened) "}${JSON.stringify(measured)}`);
			if (process.env.PANEL_AUDIT === "1" && opened) {
				await page.screenshot({ path: resolve(SHOTS, `panel-${label.replace(/\s+/g, "-")}.png`) });
			}
		}
	}

}
	}

	// ── The guest page the phone actually loads ─────────────────────────────
	// The six digits above prove the app can pair. This half proves the OTHER
	// surface: the browser page the relay serves, which is what a phone opens
	// when it follows a shared link. It is a separate bundle from the app, and
	// it failed outright — a 9 MB script was cut off mid-transfer by a fixed
	// 100 ms socket guard, so the page stayed blank with no error on screen.
	const guest = await browser.newPage();
	await guest.setViewport({ width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
	const guestFailures = [];
	guest.on("requestfailed", request => guestFailures.push(`${request.url().split("/").pop()} ${request.failure()?.errorText}`));
	guest.on("pageerror", error => guestFailures.push(String(error).slice(0, 160)));
	const guestUrl = minted.webLink.replace(/^https:\/\//, "https://");
	await guest.goto(guestUrl, { waitUntil: "networkidle2", timeout: 60_000 }).catch(() => {});
	await sleep(2500);

	const guestRendered = await guest.evaluate(() => (document.querySelector("#root")?.children.length ?? 0) > 0);
	record("the shared link loads the guest page", guestRendered);
	record(
		"every asset arrives whole (no truncated bundle)",
		guestFailures.length === 0,
		guestFailures.slice(0, 3).join(" | "),
	);
	await guest.screenshot({ path: resolve(SHOTS, "04-guest.png") });

	// ── Does the phone chrome's glass cost a frame? ──────────────────────
	// The shell turns `backdrop-filter` OFF on <=640px, and the comment there
	// records why: a floating bar that re-samples the transcript behind it every
	// scroll frame. That measurement is old and was taken on a device whose
	// state was never reported — a reconnecting screen with four rows is not the
	// surface it describes. Re-measure on a live session and print both, so the
	// decision can be re-made from numbers rather than memory.
	const scrollProfile = () =>
		guest.evaluate(async () => {
			const sc = document.querySelector(".tr-root");
			if (!sc) return { error: "no scroller" };
			const times = [];
			let last = performance.now();
			const t0 = last;
			await new Promise(resolve => {
				const tick = now => {
					times.push(now - last);
					last = now;
					sc.scrollTop = sc.scrollTop + 30;
					if (now - t0 < 1500) requestAnimationFrame(tick);
					else resolve();
				};
				requestAnimationFrame(tick);
			});
			const g = times.slice(3).sort((a, b) => a - b);
			return {
				frames: g.length,
				median: +g[Math.floor(g.length / 2)].toFixed(1),
				p95: +g[Math.floor(g.length * 0.95)].toFixed(1),
			};
		});
	const flat = await scrollProfile();
	await guest.evaluate(() => {
		const style = document.createElement("style");
		style.id = "probe-glass";
		style.textContent = `@media (max-width:640px){
			.sh-tabbar{background:color-mix(in oklab,var(--bg-raised) 62%,transparent)!important;backdrop-filter:blur(28px) saturate(175%)!important;-webkit-backdrop-filter:blur(28px) saturate(175%)!important}
			.sh-header{background:color-mix(in oklab,var(--bg) 58%,transparent)!important;backdrop-filter:blur(24px)!important;-webkit-backdrop-filter:blur(24px)!important}
		}`;
		document.head.appendChild(style);
	});
	await sleep(400);
	const glass = await scrollProfile();
	console.log(`  glass cost  flat=${JSON.stringify(flat)} glass=${JSON.stringify(glass)}`);
	// Not an assertion yet: the point is to have the number on every run. A
	// threshold belongs here once the profile is stable across machines.

	// The live phone surface, measured against the touch floor.
	//
	// The probe sweeps a settings page and a header it mounts itself; this page
	// is the real thing — a paired session with a composer — and until now
	// nothing measured it. A control under the floor here is the one a person
	// actually reaches for while talking to their computer.
	const touch = await guest.evaluate(() => {
		const FLOOR = 44;
		const SEG_FLOOR = 40;
		const nodes = [
			...document.querySelectorAll(
				"button, [role='button'], [role='tab'], [role='switch'], [role='radiogroup'], a[href], input, select, textarea",
			),
		];
		const small = [];
		let counted = 0;
		for (const node of nodes) {
			const rect = node.getBoundingClientRect();
			if (rect.width <= 0 || rect.height <= 0) continue;
			counted += 1;
			const isSegItem = node.classList.contains("gui-seg-item");
			const floor = isSegItem ? SEG_FLOOR : FLOOR;
			if (rect.width < FLOOR || rect.height < floor) {
				small.push({
					cls: String(node.className ?? "").split(/\s+/).slice(0, 2).join("."),
					w: Math.round(rect.width),
					h: Math.round(rect.height),
				});
			}
		}
		return { counted, small };
	});
	record(
		"every control on the paired screen clears the touch floor",
		touch.small.length === 0,
		touch.small.slice(0, 4).map(entry => `${entry.cls} ${entry.w}x${entry.h}`).join(" | "),
	);
	// A page that measured nothing would pass the check above for the wrong
	// reason, so the count is asserted too.
	record("the paired screen actually has controls", touch.counted >= 5, `${touch.counted} controls`);

	// ── Uncovered by this run ──────────────────────────────────────────────
	// The guest page still asks for the host's join link even when it was
	// opened from that very link (its guide shows the connect card first).
	// That is a product decision to settle, not a regression this script can
	// fix, so it is reported rather than asserted.
	const guestNeedsLink = await guest.evaluate(() => (document.body.innerText ?? "").includes("远程访问链接"));
	if (guestNeedsLink) {
		console.log("  note the guest page opened from a link still shows the connect card first");
	}
	await guest.close();

	// Whatever happened, the page must not have thrown: a shell that pairs but
	// leaves an uncaught error behind renders a half-built app on the next beat.
	record("no uncaught page errors", errors.length === 0, errors.slice(0, 2).join(" | "));

	const failed = checks.filter(check => !check.ok);
	exitCode = failed.length > 0 ? 1 : 0;
	console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
	console.log(`shots: ${SHOTS}`);
} finally {
	await browser.close();
}

process.exit(exitCode);
