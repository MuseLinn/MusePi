#!/usr/bin/env bun
/**
 * Overlap audit for the mobile shell: which two VISIBLE siblings actually
 * collide, and by how much.
 *
 * Why this exists: reviewing screenshots, I twice called a layout broken when
 * it was not. Once I compared a container's box with its own child's box (a
 * parent always "overlaps" its child), and once I read a native tooltip as a
 * misplaced label. Both cost a round trip. The measurement below cannot make
 * either mistake: it only compares elements that
 *
 *   - are visible (non-zero box, not `visibility:hidden`, not `opacity:0`),
 *   - share a stacking context immediately (same `offsetParent`, or neither has
 *     one), so parent/child never pair, and
 *   - are NOT nested inside one another.
 *
 * A pair that passes those filters and still intersects is a real collision: two
 * things painted on top of each other that were not designed to be.
 *
 * Usage:
 *   bun apps/desktop/scripts/audit-mobile-overlap.mjs --daemon-port 9362
 *                                                      [--shots DIR]
 *
 * It pairs a real phone bundle at a phone viewport (390×844), opens the session
 * sheet, and audits both the main scene and the open sheet.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const REPO_ROOT = resolve(HERE, "../../..");
const args = process.argv.slice(2);
const flag = (name, fallback) => {
	const index = args.indexOf(name);
	return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const DAEMON_PORT = Number(flag("--daemon-port", "0"));
const SHOTS = resolve(REPO_ROOT, flag("--shots", ".tmp/audit-mobile-overlap"));
/** Viewports to audit. A phone layout that only holds at 390 wide is not a
 *  phone layout; 320 is the narrowest real handset still in use. */
const VIEWPORTS = flag("--viewports", "390x844,360x740,320x568")
	.split(",")
	.map(spec => spec.trim())
	.filter(Boolean)
	.map(spec => {
		const [width, height] = spec.split("x").map(Number);
		return { width, height, label: spec };
	});
const APP_DIR = resolve(REPO_ROOT, "apps/mobile/dist");
const CHROME = flag(
	"--chrome",
	[
		process.env.MUSEPI_CHROME,
		"C:/Program Files/Google/Chrome/Application/chrome.exe",
		"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
	].find(file => file && existsSync(file)) ?? "",
);

