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

const pane = (
	<div className="gui-side-keeper" data-panel="bot" style={{ "--gui-side-w": "280px", height: 420 } as CSSProperties}>
		<BotLanePanel
			rpc={
				{
					request: async (method: string) =>
						method === "bot.list" ? bots : method === "group.list" ? [] : null,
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
			};
		},
		expect: {
			main: { "box.w": { min: 70 }, "box.h": { min: 88 } },
			pinned: { "box.w": { min: 70 }, "box.h": { min: 88 } },
		},
	},
} satisfies Record<string, GuiScenario>;
