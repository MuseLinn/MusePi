import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { ensureChromiumExecutable } from "../../../packages/coding-agent/src/tools/browser/launch";

/**
 * Bot-lane list alignment + flat rows (#W450, real cascade).
 *
 * Two visual contracts that happy-dom cannot measure:
 *  1. the 群聊 group and the Bot group share one column: titles and rows have
 *     the same left edge, width, height, padding and type style — the legacy
 *     double inset on `.gui-bot-list` had pushed every Bot row 10px inside
 *     the room rows above it;
 *  2. resting rows are chrome-free: transparent fill, no ring, no shadow. Only
 *     the current row (`aria-current="true"` on a room, `aria-selected="true"`
 *     on a bot) carries the rounded accent surface + hairline ring, and hover
 *     is a quiet wash with no border. `gui-glass.css` loads after the panel
 *     sheet, so these selectors must keep winning over its generic row rules.
 */

const STYLES = path.resolve(import.meta.dir, "../src/styles");
const TOKENS = fs.readFileSync(
	path.resolve(import.meta.dir, "../../../packages/client-core/src/styles/tokens.css"),
	"utf8",
);
const LAYOUT_TOKENS = fs.readFileSync(
	path.resolve(import.meta.dir, "../../../packages/client-core/src/styles/generated/layout-tokens.css"),
	"utf8",
);
const CASCADE = [
	"gui-base.css",
	"gui-tone.css",
	"gui-chrome.css",
	"gui-composer.css",
	"gui-settings.css",
	"gui-chat.css",
	"gui-workspace.css",
	"gui-creation.css",
	"gui-pet.css",
	"gui-board.css",
	"gui-widgets.css",
	"gui-misc.css",
	"gui-side-panel.css",
	"gui-glass.css",
]
	.map(file => fs.readFileSync(path.join(STYLES, file), "utf8"))
	.join("\n");

const row = (id: string, name: string, active = false) => `
	<div class="gui-side-panel-row gui-bot-row${active ? " gui-side-panel-row--active" : ""}" data-bot-id="${id}" role="tab" tabindex="0" aria-selected="${active}">
		<span class="gui-bot-row-face" aria-hidden="true"></span>
		<span class="gui-bot-row-text">
			<span class="gui-bot-row-name"><span class="gui-bot-row-name-text">${name}</span></span>
			<span class="gui-bot-row-activity">last activity</span>
		</span>
	</div>`;

const FIXTURE = `
	<div class="gui-shell" id="shell" style="width: 320px; padding: 0; background: var(--color-background)">
		<div class="gui-side-panel" style="width: 300px">
			<div class="gui-side-panel-scroll" style="height: 420px">
				<div class="gui-side-panel-section gui-bot-rooms" role="group" aria-label="Groups">
					<div class="gui-side-panel-section-title gui-bot-section-title" data-test="room-title">
						<span>群聊</span>
						<span class="gui-side-panel-count">1</span>
					</div>
					<div class="gui-side-panel-row gui-bot-row" data-group-id="design" role="button" tabindex="0">
						<span class="gui-group-faces" aria-hidden="true"><span class="gui-group-face"></span></span>
						<span class="gui-bot-row-text">
							<span class="gui-bot-row-name">Design Room</span>
							<span class="gui-bot-row-activity">shared timeline</span>
						</span>
					</div>
				</div>
				<div class="gui-side-panel-section gui-bot-list" role="tablist">
					<div class="gui-side-panel-section-title gui-bot-section-title" data-bot-group="unsectioned" data-test="bot-title">
						<span>Bot</span>
						<span class="gui-side-panel-count">2</span>
					</div>
					${row("alice", "Alice")}
					${row("bob", "Bob", true)}
				</div>
			</div>
		</div>
	</div>`;

const executablePath = await ensureChromiumExecutable();
if (!executablePath) throw new Error("No Chromium executable resolved");
const browser: Browser = await puppeteer.launch({ executablePath, headless: true });
const page: Page = await browser.newPage();

beforeAll(async () => {
	await page.setViewport({ width: 420, height: 520 });
});

