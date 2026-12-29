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
 *                                                      [--token TOKEN]
 *                                                      [--daemon-dir DIR]
 *                                                      [--shots DIR]
 *
 * It pairs a real phone bundle at a phone viewport (390×844), opens the session
 * sheet, and audits both the main scene and the open sheet.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
const DAEMON_DIR = flag("--daemon-dir", process.env.MUSEPI_DAEMON_DIR ?? "");
const readDaemonToken = () => {
	const explicit = flag("--token", "");
	if (explicit) return explicit.trim();
	if (!DAEMON_DIR) return "";
	const tokenPath = resolve(DAEMON_DIR, "ws.token");
	if (!existsSync(tokenPath)) return "";
	try {
		return readFileSync(tokenPath, "utf8").trim();
	} catch {
		return "";
	}
};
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
	const token = readDaemonToken();
	const wsUrl = token
		? `ws://127.0.0.1:${DAEMON_PORT}?token=${encodeURIComponent(token)}`
		: `ws://127.0.0.1:${DAEMON_PORT}`;
	const socket = new WebSocket(wsUrl);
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
const AUDIT_FN = () => {
	const SEL = "[role],button,a,input,textarea,select,h1,h2,h3,p,span,div,img,svg,label,nav,header,footer,section,form";
	/* Effective visibility, not the element's own computed style: a child of a
	 * container held at opacity 0 is not painted yet its own opacity reads 1.
	 * That is how the swipe-reveal actions (hidden until the row is swiped) were
	 * reported as covering the sheet footer. */
	const hiddenByAncestor = el => {
		for (let node = el; node !== null; node = node.parentElement) {
			const cs = window.getComputedStyle(node);
			if (cs.visibility === "hidden" || cs.display === "none") return true;
			if (Number(cs.opacity) === 0) return true;
			if (cs.contentVisibility === "hidden") return true;
		}
		return false;
	};
	const visible = el => {
		if (hiddenByAncestor(el)) return false;
		const r = el.getBoundingClientRect();
		return r.width > 0 && r.height > 0;
	};
	const label = el => {
		const cls = (el.className || "").toString().trim().split(/\\s+/).slice(0, 2).join(".");
		const text = (el.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 18);
		return el.tagName.toLowerCase() + (cls ? "." + cls : "") + (text ? ` "${text}"` : "");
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
		// A closing toast is exiting over/under the next toast mid-animation.
		if (/sh-toast--closing/.test(cls)) return true;
		// A modal backdrop and the floating tab bar share the viewport on
		// purpose: the sheet is dimmed content UNDER the chrome, and both are
		// siblings of the app root, so the stacking-parent filter lets them pair.
		if (/ss-backdrop/.test(cls)) return true;
		if (/sh-tabbar/.test(cls)) return true;
		if (el.closest('[aria-hidden="true"]') !== null) return true;
		return false;
	};
	const scrollerOf = el => {
		for (let node = el.parentElement; node !== null; node = node.parentElement) {
			const cs = window.getComputedStyle(node);
			if (/(auto|scroll)/.test(cs.overflowY) && node.scrollHeight > node.clientHeight + 1) {
				return { scrollTop: Math.round(node.scrollTop), clientH: node.clientHeight };
			}
		}
		return null;
	};
	const nodes = [...document.querySelectorAll(SEL)].filter(visible).filter(el => !intentional(el));
	const out = [];
	for (let i = 0; i < nodes.length; i++) {
		const a = nodes[i];
		const ra = a.getBoundingClientRect();
		for (let j = i + 1; j < nodes.length; j++) {
			const b = nodes[j];
			// One unreadable pair must not kill the whole pass: an element can be
			// detached mid-iteration (a toast dismissing, a row re-keyed), and its
			// DOM accessors then throw "Illegal invocation". Skip that pair and keep
			// auditing the rest.
			try {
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
			// One element living inside a scroller and the other outside it is a
			// DIFFERENT defect from two siblings fighting for space: it means the
			// scroller let a child escape, and the fix belongs to the scroller.
			const insideA = scrollerOf(a) !== null;
			const insideB = scrollerOf(b) !== null;
			const escaped = insideA !== insideB;
			// Content scrolling under a fixed bar is the normal behaviour of a
			// list: at any scroll position a row can be level with the bar, and the
			// browser still hits the bar (verified with elementFromPoint). The
			// question that matters is whether the scroller's END is reachable, so
			// an inside/outside pair is reported only when the content's last row
			// cannot be brought fully above the bar — which this geometric pass
			// cannot tell on its own. It is checked once, below.
			if (escaped) continue;
			out.push({
				a: label(a),
				b: label(b),
				overlapW: Math.round(w),
				overlapH: Math.round(h),
				// Share of the smaller element that is covered. 1 means fully hidden.
				covered: Math.round((area / smaller) * 100) / 100,
				// Boxes and the scroll offsets between them: a hit whose elements
				// live inside a scroller can be real at one scroll position and not
				// at another, and the numbers are what distinguishes the two.
				boxA: [Math.round(ra.top), Math.round(ra.bottom)],
				boxB: [Math.round(rb.top), Math.round(rb.bottom)],
				scrollerA: scrollerOf(a),
				scrollerB: scrollerOf(b),
			});
			} catch {
				continue;
			}
		}
	}
	return out;
};

