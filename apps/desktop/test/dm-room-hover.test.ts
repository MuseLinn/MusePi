import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { ensureChromiumExecutable } from "../../../packages/coding-agent/src/tools/browser/launch";

/**
 * DM room chrome:hover + press (W447, real cascade).
 *
 * Two reported failures pinned here, both only observable with a real
 * pointer (happy-dom cannot drive `:hover` / `:active`):
 *  1. The DM island capsule is ONE hover surface. The head row is
 *     hit-transparent, so the capsule itself must take pointer events — else
 *     only its inner segment buttons registered hover and the close × only
 *     appeared over a bot name or the ×'s own corner. Hovering the swap glyph
 *     / capsule body must both paint the body hover tint AND reveal the ×.
 *  2. The bottom "返回原会话" capsule must answer hover (lift + stronger
 *     shadow) and press (scale down), not sit statically.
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
const CASCADE =
	[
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
		.join("\n") +
	// The island body's surface now comes from the shared liquid-glass pane
	// (ChatView puts gui-liquid-glass + gui-pane-regular on the same element).
	fs.readFileSync(path.resolve(import.meta.dir, "../../../packages/client-core/src/styles/liquid-glass.css"), "utf8");

const FIXTURE = `
	<div class="gui-shell gui-chat-column" id="shell" style="height: 620px; width: 760px; position: relative; background: var(--color-surface)">
		<div class="gui-chat-head">
			<div class="gui-chat-head-left"></div>
			<div class="gui-agent-island-body gui-liquid-glass gui-pane-regular">
				<span class="gui-bot-dm-capsule" data-bot-dm-capsule="">
					<span class="gui-bot-dm-capsule-bot">
						<button type="button" class="gui-bot-dm-capsule-seg" data-bot-dm-seg="leo">
							<span class="gui-agent-avatar" style="width:20px;height:20px;display:block"></span>
							<span class="gui-bot-dm-capsule-name">Leo</span>
						</button>
					</span>
					<span class="gui-bot-dm-capsule-bot">
						<span class="gui-bot-dm-capsule-swap" aria-hidden="true">⇄</span>
						<button type="button" class="gui-bot-dm-capsule-seg" data-bot-dm-seg="hagen">
							<span class="gui-agent-avatar" style="width:20px;height:20px;display:block"></span>
							<span class="gui-bot-dm-capsule-name">Hagen</span>
						</button>
					</span>
				</span>
				<button type="button" class="gui-dm-island-close" data-bot-dm-close-island="">×</button>
			</div>
		</div>
		<div class="gui-dm-probe-wrap" style="position:absolute; inset:0; pointer-events:none">
			<div class="gui-dm-close-row">
				<button type="button" class="gui-dm-close-capsule" data-bot-dm-close-bottom="">返回原会话</button>
			</div>
		</div>
	</div>`;

const executablePath = await ensureChromiumExecutable();
if (!executablePath) throw new Error("No Chromium executable resolved");
const browser: Browser = await puppeteer.launch({ executablePath, headless: true });
const page: Page = await browser.newPage();

beforeAll(async () => {
	await page.setViewport({ width: 900, height: 700 });
});

beforeEach(async () => {
	await page.setContent(`<style>${TOKENS}\n${LAYOUT_TOKENS}\n${CASCADE}</style>${FIXTURE}`);
	// Every test starts with the pointer away from the fixture.
	await page.mouse.move(2, 2);
	await new Promise(resolve => setTimeout(resolve, 30));
});

afterAll(async () => {
	await browser.close();
}, 60_000);

async function closeOpacity(): Promise<string> {
	return page.evaluate(() => getComputedStyle(document.querySelector(".gui-dm-island-close")!).opacity);
}

async function bodySurface(): Promise<{ background: string; color: string }> {
	return page.evaluate(() => {
		const style = getComputedStyle(document.querySelector(".gui-agent-island-body")!);
		return { background: style.backgroundColor, color: style.color };
	});
}

async function islandTransform(): Promise<string> {
	return page.evaluate(() => getComputedStyle(document.querySelector(".gui-agent-island-body")!).transform);
}

/** Poll a computed style until a transition settles; fixed sleeps raced CI load. */
async function waitFor<T>(read: () => Promise<T>, accept: (value: T) => boolean, timeoutMs = 4_000): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const value = await read();
		if (accept(value) || Date.now() >= deadline) return value;
		await new Promise(resolve => setTimeout(resolve, 30));
	}
}

describe("DM island capsule hover surface (W447)", () => {
	test("the capsule itself takes pointer events so its whole body is hoverable", async () => {
		const pe = await page.evaluate(
			() => getComputedStyle(document.querySelector(".gui-bot-dm-capsule")!).pointerEvents,
		);
		expect(pe).toBe("auto");
	});

	test("hovering the swap glyph reveals the close button and tints the body", async () => {
		expect(await closeOpacity()).toBe("0");
		const rest = await bodySurface();
		await page.hover(".gui-bot-dm-capsule-swap");
		await waitFor(closeOpacity, value => value === "1");
		expect(await closeOpacity()).toBe("1");
		const hovered = await bodySurface();
		expect(hovered.background).not.toBe(rest.background);
		expect(hovered.color).not.toBe(rest.color);
	});

	test("hovering the capsule padding (outside the bot name buttons) also reveals the close button", async () => {
		const box = await page.evaluate(() => {
			const rect = document.querySelector(".gui-bot-dm-capsule")!.getBoundingClientRect();
			return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
		});
		// A point inside the capsule's padding (3px from its top edge), above
		// the segment buttons' own boxes.
		await page.mouse.move(box.x + box.width - 4, box.y + 1.5);
		await waitFor(closeOpacity, value => value === "1");
		expect(await closeOpacity()).toBe("1");
	});

	test("pressing a capsule segment scales the island body while held", async () => {
		const box = await page.evaluate(() => {
			const rect = document.querySelector('[data-bot-dm-seg="leo"]')!.getBoundingClientRect();
			return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
		});
		await page.mouse.move(box.x, box.y);
		await page.mouse.down();
		const pressed = await waitFor(islandTransform, value => value.includes("0.97"));
		expect(pressed).toContain("0.97");
		await page.mouse.up();
		const released = await waitFor(islandTransform, value => !value.includes("0.97"));
		expect(released).not.toContain("0.97");
	});
});

describe("bottom return capsule hover + press (W447)", () => {
	async function capsuleStyle(): Promise<{
		transform: string;
		background: string;
		boxShadow: string;
	}> {
		return page.evaluate(() => {
			const style = getComputedStyle(document.querySelector(".gui-dm-close-capsule")!);
			return {
				transform: style.transform,
				background: style.backgroundColor,
				boxShadow: style.boxShadow,
			};
		});
	}

	test("hover lifts it with a deeper surface; press scales it down", async () => {
		const rest = await capsuleStyle();
		expect(rest.transform).toBe("none");
		await page.hover(".gui-dm-close-capsule");
		const hovered = await waitFor(
			capsuleStyle,
			value =>
				value.transform.includes("-1") &&
				value.background !== rest.background &&
				value.boxShadow !== rest.boxShadow,
		);
		expect(hovered.transform).not.toBe("none");
		expect(hovered.transform).toContain("-1"); // translateY(-1px) -> matrix(…, -1)
		expect(hovered.background).not.toBe(rest.background);
		expect(hovered.boxShadow).not.toBe(rest.boxShadow);

		await page.mouse.down();
		const pressed = await waitFor(capsuleStyle, value => value.transform.includes("0.97"));
		expect(pressed.transform).toContain("0.97");
		await page.mouse.up();
	});
});