beforeEach(async () => {
	await page.setContent(`<style>${TOKENS}\n${LAYOUT_TOKENS}\n${CASCADE}</style>${FIXTURE}`);
	await page.mouse.move(2, 2);
	await new Promise(resolve => setTimeout(resolve, 40));
});

afterAll(async () => {
	await browser.close();
}, 60_000);

type Box = {
	x: number;
	w: number;
	h: number;
	px: string;
	gap: string;
	bg: string;
	shadow: string;
	minHeight: string;
	fontSize: string;
	fontWeight: string;
	color: string;
};

async function metrics(selector: string): Promise<Box> {
	return page.evaluate(sel => {
		const el = document.querySelector(sel)!;
		const r = el.getBoundingClientRect();
		const s = getComputedStyle(el);
		return {
			x: Math.round(r.x * 10) / 10,
			w: Math.round(r.width * 10) / 10,
			h: Math.round(r.height * 10) / 10,
			px: s.paddingLeft,
			gap: s.rowGap,
			bg: s.backgroundColor,
			shadow: s.boxShadow,
			minHeight: s.minHeight,
			fontSize: s.fontSize,
			fontWeight: s.fontWeight,
			color: s.color,
		};
	}, selector);
}

const TRANSPARENT = "rgba(0, 0, 0, 0)";
const NONE = "none";

describe("bot lane list alignment (W450)", () => {
	test("群聊 and Bot group titles share x, width and type style", async () => {
		const roomTitle = await metrics("[data-test='room-title']");
		const botTitle = await metrics("[data-test='bot-title']");
		expect(botTitle.x).toBe(roomTitle.x);
		expect(botTitle.w).toBe(roomTitle.w);
		expect(botTitle.h).toBe(roomTitle.h);
		expect(botTitle.fontSize).toBe(roomTitle.fontSize);
		expect(botTitle.fontWeight).toBe(roomTitle.fontWeight);
		expect(botTitle.color).toBe(roomTitle.color);
	});

	test("a room row and a bot row share x, width, height, padding and gap", async () => {
		const room = await metrics("[data-group-id='design']");
		const bot = await metrics("[data-bot-id='alice']");
		const selected = await metrics("[data-bot-id='bob']");
		expect(bot.x).toBe(room.x);
		expect(bot.w).toBe(room.w);
		expect(bot.h).toBe(room.h);
		expect(selected.x).toBe(room.x);
		expect(selected.w).toBe(room.w);
		expect(selected.h).toBe(room.h);
		expect(bot.px).toBe(room.px);
		expect(bot.gap).toBe(room.gap);
		// W478 raised the shared row rhythm with the larger 46px faces.
		expect(room.px).toBe("10px");
		expect(room.gap).toBe("12px");
	});

	test("a row and its face slide to the larger list size together (W478)", async () => {
		const bot = await metrics("[data-bot-id='alice']");
		const botFace = await metrics("[data-bot-id='alice'] .gui-bot-row-face");
		const roomFaces = await metrics("[data-group-id='design'] .gui-group-faces");
		expect(bot.minHeight).toBe("72px");
		expect(botFace.w).toBe(46);
		expect(botFace.h).toBe(46);
		// The room's member stack occupies the same slot so both names start on one x.
		expect(roomFaces.w).toBe(46);
		expect(roomFaces.w).toBe(botFace.w);
	});
});