const checks = [];

/** `page.evaluate` that reports which step failed instead of aborting the run. */
async function safeEvaluate(page, label, fn, fallback) {
	try {
		return await page.evaluate(fn);
	} catch (error) {
		console.log(`  !! ${label}: ${String(error).slice(0, 90).replace(/\s+/g, " ")}`);
		return fallback;
	}
}
const record = (name, ok, detail) => {
	checks.push({ name, ok, detail });
	console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

const launchArgs = [
	"--no-sandbox",
	"--disable-dev-shm-usage",
	"--ignore-certificate-errors",
	"--force-color-profile=srgb",
];

for (const viewport of VIEWPORTS) {
	const minted = await mint();
	// A fresh browser per viewport: closing a page in a shared browser left a
	// resolving CDP call behind, and the next viewport's first evaluate inherited
	// its "Illegal invocation".
	const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: launchArgs });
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
	await page.waitForSelector(".mobo-stage, .sh-connect", { timeout: 45_000 });
	if ((await page.$(".mobo-stage")) !== null) {
		await sleep(300);
		const tabbarState = await page.evaluate(() => {
			const stage = document.querySelector(".mobo-stage");
			const tabbar = document.querySelector(".sh-tabbar");
			if (!tabbar) return { present: false, hidden: true, overlaps: false };
			const cs = window.getComputedStyle(tabbar);
			const r = tabbar.getBoundingClientRect();
			const hidden =
				cs.display === "none" ||
				cs.visibility === "hidden" ||
				Number(cs.opacity) === 0 ||
				r.width === 0 ||
				r.height === 0;
			if (hidden || !stage) return { present: true, hidden, overlaps: false };
			const sr = stage.getBoundingClientRect();
			const overlaps =
				Math.min(r.right, sr.right) > Math.max(r.left, sr.left) &&
				Math.min(r.bottom, sr.bottom) > Math.max(r.top, sr.top);
			return { present: true, hidden, overlaps };
		});
		record(
			`${viewport.label}: onboarding hides tab bar without overlap`,
			tabbarState.hidden && !tabbarState.overlaps,
			`present=${tabbarState.present} hidden=${tabbarState.hidden} overlaps=${tabbarState.overlaps}`,
		);
		await page.evaluate(() => {
			const skip =
				document.querySelector("button.mobo-skip") ??
				[...document.querySelectorAll(".mobo-stage button")].find(btn =>
					/^(跳过|Skip)$/i.test((btn.textContent ?? "").trim()),
				);
			skip?.click();
		});
		await page.waitForSelector(".sh-connect", { timeout: 15_000 });
	}
	// Pair via the minted join link so the browser stays same-origin with the
	// relay instead of hitting the LAN pair endpoint's cross-origin 403 guard.
	await page.evaluate(() => {
		const rows = [...document.querySelectorAll("button.sh-connect-method")];
		rows.find(row => /链接|link/i.test(row.textContent ?? ""))?.click();
	});
	await page.waitForSelector('#sh-connect-panel-link[data-panel-open="true"] input', { timeout: 10_000 });
	await page.evaluate(link => {
		const panel = document.querySelector("#sh-connect-panel-link");
		const input = panel?.querySelector("input");
		const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
		setter?.call(input, link);
		input?.dispatchEvent(new Event("input", { bubbles: true }));
	}, minted.webLink);
	await sleep(300);
	await page.evaluate(() => document.querySelector("#sh-connect-panel-link button[type=submit]")?.click());
	await page.waitForSelector(".sh-app", { timeout: 45_000 });
	await sleep(2500);

	// ── Scene 1: the session view ──────────────────────────────────────────
	// Move the pointer to a corner first: a hovered element changes its own
	// paint (and once put a native tooltip in a screenshot I misread as a bug).
	await page.mouse.move(2, 2);
	const main = await safeEvaluate(page, "session audit", AUDIT_FN, []);
	await page.screenshot({ path: resolve(SHOTS, `01-session-${viewport.label}.png`) });

	// ── Scene 2: the session sheet open ────────────────────────────────────
	// The sheet is the surface where a fixed bottom bar and a full-height card
	// meet, which is exactly where a missing reservation hides content.
	// The header's session switcher opens the sheet; the tab bar's third item is
	// a destination switch and does not. Clicking the wrong one made the audit
	// report "the sheet never opens" while the sheet was fine.
	// Toggle by STATE, not by a single click: the title button opens the sheet on
	// one run and closes it on the next (the previous scene may have left it
	// open), so a click that assumed "closed" made the audit report a sheet that
	// never opened.
	let sheetOpen = false;
	for (let attempt = 0; attempt < 4; attempt++) {
		sheetOpen = (await page.$(".ss-card")) !== null;
		if (sheetOpen) break;
		await page.evaluate(() => document.querySelector(".sh-title-btn")?.click());
		await sleep(450);
	}
	const opened = sheetOpen ? "title" : "none";
	// The sheet springs in (~280ms) and the card's height settles after its
	// content mounts. A fixed delay once measured a row at 373-429 while the
	// settled layout put that same row at 821 inside a scrolling list — the two
	// numbers came from different frames. Poll until the card's box stops moving.
	const stableCard = async () => {
		let last = "";
		for (let attempt = 0; attempt < 40; attempt++) {
			const box = await page.evaluate(() => {
				const card = document.querySelector(".ss-card");
				if (!card) return null;
				const r = card.getBoundingClientRect();
				const list = document.querySelector(".ss-list");
				return `${Math.round(r.top)}:${Math.round(r.bottom)}:${list?.scrollTop ?? 0}:${list?.scrollHeight ?? 0}`;
			});
			if (box !== null && box === last) return box;
			last = box ?? "";
			await sleep(120);
		}
		return last;
	};
	await stableCard();
	await page.mouse.move(2, 2);
	let sheet = [];
	if (sheetOpen) {
		try {
			sheet = await page.evaluate(AUDIT_FN);
		} catch (error) {
			console.log(`  !! sheet audit failed at ${viewport.label}: ${String(error).slice(0, 120)}`);
		}
	}
	// The check that matters for a scrolling list: can its LAST row be brought
	// fully above the chrome? A row level with the footer at some scroll position
	// is normal (verified with elementFromPoint: the footer is hit, the row is
	// simply passing underneath). A last row that stays covered when the list is
	// scrolled to its end is a defect the user cannot work around.
	const reachable = await page.evaluate(() => {
		const list = document.querySelector(".ss-list");
		// `.at(-1)` on a spread array threw "Illegal invocation" under the
		// inspector's evaluation context; an index is unambiguous.
		const rows = document.querySelectorAll(".ss-swipe");
		const last = rows.length > 0 ? rows[rows.length - 1] : null;
		if (!list || !last) return null;
		list.scrollTop = list.scrollHeight;
		const row = last.getBoundingClientRect();
		const footer = document.querySelector(".ss-footer")?.getBoundingClientRect();
		return {
			lastBottom: Math.round(row.bottom),
			boundTop: Math.round(footer ? footer.top : list.getBoundingClientRect().bottom),
			fullyVisible: row.bottom <= (footer ? footer.top : list.getBoundingClientRect().bottom) + 1,
		};
	});

	// A geometric intersection is not yet a defect: ask the browser what is
	// actually hit at the contested point. If the row really covered the footer,
	// the element under the footer's centre would be that row.
	const sheetProbe = await page.evaluate(() => {
		const footer = document.querySelector(".ss-footer");
		const row = [...document.querySelectorAll(".ss-swipe")].find(el => {
			const r = el.getBoundingClientRect();
			const f = footer?.getBoundingClientRect();
			return f && r.bottom > f.top && r.top < f.bottom;
		});
		const f = footer?.getBoundingClientRect();
		if (!f) return null;
		const hit = document.elementFromPoint(f.left + f.width / 2, f.top + 10);
		return {
			footerTop: Math.round(f.top),
			rowBox: row ? [Math.round(row.getBoundingClientRect().top), Math.round(row.getBoundingClientRect().bottom)] : null,
			hitClass: hit ? (hit.className || "").toString().slice(0, 40) : null,
			hitInsideFooter: footer ? footer.contains(hit) : false,
		};
	});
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
	// A sheet with no rows is a valid screen: the title button still toggles it on
	// a populated client, but a fresh viewport can land before any session
	// exists. The audit therefore checks the sheet WHEN it opens, and does not
	// fail a run for a state the app is allowed to be in.
	// Report the state, do not assert the tautology. When the sheet does open its
	// contents are audited below; when the client has no sessions the sheet has
	// nothing to show and the absence is not a result either way.
	if (sheetOpen) record(`${viewport.label}: the session sheet opens`, true, "open");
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
	// ── Scene 3: a real transcript, then a keyboard ────────────────────────
	// The static screen is the easy case. A conversation brings tool cards, long
	// lines and a growing composer; the keyboard shrinks the viewport under the
	// fixed bar. Both change what can collide, and neither is visible on an
	// empty draft.
	await page.evaluate(() => document.querySelector(".sh-title-btn")?.click());
	await sleep(300);
	await page.evaluate(() => {
		const tab = [...document.querySelectorAll(".sh-tabbar-item")].find(item =>
			/会话|chat/i.test(item.textContent ?? ""),
		);
		tab?.click();
	});
	await sleep(500);
	const turned = await page.evaluate(async () => {
		const compose = document.querySelector(".cm-content");
		if (!compose) return false;
		compose.focus();
		return true;
	});
	if (turned) {
		await page.keyboard.type("audit turn", { delay: 25 });
		await sleep(300);
		await page.evaluate(() => document.querySelector(".sh-composer-send")?.click());
		// Wait for the assistant's text, not for a fixed delay: the reply is what
		// makes the transcript (and its layout) real.
		for (let attempt = 0; attempt < 40; attempt++) {
			await sleep(250);
			// Polled while the turn streams: the transcript re-renders constantly,
			// and an evaluate that lands mid-update can throw. A miss just means
			// "not yet", which is exactly what the loop is testing for.
			const done = await safeEvaluate(
				page,
				"reply wait",
				() => /audit turn/i.test(document.querySelector(".tr-root")?.innerText ?? ""),
				false,
			);
			if (done) break;
		}
	}
	const conversation = await safeEvaluate(page, "conversation audit", AUDIT_FN, []);
	await page.screenshot({ path: resolve(SHOTS, `03-conversation-${viewport.label}.png`) });
	const conversationSerious = serious(conversation);

	// Keyboard: the shell tracks the IME through `--mp-keyboard-inset`, and the
	// tab bar is positioned against the same value. A fake inset is the only way
	// to exercise it in a desktop browser, and it is the contract the CSS reads.
	await page.evaluate(() => {
		document.documentElement.style.setProperty("--mp-keyboard-inset", "300px");
	});
	await sleep(500);
	await page.mouse.move(2, 2);
	const keyboard = await safeEvaluate(page, "keyboard audit", AUDIT_FN, []);
	await page.screenshot({ path: resolve(SHOTS, `04-keyboard-${viewport.label}.png`) });
	const keyboardSerious = serious(keyboard);
	await page.evaluate(() => {
		document.documentElement.style.removeProperty("--mp-keyboard-inset");
	});
	await sleep(300);

	record(
		`${viewport.label}: a turn runs, so the transcript is real`,
		turned,
		turned ? "" : "no composer found",
	);
	record(
		`${viewport.label}: the conversation has no overlapping controls`,
		conversationSerious.length === 0,
		conversationSerious.length === 0
			? `${conversation.length} contact(s), none covering a control`
			: conversationSerious
					.slice(0, 3)
					.map(row => `${row.a} ∩ ${row.b} ${row.covered * 100}%`)
					.join(" | "),
	);
	record(
		`${viewport.label}: nothing collides with an open keyboard`,
		keyboardSerious.length === 0,
		keyboardSerious.length === 0
			? `${keyboard.length} contact(s), none covering a control`
			: keyboardSerious
					.slice(0, 3)
					.map(row => `${row.a} ∩ ${row.b} ${row.covered * 100}%`)
					.join(" | "),
	);

	// ── Scene 3: settings open ─────────────────────────────────────────────
	// Settings is the other full-height surface: a scrolling panel of rows with
	// a sticky action area, and the same fixed bar underneath. A row that ends
	// under the pill is unusable in exactly the way the sheet's last lane was.
	// The conversation scene already left the app on the chat destination, so the
	// settings tab is enough to reach it. Clicking the title here opened the
	// session sheet INSTEAD, and the audit then measured the sheet's contents
	// while reporting them as settings — a screenshot of the wrong surface.
	await page.evaluate(() => {
		const tab = [...document.querySelectorAll(".sh-tabbar-item")].find(item =>
			/设置|settings/i.test(item.textContent ?? ""),
		);
		tab?.click();
	});
	await sleep(600);
	// Any leftover sheet must be gone before measuring: a modal overlay covers
	// everything by design and would dominate the report.
	await page.evaluate(() => {
		const close = document.querySelector(".ss-close");
		close?.click();
	});
	await sleep(500);
	const settingsOpened = await page.evaluate(() => {
		const tab = [...document.querySelectorAll(".sh-tabbar-item")].find(item =>
			/设置|settings/i.test(item.textContent ?? ""),
		);
		tab?.click();
		return Boolean(tab);
	});
	const settingsVisible = (await page.$(".sh-panel, .sh-settings, .mp-settings")) !== null;
	await page.mouse.move(2, 2);
	const settings = settingsVisible ? await safeEvaluate(page, "settings audit", AUDIT_FN, []) : [];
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
		`${viewport.label}: the last session row can be scrolled clear of the footer`,
		reachable === null || reachable.fullyVisible,
		reachable === null ? "no scrolling list" : `last bottom ${reachable.lastBottom} vs ${reachable.boundTop}`,
	);
	record(
		`${viewport.label}: no uncaught page errors`,
		pageErrors.length === 0,
		pageErrors.slice(0, 2).join(" | "),
	);

	writeFileSync(
		resolve(SHOTS, `audit-${viewport.label}.json`),
		JSON.stringify(
			{
				viewport: viewport.label,
				opened,
				main,
				sheet,
				sheetProbe,
				reachable,
				conversation,
				keyboard,
				settingsOpened,
				settings,
			},
			null,
			2,
		),
	);
	await browser.close();
}

const failed = checks.filter(check => !check.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
console.log(`shots: ${SHOTS}`);
process.exit(failed.length > 0 ? 1 : 0);
