/**
 * Pinned-tile settled-hover preview (W274).
 *
 * The card used to render inside the tile button (absolute, top: 100%+6px) —
 * but the tiles grid is its own scroll box (`overflow-y: auto`, max-height
 * 40vh), so the card was clipped at the grid's bottom edge to a sliver
 * instead of floating over the list below. It now renders through the
 * shared floating-menu portal anchored to the tile: fixed positioning
 * escapes the clipping ancestor, and the helper flips/clamps at the edges.
 *
 * Measured here:
 *  1. the card's full box paints below the tile row (its bottom crosses the
 *     grid's bottom edge — impossible while it lived inside the clip);
 *  2. the list below is not pushed: the first row keeps its place and the
 *     card floats OVER it (portal + fixed, out of flow);
 *  3. an edge (third-column) tile's card clamps inside the pane instead of
 *     running past its right edge.
 */
import type { CSSProperties } from "react";
import BotLanePanel from "../../src/plugins/bot-lane/panel";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readBox, readElement } from "../gui-probe-helpers";

const bots = [
	{
		// Main AND pinned, the user's exact setup: the tile row is the pinned
		// set (an unpinned main bot sits in the list, not the grid).
		id: "bot2",
		name: "Bot 2",
		main: true,
		pinned: true,
		activity: { text: "Hi, I'm Bot 2 — ready to help. What should I focus on first?", working: false, updatedAt: 1 },
	},
	{
		id: "hagen",
		name: "Hagen·统筹",
		pinned: true,
		activity: { text: "调研范围已确认，下一步整理参考实现并同步给各位", working: false, updatedAt: 2 },
	},
	{
		id: "leo",
		name: "Leo·研发",
		pinned: true,
		activity: { text: "r15 已通过，正在按反馈调整配色与间距细节", working: false, updatedAt: 3 },
	},
	{
		id: "dan",
		name: "蛋总·HR",
		pinned: false,
		activity: null,
		purpose: "招聘流程与入职材料",
	},
];

const panel = (
	<div className="gui-side-keeper" data-panel="bot" style={{ "--gui-side-w": "280px", height: 560 } as CSSProperties}>
		<BotLanePanel
			rpc={
				{
					request: async (method: string) => (method === "bot.list" ? bots : method === "group.list" ? [] : null),
				} as never
			}
		/>
	</div>
);

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function hoverTile(botId: string): Promise<void> {
	// The list reads resolve async: wait for the tile to actually mount.
	for (let attempt = 0; attempt < 20; attempt++) {
		const tile = document.body.querySelector<HTMLElement>(`[data-bot-tile][data-bot-id='${botId}']`);
		if (tile) {
			tile.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
			break;
		}
		await sleep(50);
	}
	// 350ms settle timer + the floating layer's two-frame enter. Headless
	// rAF ticks slowly (the capsule scenario measured the same lag), so
	// settle well past it before capture or the card reads opacity 0.
	await sleep(1800);
}

function previewMeasurements(body: ParentNode) {
	const preview = body.querySelector("[data-bot-tile-preview]");
	const grid = body.querySelector("[data-bot-zone='tiles']");
	const keeper = body.querySelector(".gui-side-keeper");
	const firstRow = body.querySelector("[data-bot-zone='list'] [data-bot-id]");
	const previewBox = readBox(preview);
	const gridBox = readBox(grid);
	const keeperBox = readBox(keeper);
	const rowBox = readBox(firstRow);
	return {
		elements: {
			preview: readElement(preview),
			grid: readElement(grid),
			firstRow: readElement(firstRow),
		},
		// Viewport margins of the card's four edges (negative = off-screen).
		marginLeft: previewBox ? Math.round(previewBox.left) : null,
		marginRight: previewBox ? Math.round(window.innerWidth - (previewBox.left + previewBox.w)) : null,
		marginTop: previewBox ? Math.round(previewBox.top) : null,
		marginBottom: previewBox ? Math.round(window.innerHeight - (previewBox.top + previewBox.h)) : null,
		// The escape proof: the card's bottom sits BELOW the tiles grid's own
		// bottom edge, where the grid's scroll clip used to cut it off.
		crossesGridBottom: previewBox && gridBox ? previewBox.top + previewBox.h > gridBox.top + gridBox.h + 8 : false,
		// Inside the pane horizontally (edge-tile clamp), edge to edge.
		insidePaneX:
			previewBox && keeperBox
				? previewBox.left >= keeperBox.left - 1 &&
					previewBox.left + previewBox.w <= keeperBox.left + keeperBox.w + 1
				: false,
		// Floating over the list, not pushing it: the first row still paints
		// at its own place while the card overlaps its band.
		rowPresent: rowBox !== null && rowBox.h > 0,
		cardOverlapsRowBand:
			previewBox && rowBox ? previewBox.top < rowBox.top && previewBox.top + previewBox.h > rowBox.top : false,
	};
}

const scenarios = {
	"tile-hover-preview-floats": {
		// Viewport capture: the card is a fixed portal layer; element
		// screenshots paint it from a stale surface (or not at all).
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(panel, root);
			await sleep(150);
			await hoverTile("bot2");
		},
		async measure(body: ParentNode) {
			return previewMeasurements(body);
		},
		expect: {
			preview: { "box.h": { min: 44 } },
			crossesGridBottom: true,
			insidePaneX: true,
			rowPresent: true,
			cardOverlapsRowBand: true,
		},
	},
	"tile-hover-preview-edge-clamp": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(panel, root);
			await sleep(150);
			await hoverTile("leo");
		},
		async measure(body: ParentNode) {
			return previewMeasurements(body);
		},
		expect: {
			preview: { "box.h": { min: 44 } },
			crossesGridBottom: true,
			insidePaneX: true,
			rowPresent: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
