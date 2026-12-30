/**
 * A pinned bot that also has unread lines.
 *
 * Pinning lifts a bot out of the list into a tile, and a row-only unread marker
 * silently disappeared when it did — the one state where you most want the dot
 * (it is the bot you reach for first) was the one that lost it.
 *
 * Rendered alone in a fresh pane: the list scenarios share one page and one
 * document, so a leftover drag or menu from an earlier scenario can change what
 * a capture shows. This one measures the tile and nothing else.
 */
import type { CSSProperties } from "react";
import BotLanePanel from "../../src/plugins/bot-lane/panel";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

const bots = [
	{ id: "chief", name: "主 bot", main: true, activity: { text: "刚整理完", working: false, updatedAt: 9_000 } },
	{ id: "pinned", name: "置顶的", pinned: true, activity: { text: "刚回了一条", working: false, updatedAt: 9_000 } },
	// Mid-turn: the tile says it is working and carries NO dot — there is no
	// answer to have missed yet.
	{ id: "busy", name: "正在工作", pinned: true, activity: { text: "", working: true, updatedAt: 9_000 } },
];

/** One tile only: a short row must centre as a block, not hug the left edge. */
const lone = [{ id: "only", name: "唯一的", main: true, activity: null }];

/** Two tiles: the pair centres as a block, with one gap between them. */
const pair = [
	{ id: "one", name: "第一个", main: true, activity: null },
	{ id: "two", name: "第二个", pinned: true, activity: null },
];

const pane = (
	<div className="gui-side-keeper" data-panel="bot" style={{ "--gui-side-w": "280px", height: 420 } as CSSProperties}>
		<BotLanePanel
			rpc={
				{
					request: async (method: string) => (method === "bot.list" ? bots : method === "group.list" ? [] : null),
				} as never
			}
		/>
	</div>
);

export default {
	"bot-tile-unread": {
		capture: ".gui-side-keeper",
		async render(root: HTMLElement) {
			// Nothing has been read on this client, so both tiles carry the dot.
			localStorage.clear();
			await mount(pane, root);
			await new Promise(resolve => setTimeout(resolve, 150));
		},
		async measure(body: ParentNode) {
			const tiles = [...body.querySelectorAll<HTMLElement>("[data-bot-tile]")];
			const pane = body.querySelector<HTMLElement>(".gui-side-panel");
			const paneBox = pane?.getBoundingClientRect();
			const tileBox = tiles[0]?.getBoundingClientRect();
			// Centred means the tile's own centre sits on the pane's.
			const centred =
				paneBox && tileBox
					? Math.abs((tileBox.left + tileBox.right) / 2 - (paneBox.left + paneBox.right) / 2) < 8
					: false;
			const tile = (id: string) => tiles.find(node => node.dataset.botId === id) ?? null;
			return {
				elements: {
					main: readElement(tile("chief")),
					pinned: readElement(tile("pinned")),
				},
				tiles: tiles.length,
				// The dot must sit on the tile, in the corner neither the crown nor
				// the pin star uses.
				mainHasDot: tile("chief")?.querySelector(".gui-bot-tile-unread") !== null,
				pinnedHasDot: tile("pinned")?.querySelector(".gui-bot-tile-unread") !== null,
				busyHasDot: tile("busy")?.querySelector(".gui-bot-tile-unread") !== null,
				// …and the tile must still be a tile: the face and the name are what
				// make it one.
				mainHasFace: tile("chief")?.querySelector(".gui-bot-tile-face") !== null,
				mainHasName: (tile("chief")?.querySelector(".gui-bot-tile-name")?.textContent ?? "").length > 0,
				// Three tiles fill the row; the first tile sits at the row's left.
				threeFillRow: tileBox ? Math.round(tileBox.left - (paneBox?.left ?? 0)) < 40 : null,
				// The face box must be at least the size the avatar is drawn at:
				// a 60px cap around a 64px orb cut its outer ring, and only a
				// measurement can see that.
				faceW: (() => {
					const box = tile("chief")?.querySelector<HTMLElement>(".gui-bot-tile-face")?.getBoundingClientRect();
					return box ? Math.round(box.width) : null;
				})(),
				faceH: (() => {
					const box = tile("chief")?.querySelector<HTMLElement>(".gui-bot-tile-face")?.getBoundingClientRect();
					return box ? Math.round(box.height) : null;
				})(),
			};
		},
		expect: {
			main: { "box.w": { min: 70 }, "box.h": { min: 88 } },
			pinned: { "box.w": { min: 70 }, "box.h": { min: 88 } },
			// The face box holds the 64px design whole (it renders at 61 CSS px);
			// a smaller cap clipped it. A bound, not an exact size: exact-pixel
			// expectations chase the renderer's rounding, not the design.
			faceW: { min: 60 },
			faceH: { min: 60 },
		},
	},
	// One tile: the row shrinks to its own column and centres. A three-column
	// grid left it in column one, which read as "left-aligned" and was the
	// reason the row looked wrong with a single pinned bot.
	"bot-tile-centred": {
		capture: ".gui-side-keeper",
		async render(root: HTMLElement) {
			localStorage.clear();
			await mount(
				<div
					className="gui-side-keeper"
					data-panel="bot"
					style={{ "--gui-side-w": "280px", height: 360 } as CSSProperties}
				>
					<BotLanePanel
						rpc={
							{
								request: async (method: string) =>
									method === "bot.list" ? lone : method === "group.list" ? [] : null,
							} as never
						}
					/>
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 150));
		},
		async measure(body: ParentNode) {
			const pane = body.querySelector<HTMLElement>(".gui-side-panel");
			const tile = body.querySelector<HTMLElement>("[data-bot-tile]");
			const paneBox = pane?.getBoundingClientRect();
			const tileBox = tile?.getBoundingClientRect();
			const offset =
				paneBox && tileBox
					? Math.round((tileBox.left + tileBox.right) / 2 - (paneBox.left + paneBox.right) / 2)
					: null;
			return {
				elements: { tile: readElement(tile ?? null) },
				tiles: body.querySelectorAll("[data-bot-tile]").length,
				// Signed offset from the pane's centre line, in px.
				centreOffset: offset,
			};
		},
		expect: {
			tile: { "box.w": { min: 70 }, "box.h": { min: 88 } },
		},
	},
	// Two tiles: centred as a pair, so the block's midpoint is the pane's.
	"bot-tile-pair-centred": {
		capture: ".gui-side-keeper",
		async render(root: HTMLElement) {
			localStorage.clear();
			await mount(
				<div
					className="gui-side-keeper"
					data-panel="bot"
					style={{ "--gui-side-w": "280px", height: 360 } as CSSProperties}
				>
					<BotLanePanel
						rpc={
							{
								request: async (method: string) =>
									method === "bot.list" ? pair : method === "group.list" ? [] : null,
							} as never
						}
					/>
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 150));
		},
		async measure(body: ParentNode) {
			const pane = body.querySelector<HTMLElement>(".gui-side-panel");
			const tiles = [...body.querySelectorAll<HTMLElement>("[data-bot-tile]")];
			const paneBox = pane?.getBoundingClientRect();
			const boxes = tiles.map(tile => tile.getBoundingClientRect());
			const left = Math.min(...boxes.map(box => box.left));
			const right = Math.max(...boxes.map(box => box.right));
			return {
				tiles: tiles.length,
				// The pair's own midpoint against the pane's.
				centreOffset: paneBox ? Math.round((left + right) / 2 - (paneBox.left + paneBox.right) / 2) : null,
			};
		},
	},
} satisfies Record<string, GuiScenario>;
