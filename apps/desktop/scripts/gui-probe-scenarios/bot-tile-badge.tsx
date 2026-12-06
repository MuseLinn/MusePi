/**
 * Where the main bot's badge sits, measured against the picture it marks.
 *
 * The badge is a role read off the picture, so it must sit in the picture's own
 * corner. It used to be positioned against the whole TILE, and a tile is the
 * face plus its name line — so whenever the face drew smaller than the tile, the
 * mark landed on the name and covered it. "It looks like it overlaps" is a
 * guess; comparing the badge's box against the face's box and the name's box is
 * the answer, and it is the only thing this scenario measures.
 */
import type { CSSProperties } from "react";
import BotLanePanel from "../../src/plugins/bot-lane/panel";
import { mount, readElement } from "../gui-probe-helpers";

const bots = [
	// The name is deliberately the long, realistic shape: a short name can hide
	// this defect behind its own leftover space.
	{ id: "chief", name: "Whale·主理人", main: true, activity: { text: "刚整理完", working: false, updatedAt: 9_000 } },
	{ id: "other", name: "阮青·画师", pinned: true, activity: { text: "", working: false, updatedAt: 8_000 } },
];

const pane = (width: number) => (
	<div
		className="gui-side-keeper"
		data-panel="bot"
		style={{ "--gui-side-w": `${width}px`, height: 420 } as CSSProperties}
	>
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

async function measureBadge(body: ParentNode) {
	const tile = body.querySelector<HTMLElement>('[data-bot-tile="main"]');
	const face = tile?.querySelector<HTMLElement>(".gui-bot-tile-face")?.getBoundingClientRect();
	const badge = tile?.querySelector<HTMLElement>(".gui-bot-tile-badge--main")?.getBoundingClientRect();
	const name = tile?.querySelector<HTMLElement>(".gui-bot-tile-name")?.getBoundingClientRect();
	const tileBox = tile?.getBoundingClientRect();
	if (!face || !badge || !name || !tileBox) return { present: false };

	const centre = (r: DOMRect) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
	const bc = centre(badge);
	const fc = centre(face);

	return {
		present: true,
		face: { w: Math.round(face.width), h: Math.round(face.height) },
		badge: { w: Math.round(badge.width), h: Math.round(badge.height) },
		// The badge's centre must be in the face's bottom-right quadrant. This is
		// the property that fails when the anchor is the tile instead of the face.
		badgeInFaceCorner: bc.x > fc.x && bc.y > fc.y,
		// …and it must not touch the name at all. Overlap is the reported defect,
		// so it is asserted directly rather than inferred from position.
		badgeOnName: badge.bottom > name.top && badge.top < name.bottom,
		// The mark belongs to the picture, so it has to stay inside the tile.
		badgeInsideTile:
			badge.left >= tileBox.left - 1 &&
			badge.right <= tileBox.right + 1 &&
			badge.top >= tileBox.top - 1 &&
			badge.bottom <= tileBox.bottom + 1,
		// Stated so a future regression that simply hides the badge is caught.
		badgeVisible: badge.width > 0 && badge.height > 0,
	};
}

export default {
	// Three columns at the normal pane width: the narrow case.
	"bot-tile-badge": {
		capture: ".gui-side-keeper",
		async render(root: HTMLElement) {
			localStorage.clear();
			await mount(pane(280), root);
			await new Promise(resolve => setTimeout(resolve, 150));
		},
		async measure(body: ParentNode) {
			return { elements: { main: readElement(body.querySelector('[data-bot-tile="main"]')) }, ...(await measureBadge(body)) };
		},
		expect: {
			present: true,
			badgeInFaceCorner: true,
			badgeOnName: false,
			badgeInsideTile: true,
			badgeVisible: true,
		},
	},
	// A wide pane keeps the tiles at their 95px cap; the badge must not drift
	// there either, which is what a size-relative offset would get wrong.
	"bot-tile-badge-wide": {
		capture: ".gui-side-keeper",
		async render(root: HTMLElement) {
			localStorage.clear();
			await mount(pane(420), root);
			await new Promise(resolve => setTimeout(resolve, 150));
		},
		async measure(body: ParentNode) {
			return await measureBadge(body);
		},
		expect: {
			present: true,
			badgeInFaceCorner: true,
			badgeOnName: false,
			badgeInsideTile: true,
			badgeVisible: true,
		},
	},
};