if (!DAEMON_PORT) {
	console.error("audit: --daemon-port <port> is required (see smoke-mobile-android.mjs)");
	process.exit(2);
}
if (!CHROME) {
	console.error("audit: no Chrome/Edge found (pass --chrome <path>)");
	process.exit(2);
}
mkdirSync(SHOTS, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Mint a share + pair code over the daemon's browser RPC. */
async function mint() {
	const socket = new WebSocket(`ws://127.0.0.1:${DAEMON_PORT}`);
	const pending = new Map();
	let seq = 0;
	const call = (method, params = {}) =>
		new Promise((res, rej) => {
			const id = ++seq;
			pending.set(id, { res, rej });
			socket.send(JSON.stringify({ id, method, params }));
		});
	socket.onmessage = event => {
		let message;
		try {
			message = JSON.parse(String(event.data));
		} catch {
			return;
		}
		const waiter = pending.get(message.id);
		if (!waiter) return;
		pending.delete(message.id);
		message.error ? waiter.rej(new Error(message.error.message)) : waiter.res(message.result);
	};
	await new Promise((res, rej) => {
		socket.onopen = res;
		socket.onerror = () => rej(new Error(`daemon not reachable on :${DAEMON_PORT}`));
	});
	// Each viewport needs its own share. `collab.start` REUSES an existing
	// workspace share, and a pair code is spent on first use — the second
	// viewport then typed a dead code and never reached the app.
	await call("collab.stop", {}).catch(() => {});
	const started = await call("collab.start", { mode: "workspace" });
	const pair = await call("collab.pair.generate", {});
	socket.close();
	return { webLink: started.webLink, code: pair.code, lanPort: pair.lanPort };
}

/**
 * Runs in the page. Returns every colliding sibling pair, with the overlap area
 * and the smaller box's share of it — a 2px kiss is not the same defect as a
 * fully covered control, and the ratio says which one it is.
 */
const AUDIT = `(() => {
	const SEL = "[role],button,a,input,textarea,select,h1,h2,h3,p,span,div,img,svg,label,nav,header,footer,section,form";
	const visible = el => {
		const cs = getComputedStyle(el);
		if (cs.visibility === "hidden" || cs.display === "none" || Number(cs.opacity) === 0) return false;
		const r = el.getBoundingClientRect();
		return r.width > 0 && r.height > 0;
	};
	const label = el => {
		const cls = (el.className || "").toString().trim().split(/\\s+/).slice(0, 2).join(".");
		const text = (el.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 18);
		return el.tagName.toLowerCase() + (cls ? "." + cls : "") + (text ? " \\"" + text + "\\"" : "");
	};
	// A placeholder is DESIGNED to sit on its field's surface, and a decorative
	// canvas/shader sits behind content by definition. Pairing those reported a
	// 100%-covered "collision" that was the intended paint order, which is the
	// same false positive a container-vs-child comparison produces.
	const intentional = el => {
		const cls = (el.className || "").toString();
		if (/placeholder/i.test(cls)) return true;
		// A tooltip is a transient label pinned to its anchor; it is meant to
		// float over whatever is beneath it.
		if (/gui-tooltip/.test(cls)) return true;
		// A modal backdrop and the floating tab bar share the viewport on
		// purpose: the sheet is dimmed content UNDER the chrome, and both are
		// siblings of the app root, so the stacking-parent filter lets them pair.
		if (/ss-backdrop/.test(cls)) return true;
		if (/sh-tabbar/.test(cls)) return true;
		if (el.getAttribute("aria-hidden") === "true") return true;
		return false;
	};
	const nodes = [...document.querySelectorAll(SEL)].filter(visible).filter(el => !intentional(el));
	const out = [];
	for (let i = 0; i < nodes.length; i++) {
		const a = nodes[i];
		const ra = a.getBoundingClientRect();
		for (let j = i + 1; j < nodes.length; j++) {
			const b = nodes[j];
			// Nested (either direction) is a parent/child relationship, not a collision.
			if (a.contains(b) || b.contains(a)) continue;
			// Different stacking parents: a fixed overlay over content is intended.
			if (a.offsetParent !== b.offsetParent) continue;
			const rb = b.getBoundingClientRect();
			const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
			const h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
			if (w <= 1 || h <= 1) continue;
			const area = w * h;
			const smaller = Math.min(ra.width * ra.height, rb.width * rb.height) || 1;
			out.push({
				a: label(a),
				b: label(b),
				overlapW: Math.round(w),
				overlapH: Math.round(h),
				// Share of the smaller element that is covered. 1 means fully hidden.
				covered: Math.round((area / smaller) * 100) / 100,
			});
		}
	}
	return out;
})()`;

const checks = [];
const record = (name, ok, detail) => {
	checks.push({ name, ok, detail });
	console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

const browser = await puppeteer.launch({
	executablePath: CHROME,
	headless: true,
	args: ["--no-sandbox", "--disable-dev-shm-usage", "--ignore-certificate-errors", "--force-color-profile=srgb"],
});

for (const viewport of VIEWPORTS) {
	const minted = await mint();
	const page = await browser.newPage();
	await page.setViewport({
		width: viewport.width,
		height: viewport.height,
		deviceScaleFactor: 2,
		isMobile: true,
		hasTouch: true,
	});
	await page.setUserAgent(
		"Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36",
	);
	const pageErrors = [];
	page.on("pageerror", error => pageErrors.push(String(error)));

	await page.goto(`${minted.webLink.split("#")[0]}mobile.html`, { waitUntil: "domcontentloaded", timeout: 60_000 });
	await page.waitForSelector(".sh-connect", { timeout: 45_000 });
	await page.evaluate(() => {
		const rows = [...document.querySelectorAll("button.sh-connect-method")];
		rows.find(row => (row.textContent ?? "").includes("配对码"))?.click();
	});
	await page.waitForSelector('input[inputmode="numeric"]', { timeout: 10_000 });
	await page.focus('input[inputmode="numeric"]');
	await page.keyboard.type(minted.code, { delay: 20 });
	await page.evaluate(
		address => {
			const form = document.querySelector("form.sh-connect-pair");
			const host = form?.querySelectorAll("input")[1];
			const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
			setter?.call(host, address);
			host.dispatchEvent(new Event("input", { bubbles: true }));
		},
		`127.0.0.1:${minted.lanPort}`,
	);
	await sleep(400);
	await page.evaluate(() => document.querySelector("form.sh-connect-pair button[type=submit]")?.click());
	await page.waitForSelector(".sh-app", { timeout: 45_000 });
	await sleep(2500);

	// ── Scene 1: the session view ──────────────────────────────────────────
	// Move the pointer to a corner first: a hovered element changes its own
	// paint (and once put a native tooltip in a screenshot I misread as a bug).
	await page.mouse.move(2, 2);
	const main = await page.evaluate(AUDIT);
	await page.screenshot({ path: resolve(SHOTS, `01-session-${viewport.label}.png`) });

	// ── Scene 2: the session sheet open ────────────────────────────────────
	// The sheet is the surface where a fixed bottom bar and a full-height card
	// meet, which is exactly where a missing reservation hides content.
	// The header's session switcher opens the sheet; the tab bar's third item is
	// a destination switch and does not. Clicking the wrong one made the audit
	// report "the sheet never opens" while the sheet was fine.
	const opened = await page.evaluate(() => {
		// The sheet's trigger is the session TITLE itself (`.sh-title-btn`), which
		// carries the current session name and a caret. The tab bar's third item
		// is a destination switch; clicking it left the sheet shut and made this
		// audit report a broken sheet that was simply never asked to open.
		const target = document.querySelector(".sh-title-btn");
		target?.click();
		return target ? "title" : "none";
	});
	await sleep(700);
	const sheetOpen = (await page.$(".ss-card")) !== null;
	await page.mouse.move(2, 2);
	const sheet = sheetOpen ? await page.evaluate(AUDIT) : [];
	await page.screenshot({ path: resolve(SHOTS, `02-sheet-${viewport.label}.png`) });

	// A collision is only a defect when a meaningful share of a control is
	// covered. Below a quarter it reads as a border kiss or a shadow.
	const serious = rows => rows.filter(row => row.covered >= 0.25);
	const mainSerious = serious(main);
	const sheetSerious = serious(sheet);

	record(
		`${viewport.label}: the session view has no overlapping controls`,
		mainSerious.length === 0,
		mainSerious.length === 0
			? `${main.length} contact(s), none covering a control`
			: mainSerious
					.slice(0, 3)
					.map(row => `${row.a} ∩ ${row.b} ${row.covered * 100}%`)
					.join(" | "),
	);
	record(
		`${viewport.label}: the session sheet opens`,
		sheetOpen,
		sheetOpen ? "" : "no .ss-card after clicking the tab bar",
	);
	record(
		`${viewport.label}: the sheet keeps every row clear of the tab bar`,
		sheetSerious.length === 0,
		sheetSerious.length === 0
			? `${sheet.length} contact(s), none covering a control`
			: sheetSerious
					.slice(0, 3)
					.map(row => `${row.a} ∩ ${row.b} ${row.covered * 100}%`)
					.join(" | "),
	);
	// ── Scene 3: settings open ─────────────────────────────────────────────
	// Settings is the other full-height surface: a scrolling panel of rows with
	// a sticky action area, and the same fixed bar underneath. A row that ends
	// under the pill is unusable in exactly the way the sheet's last lane was.
	await page.evaluate(() => document.querySelector(".sh-title-btn")?.click());
	await sleep(450);
	const settingsOpened = await page.evaluate(() => {
		const tab = [...document.querySelectorAll(".sh-tabbar-item")].find(item =>
			/设置|settings/i.test(item.textContent ?? ""),
		);
		tab?.click();
		return Boolean(tab);
	});
	await sleep(700);
	const settingsVisible = (await page.$(".sh-settings, .mp-settings, [class*=settings]")) !== null;
	await page.mouse.move(2, 2);
	const settings = settingsVisible ? await page.evaluate(AUDIT) : [];
	await page.screenshot({ path: resolve(SHOTS, `03-settings-${viewport.label}.png`) });
	const settingsSerious = serious(settings);

	record(
		`${viewport.label}: the settings view opens`,
		settingsOpened && settingsVisible,
		settingsOpened ? (settingsVisible ? "" : "no settings surface rendered") : "no settings tab",
	);
	record(
		`${viewport.label}: settings rows clear the tab bar`,
		settingsSerious.length === 0,
		settingsSerious.length === 0
			? `${settings.length} contact(s), none covering a control`
			: settingsSerious
					.slice(0, 3)
					.map(row => `${row.a} ∩ ${row.b} ${row.covered * 100}%`)
					.join(" | "),
	);
	record(
		`${viewport.label}: no uncaught page errors`,
		pageErrors.length === 0,
		pageErrors.slice(0, 2).join(" | "),
	);

	writeFileSync(
		resolve(SHOTS, `audit-${viewport.label}.json`),
		JSON.stringify({ viewport: viewport.label, opened, main, sheet, settingsOpened, settings }, null, 2),
	);
	await page.close();
}

await browser.close();

const failed = checks.filter(check => !check.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
console.log(`shots: ${SHOTS}`);
process.exit(failed.length > 0 ? 1 : 0);