describe("bot lane rows: flat at rest, ring only on the selected row (W450)", () => {
	test("resting room and bot rows are transparent with no ring/shadow", async () => {
		const room = await metrics("[data-group-id='design']");
		const bot = await metrics("[data-bot-id='alice']");
		expect(room.bg).toBe(TRANSPARENT);
		expect(bot.bg).toBe(TRANSPARENT);
		expect(room.shadow).toBe(NONE);
		expect(bot.shadow).toBe(NONE);
	});

	test("the selected bot row owns the only ring + tinted surface", async () => {
		const resting = await metrics("[data-bot-id='alice']");
		const selected = await metrics("[data-bot-id='bob']");
		expect(selected.bg).not.toBe(TRANSPARENT);
		expect(selected.bg).not.toBe(resting.bg);
		expect(selected.shadow).not.toBe(NONE);
		expect(selected.shadow).toContain("inset");
		expect(selected.color).not.toBe(resting.color);
	});

	test("hover on a resting row is a fill wash with no outer frame", async () => {
		const rest = await metrics("[data-bot-id='alice']");
		await page.hover("[data-bot-id='alice']");
		await new Promise(resolve => setTimeout(resolve, 200));
		const hovered = await metrics("[data-bot-id='alice']");
		expect(hovered.bg).not.toBe(rest.bg);
		expect(hovered.shadow).toBe(NONE);
	});

	test("hovering the selected row keeps its ring", async () => {
		const selected = await metrics("[data-bot-id='bob']");
		await page.hover("[data-bot-id='bob']");
		await new Promise(resolve => setTimeout(resolve, 200));
		const hovered = await metrics("[data-bot-id='bob']");
		expect(hovered.bg).toBe(selected.bg);
		expect(hovered.shadow).toBe(selected.shadow);
		expect(hovered.shadow).not.toBe(NONE);
	});

	test("a room row wears the same selected ring from aria-current alone", async () => {
		const before = await metrics("[data-group-id='design']");
		expect(before.shadow).toBe(NONE);
		await page.evaluate(() => {
			const el = document.querySelector("[data-group-id='design']")!;
			el.setAttribute("aria-current", "true");
			el.classList.add("gui-side-panel-row--active");
		});
		await new Promise(resolve => setTimeout(resolve, 200));
		const selected = await metrics("[data-group-id='design']");
		const bot = await metrics("[data-bot-id='bob']");
		expect(selected.shadow).not.toBe(NONE);
		expect(selected.bg).not.toBe(TRANSPARENT);
		expect(selected.shadow).toBe(bot.shadow);
		expect(selected.bg).toBe(bot.bg);
	});
});

describe("hide drop zone appears only during a hideable drag (W492)", () => {
	test("rest has no hide bar; the armed zone renders outside the scroller at 40px and stops animating under reduced motion", async () => {
		const rest = await page.evaluate(() => ({
			zone: document.querySelector("[data-bot-zone='hidden']") !== null,
			bar: document.querySelector(".gui-bot-drop-hidden") !== null,
		}));
		expect(rest.zone).toBe(false);
		expect(rest.bar).toBe(false);

		const armed = await page.evaluate(() => {
			const panel = document.querySelector<HTMLElement>(".gui-side-panel")!;
			const scroll = document.querySelector<HTMLElement>(".gui-side-panel-scroll")!;
			const zone = document.createElement("div");
			zone.className = "gui-bot-drop-hidden gui-bot-drop-hidden--armed";
			zone.dataset.botZone = "hidden";
			zone.textContent = "Drop here to hide this Bot";
			panel.appendChild(zone);
			const rect = zone.getBoundingClientRect();
			const scrollRect = scroll.getBoundingClientRect();
			const style = getComputedStyle(zone);
			return {
				inScroll: scroll.contains(zone),
				h: Math.round(rect.height * 10) / 10,
				top: rect.top,
				scrollBottom: scrollRect.bottom,
				display: style.display,
				minHeight: style.minHeight,
				animationName: style.animationName,
			};
		});
		expect(armed.inScroll).toBe(false);
		expect(armed.display).toBe("flex");
		expect(armed.minHeight).toBe("40px");
		expect(Math.round(armed.h)).toBe(40);
		expect(armed.top).toBeGreaterThanOrEqual(armed.scrollBottom - 1);
		expect(armed.animationName).toBe("gui-bot-hint-in");

		await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
		const reduced = await page.evaluate(
			() => getComputedStyle(document.querySelector(".gui-bot-drop-hidden")!).animationName,
		);
		expect(reduced).toBe("none");
		await page.emulateMediaFeatures([]);

		await page.evaluate(() => document.querySelector("[data-bot-zone='hidden']")?.remove());
		const gone = await page.evaluate(() => document.querySelector("[data-bot-zone='hidden']") === null);
		expect(gone).toBe(true);
	});
});
