import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { ensureChromiumExecutable } from "../../../packages/coding-agent/src/tools/browser/launch";

/**
 * Island + DM capsule motion contracts (real cascade).
 *
 * Pins the fixes for the "island expand/collapse snaps and blinks" report:
 *  - the notice enter animation resolves to real keyframes (the old
 *    `--gui-island-stretch-ease` token was undefined, which invalidated the
 *    whole `animation` shorthand at computed-value time);
 *  - the deck hairline and exit snapshots carry transitions/layout so fold
 *    and pod collapse animate instead of popping;
 *  - DM capsule segments and the bottom return capsule animate on their own
 *    elements without touching the rest geometry;
 *  - reduced motion disables every one of these transitions and animations.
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

const FIXTURE = `
	<div class="gui-shell gui-chat-column" id="shell" style="height: 620px; width: 760px; position: relative; background: var(--color-surface)">
		<div class="gui-chat-head">
			<div class="gui-agent-island-body">
				<button type="button" class="gui-agent-island" data-agent-status="idle" data-notice="memory">
					<span class="gui-agent-island-avatar"><span class="gui-agent-avatar" style="width:28px;height:28px;display:block"></span></span>
					<span class="gui-agent-island-copy">
						<span class="gui-agent-island-line"><span class="gui-agent-island-name">Forge</span></span>
						<span class="gui-agent-island-meta">
							<span class="gui-agent-island-notice" data-kind="memory">
								<span class="gui-agent-island-notice-icon"></span>
								<span class="gui-agent-island-notice-text">记忆已更新</span>
							</span>
						</span>
					</span>
				</button>
				<div class="gui-island-deck">
					<div class="gui-island-deck-body">
						<div class="gui-island-pod-item" data-pod="todo" data-open>
							<button type="button" class="gui-island-pod" data-pod="todo" aria-expanded="true">
								<span class="gui-island-pod-label">任务</span>
							</button>
							<div class="gui-island-pod-panel" role="region" aria-label="任务">
								<div class="gui-island-todo">todo body</div>
							</div>
						</div>
					</div>
				</div>
			</div>
		</div>
		<div class="gui-dm-probe-wrap" style="position:absolute; inset:0; pointer-events:none">
			<span class="gui-bot-dm-capsule" data-bot-dm-capsule="">
				<span class="gui-bot-dm-capsule-bot">
					<button type="button" class="gui-bot-dm-capsule-seg" data-bot-dm-seg="leo">
						<span class="gui-bot-dm-capsule-name">Leo</span>
					</button>
				</span>
			</span>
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
	await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }]);
	await page.setContent(`<style>${TOKENS}\n${LAYOUT_TOKENS}\n${CASCADE}</style>${FIXTURE}`);
});

afterAll(async () => {
	await browser.close();
}, 60_000);

async function styleOf(selector: string, props: string[]): Promise<Record<string, string>> {
	return page.evaluate(
		(sel, keys) => {
			const el = document.querySelector(sel);
			if (!el) return { __missing: "1" };
			const style = getComputedStyle(el);
			const out: Record<string, string> = {};
			for (const key of keys) out[key] = style.getPropertyValue(key);
			return out;
		},
		selector,
		props,
	);
}

describe("island and DM capsule motion (real cascade)", () => {
	test("notice enter animation resolves to real keyframes instead of an undefined token", async () => {
		const notice = await styleOf(".gui-agent-island-notice", ["animation-name", "animation-duration"]);
		expect(notice["animation-name"]).toBe("gui-island-notice-in");
		expect(notice["animation-duration"]).not.toBe("0s");
	});

	test("island body transitions transform, background, border and shadow", async () => {
		const body = await styleOf(".gui-agent-island-body", ["transition-property"]);
		const props = body["transition-property"] ?? "";
		expect(props).toContain("transform");
		expect(props).toContain("background-color");
		expect(props).toContain("border-color");
		expect(props).toContain("box-shadow");
	});

	test("deck hairline transition and exit snapshots are wired", async () => {
		const deck = await styleOf(".gui-island-deck", ["transition-property"]);
		expect(deck["transition-property"]).toContain("border-top-color");
		const body = await styleOf(".gui-island-deck-body", ["position"]);
		expect(body.position).toBe("relative");
		// Exit snapshots are inserted at runtime; create them here to read
		// their positioning rules from the real cascade.
		const exits = await page.evaluate(() => {
			const deckBody = document.querySelector(".gui-island-deck-body")!;
			const deckExit = document.createElement("div");
			deckExit.className = "gui-island-deck-exit";
			deckBody.appendChild(deckExit);
			const podPanel = document.querySelector(".gui-island-pod-panel")!;
			const panelExit = podPanel.cloneNode(true) as HTMLElement;
			panelExit.className = "gui-island-pod-panel-exit";
			document.querySelector(".gui-island-pod-item")!.appendChild(panelExit);
			const deckStyle = getComputedStyle(deckExit);
			const panelStyle = getComputedStyle(panelExit);
			return {
				deckPosition: deckStyle.position,
				deckPointer: deckStyle.pointerEvents,
				panelPosition: panelStyle.position,
				panelPointer: panelStyle.pointerEvents,
				itemPosition: getComputedStyle(document.querySelector(".gui-island-pod-item")!).position,
			};
		});
		expect(exits.deckPosition).toBe("absolute");
		expect(exits.deckPointer).toBe("none");
		expect(exits.panelPosition).toBe("absolute");
		expect(exits.panelPointer).toBe("none");
		expect(exits.itemPosition).toBe("relative");
	});

	test("DM capsule segment and bottom capsule row carry their own motion", async () => {
		const seg = await styleOf(".gui-bot-dm-capsule-seg", ["transition-property"]);
		expect(seg["transition-property"] ?? "").toContain("background-color");
		const row = await styleOf(".gui-dm-close-row", ["animation-name", "animation-duration"]);
		expect(row["animation-name"]).toBe("gui-dm-close-row-in");
		expect(row["animation-duration"]).not.toBe("0s");
	});

	test("prefers-reduced-motion disables island and DM motion", async () => {
		await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
		const notice = await styleOf(".gui-agent-island-notice", ["animation-name"]);
		expect(notice["animation-name"]).toBe("none");
		const body = await styleOf(".gui-agent-island-body", ["transition-duration"]);
		expect(body["transition-duration"]).toBe("0s");
		const deck = await styleOf(".gui-island-deck", ["transition-duration"]);
		expect(deck["transition-duration"]).toBe("0s");
		const row = await styleOf(".gui-dm-close-row", ["animation-name"]);
		expect(row["animation-name"]).toBe("none");
	});
});
