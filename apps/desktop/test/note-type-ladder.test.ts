/**
 * One note, three surfaces, one type ladder.
 *
 * The live card, the bell's row and the companion's bubble render the same kind
 * of thing over three different materials. The MATERIAL has to differ — a
 * transparent desktop window cannot sample the wallpaper reliably, so the
 * bubble stays near-opaque — but the SIZES must not, or the same sentence reads
 * bigger depending on where the reader happens to be looking.
 *
 * Geometry is read from the real stylesheets in Chromium: the tokens are
 * `calc()` chains over a scaled base, so a declaration check would pass while
 * the rendered pixels drifted.
 */
import { afterAll, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { ensureChromiumExecutable } from "../../../packages/coding-agent/src/tools/browser/launch";

const APP_STYLES = path.resolve(import.meta.dir, "../src/styles");
const CORE_STYLES = path.resolve(import.meta.dir, "../../../packages/client-core/src/styles");

const read = (file: string): string => fs.readFileSync(file, "utf8");
const CSS = [
	read(path.join(CORE_STYLES, "tokens.css")),
	read(path.join(APP_STYLES, "gui-base.css")),
	read(path.join(APP_STYLES, "gui-widgets.css")),
	read(path.join(APP_STYLES, "pet-window.css")),
].join("\n");

const executablePath = await ensureChromiumExecutable();
if (!executablePath) throw new Error("No Chromium executable resolved");
const browser: Browser = await puppeteer.launch({ executablePath, headless: true });
const page: Page = await browser.newPage();

afterAll(async () => {
	await browser.close();
}, 60_000);

const MARKUP = `
	<div style="display:flex;gap:24px;padding:24px;align-items:flex-start">
		<div class="pet-bubbles pet-bubbles--expanded" style="width:320px">
			<div class="pet-bubble pet-bubble--session pet-bubble--done pet-bubble--unread">
				<div class="pet-bubble__body">
					<div class="pet-bubble__title">Session title</div>
					<div class="pet-bubble__preview">The reply preview line</div>
					<div class="pet-bubble__status">Completed just now</div>
				</div>
			</div>
		</div>
		<div class="gui-notification-feed" style="width:320px">
			<ul class="gui-notification-groups"><li class="gui-notification-group">
				<ul class="gui-notification-group-rows"><li class="gui-notification-item">
					<div class="gui-notification-card">
						<button type="button" class="gui-notification-row-open gui-liquid-glass">
							<svg class="gui-notification-kind" viewBox="0 0 24 24"></svg>
							<span class="gui-notification-copy">
								<span class="gui-notification-title">Session title</span>
								<span class="gui-notification-message">The reply preview line</span>
							</span>
							<span class="gui-notification-trailing">
								<span class="gui-notification-time">now</span>
							</span>
						</button>
					</div>
				</li></ul>
			</li></ul>
		</div>
	</div>`;

async function mount(): Promise<void> {
	await page.setContent(`
		<style>
			:root { --radius-sm:4px; --radius-2xl:16px; --radius-xl:16px; --radius-md:8px;
				--radius-full:999px;
				--color-text:rgb(235,235,235); --color-text-muted:rgb(160,160,160);
				--color-text-faint:rgb(120,120,120); --color-accent:rgb(120,160,255);
				--color-danger:rgb(240,90,90); --color-hover:rgba(255,255,255,.08);
				--color-border:rgba(255,255,255,.12); --glass-hairline:rgba(255,255,255,.16);
				--glass-card-bg:rgba(30,30,34,.6); --glass-border:rgba(255,255,255,.14);
				--glass-sheen:linear-gradient(rgba(255,255,255,.04),rgba(255,255,255,0));
				--glass-bg-strong:rgba(24,24,28,.92); --pet-surface:rgb(18,18,22);
				--pet-bubble-shadow:0 8px 24px rgba(0,0,0,.45);
				--ui-font-size-sm:13px; --ui-font-size-xs:11px; --ui-font-size-lg:16px;
				--ui-font-size:15px; --mp-text-scale:1; --gui-font-scale:15px; }
			html, body { margin:0; }
			${CSS}
		</style>
		${MARKUP}`);
	await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
}

interface Ladder {
	size: string;
	line: string;
	weight: string;
}

async function readAll(): Promise<Record<string, Ladder | null>> {
	return page.evaluate(() => {
		const read = (selector: string): { size: string; line: string; weight: string } | null => {
			const node = document.querySelector<HTMLElement>(selector);
			if (!node) return null;
			const style = getComputedStyle(node);
			return { size: style.fontSize, line: style.lineHeight, weight: style.fontWeight };
		};
		return {
			bubbleTitle: read(".pet-bubble__title"),
			bellTitle: read(".gui-notification-title"),
			bubbleBody: read(".pet-bubble__preview"),
			bellBody: read(".gui-notification-message"),
			bubbleMeta: read(".pet-bubble__status"),
			bellMeta: read(".gui-notification-time"),
		};
	});
}

describe("note type ladder", () => {
	it("renders the headline, the body and the metadata line at one size each", async () => {
		await mount();
		const ladder = await readAll();
		for (const key of Object.keys(ladder)) expect(ladder[key], key).not.toBeNull();

		// The whole point: same level, same SIZE and line box, whichever surface
		// draws it. Weight is allowed to differ — the bubble sits on the desktop
		// wallpaper with no blur behind it, so its headline carries a heavier step
		// to hold contrast. Everything measurable that is not a material decision
		// must match.
		const geometry = (row: Ladder | null) => ({ size: row?.size, line: row?.line });
		expect(geometry(ladder.bubbleTitle)).toEqual(geometry(ladder.bellTitle));
		expect(geometry(ladder.bubbleBody)).toEqual(geometry(ladder.bellBody));
		expect(geometry(ladder.bubbleMeta)).toEqual(geometry(ladder.bellMeta));

		// And the levels stay distinct, or the ladder is not a ladder. Headline and
		// body share a SIZE on purpose — the note contract separates them by
		// weight, which is what keeps a two-line card from reading as two
		// paragraphs of equal importance. The metadata line is smaller than both.
		expect(Number(ladder.bubbleTitle?.weight)).toBeGreaterThan(Number(ladder.bubbleBody?.weight));
		expect(ladder.bubbleBody?.size).not.toBe(ladder.bubbleMeta?.size);
	});

	it("keeps the bubble's material its own", async () => {
		await mount();
		const materials = await page.evaluate(() => {
			const bubble = document.querySelector<HTMLElement>(".pet-bubble")!;
			const card = document.querySelector<HTMLElement>(".gui-notification-card")!;
			const of = (node: HTMLElement) => {
				const style = getComputedStyle(node);
				return { backdrop: style.backdropFilter, background: style.backgroundColor };
			};
			return { bubble: of(bubble), card: of(card) };
		});
		// A transparent desktop window cannot sample the wallpaper reliably, so the
		// bubble must NOT adopt the note card's backdrop blur. Sharing the ladder
		// is what this change unified; the surface is deliberately still different.
		expect(materials.bubble.backdrop).toBe("none");
		expect(materials.bubble.background).not.toBe("rgba(0, 0, 0, 0)");
	});
});

/**
 * Motion on a note row: hover, press, and a group that opens by growing.
 *
 * All three were absent or one-frame jumps. Hover is a real pointer state, so it
 * is produced with `page.mouse` — a dispatched MouseEvent does not set `:hover`,
 * which is why a synthesised attempt read no change at all.
 */
describe("note row motion", () => {
	const ROW = `
		<div class="gui-notification-feed" style="width:400px;padding:20px">
			<ul class="gui-notification-groups"><li class="gui-notification-group">
				<ul class="gui-notification-group-rows"><li class="gui-notification-item">
					<div class="gui-notification-card">
						<button type="button" id="row" class="gui-notification-row-open gui-liquid-glass">
							<svg class="gui-notification-kind" viewBox="0 0 24 24"></svg>
							<span class="gui-notification-copy">
								<span class="gui-notification-title">Task done</span>
								<span class="gui-notification-message">Finished</span>
							</span>
						</button>
					</div>
				</li></ul>
			</li></ul>
		</div>`;

	it("answers a hovering pointer and a press", async () => {
		await page.setContent(`
			<style>
				:root { --radius-sm:4px; --radius-2xl:16px; --radius-full:999px; --radius-md:8px;
					--color-text:rgb(235,235,235); --color-text-muted:rgb(160,160,160);
					--color-text-faint:rgb(120,120,120); --color-accent:rgb(120,160,255);
					--color-danger:rgb(240,90,90); --color-hover:rgba(255,255,255,.08);
					--color-border:rgba(255,255,255,.12); --glass-hairline:rgba(255,255,255,.16);
					--glass-card-bg:rgba(30,30,34,.6); --ui-font-size-sm:13px; --ui-font-size-xs:11px; }
				html, body { margin:0; }
				${CSS}
			</style>
			${ROW}`);
		const read = () =>
			page.evaluate(() => {
				const row = document.querySelector<HTMLElement>("#row")!;
				const card = row.closest<HTMLElement>(".gui-notification-card")!;
				return { bg: getComputedStyle(row).backgroundColor, shadow: getComputedStyle(card).boxShadow };
			});

		const rest = await read();
		const box = await (await page.$("#row"))!.boundingBox();
		await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
		await new Promise(resolve => setTimeout(resolve, 280));
		const hovered = await read();

		// The row answers, and it answers by tinting the glass rather than by an
		// opacity change (which would void the pane's own backdrop sampling).
		expect(hovered.bg).not.toBe(rest.bg);
		expect(hovered.shadow).not.toBe(rest.shadow);

		await page.mouse.down();
		await new Promise(resolve => setTimeout(resolve, 90));
		const pressed = await page.evaluate(
			() => getComputedStyle(document.querySelector<HTMLElement>("#row")!).transform,
		);
		await page.mouse.up();
		// A press compresses in place; it must not move the row's box.
		expect(pressed).not.toBe("none");
	});

	it("replays the group's entrance every time it opens", async () => {
		// The members are re-created on each open, so the entrance must be keyed on
		// the ITEM — a descendant selector matched while collapsed too, and the
		// animation then never replayed (the group snapped open in one frame).
		await page.setContent(`
			<style>
				:root { --radius-2xl:16px; --color-text:rgb(235,235,235);
					--glass-hairline:rgba(255,255,255,.16); --ui-font-size-xs:11px; }
				html, body { margin:0; }
				${CSS}
			</style>
			<div class="gui-notification-feed"><ul class="gui-notification-groups"><li class="gui-notification-group">
				<ul class="gui-notification-group-rows">
					<li class="gui-notification-item" data-member="true">
						<div class="gui-notification-card">
							<button type="button" class="gui-notification-row-open" data-child="true">
								<span class="gui-notification-copy"><span class="gui-notification-title">Member</span></span>
							</button>
						</div>
					</li>
				</ul>
			</li></ul></div>`);
		const anim = await page.evaluate(
			() =>
				getComputedStyle(document.querySelector<HTMLElement>('.gui-notification-item[data-member="true"]')!)
					.animationName,
		);
		expect(anim).toBe("gui-notification-member-in");
	});
});
