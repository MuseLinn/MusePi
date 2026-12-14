/**
 * Corner marks on bot faces, measured against the pictures they mark.
 *
 * The crown disc (AgentAvatar badge="crown") is a FIXED 17px disc
 * straddling the face's top-left corner — 5px overhang past the top and
 * left edges, 2px surface ring — at every face size. The tile's unread
 * dot is the same system at the opposite corner: a fixed 7px accent disc
 * straddling the face's bottom-right, ringed identically. Neither mark
 * may be sliced by the tile face's rounded-square art clip (the clip
 * lives on the art children, not the wrapper), and the two marks must
 * never share a corner.
 */
import type { CSSProperties } from "react";
import BotLanePanel from "../../src/plugins/bot-lane/panel";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

const bots = [
	{
		id: "chief",
		name: "Whale·主理人",
		main: true,
		pinned: true,
		activity: { text: "刚整理完", working: false, updatedAt: 9_000 },
	},
	{
		id: "fangxu",
		name: "方叙·编导",
		pinned: false,
		activity: { text: "等你确认", working: false, updatedAt: 8_000 },
	},
];

/** An unpinned main bot sits in the list like any other row — badged there. */
const rowBots = [
	{
		id: "chief",
		name: "Whale·主理人",
		main: true,
		pinned: false,
		activity: { text: "刚整理完", working: false, updatedAt: 9_000 },
	},
	{
		id: "fangxu",
		name: "方叙·编导",
		pinned: false,
		activity: { text: "等你确认", working: false, updatedAt: 8_000 },
	},
];

const rpcFor = (fixture: typeof bots) =>
	({
		request: async (method: string) =>
			method === "bot.list" ? fixture : method === "group.list" ? [] : null,
	}) as never;

const pane = (width: number, collapsed = false, fixture: typeof bots = bots) => (
	<div
		className="gui-side-keeper"
		data-panel="bot"
		style={{ "--gui-side-w": `${width}px`, height: 520 } as CSSProperties}
	>
		<BotLanePanel rpc={rpcFor(fixture)} collapsed={collapsed} onExpandPanel={() => {}} />
	</div>
);

const centre = (r: DOMRect) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });

function badgeGeometry(scope: ParentNode | null | undefined) {
	const face = scope?.querySelector<HTMLElement>(".gui-agent-avatar");
	const badge = face?.querySelector<HTMLElement>(".gui-agent-avatar-badge");
	const f = face?.getBoundingClientRect();
	const b = badge?.getBoundingClientRect();
	if (!face || !badge || !f || !b) return { present: false };
	const fc = centre(f);
	const bc = centre(b);
	const shadow = getComputedStyle(badge).boxShadow;
	return {
		present: true,
		badgeW: Math.round(b.width),
		badgeH: Math.round(b.height),
		// Straddle: the disc crosses the face's top and left edges by the
		// overhang amount (5px nominal) — inside the picture by design it
		// would sit at top/left 1px and cover the art corner.
		overhangLeft: Math.round(f.left - b.left),
		overhangTop: Math.round(f.top - b.top),
		badgeInTopLeftQuadrant: bc.x < fc.x && bc.y < fc.y,
		ringIs2px: /0px 0px 0px 2px/.test(shadow),
	};
}

function measureTile(body: ParentNode) {
	const tile = body.querySelector<HTMLElement>('[data-bot-tile="main"]');
	const face = tile?.querySelector<HTMLElement>(".gui-agent-avatar");
	const badgeEl = face?.querySelector<HTMLElement>(".gui-agent-avatar-badge");
	const badgeBox = badgeEl?.getBoundingClientRect();
	const name = tile?.querySelector<HTMLElement>(".gui-bot-tile-name")?.getBoundingClientRect();
	const unread = tile?.querySelector<HTMLElement>(".gui-bot-tile-unread");
	const f = face?.getBoundingClientRect();
	const u = unread?.getBoundingClientRect();
	const badge = badgeGeometry(tile);
	const bc = badgeBox ? centre(badgeBox) : null;
	const fc = f ? centre(f) : null;
	const uc = u ? centre(u) : null;
	return {
		...badge,
		badgeOnName: Boolean(badgeBox && name && badgeBox.bottom > name.top && badgeBox.top < name.bottom),
		unreadPresent: Boolean(unread),
		unreadW: u ? Math.round(u.width) : -1,
		unreadInBottomRightQuadrant: Boolean(u && fc && uc && uc.x > fc.x && uc.y > fc.y),
		unreadOverhangBottom: u && f ? Math.round(u.bottom - f.bottom) : -1,
		unreadOverhangRight: u && f ? Math.round(u.right - f.right) : -1,
		// Opposite corners: crown center TL, unread center BR.
		marksShareCorner: Boolean(bc && uc && fc && bc.x < fc.x === uc.x < fc.x && bc.y < fc.y === uc.y < fc.y),
	};
}

function flattenBadge(prefix: string, scope: ParentNode | null | undefined) {
	const g = badgeGeometry(scope);
	return {
		[`${prefix}Present`]: g.present,
		[`${prefix}BadgeW`]: g.present ? g.badgeW : -1,
		[`${prefix}OverhangLeft`]: g.present ? g.overhangLeft : -1,
		[`${prefix}OverhangTop`]: g.present ? g.overhangTop : -1,
		[`${prefix}InTopLeftQuadrant`]: g.present ? g.badgeInTopLeftQuadrant : false,
		[`${prefix}RingIs2px`]: g.present ? g.ringIs2px : false,
	};
}

const capsuleBadgeExpect = {
	pillPresent: true,
	pillBadgeW: { min: 16, max: 18 },
	pillOverhangLeft: { min: 3, max: 7 },
	pillOverhangTop: { min: 3, max: 7 },
	pillInTopLeftQuadrant: true,
	pillRingIs2px: true,
	cardRowPresent: true,
	cardRowBadgeW: { min: 16, max: 18 },
	cardRowOverhangLeft: { min: 3, max: 7 },
	cardRowOverhangTop: { min: 3, max: 7 },
	cardRowInTopLeftQuadrant: true,
	cardRowRingIs2px: true,
};

const tileExpect = {
	present: true,
	badgeW: { min: 16, max: 18 },
	badgeH: { min: 16, max: 18 },
	overhangLeft: { min: 3, max: 7 },
	overhangTop: { min: 3, max: 7 },
	badgeInTopLeftQuadrant: true,
	ringIs2px: true,
	badgeOnName: false,
	unreadPresent: true,
	unreadW: { min: 6, max: 8 },
	unreadInBottomRightQuadrant: true,
	unreadOverhangBottom: { min: 0, max: 7 },
	unreadOverhangRight: { min: 0, max: 7 },
	marksShareCorner: false,
};

export default {
	"bot-tile-badge": {
		capture: ".gui-side-keeper",
		async render(root: HTMLElement) {
			localStorage.clear();
			await mount(pane(280), root);
			await sleep(200);
		},
		async measure(body: ParentNode) {
			return {
				elements: { main: readElement(body.querySelector('[data-bot-tile="main"]')) },
				...measureTile(body),
			};
		},
		expect: tileExpect,
	},
	"bot-tile-badge-wide": {
		capture: ".gui-side-keeper",
		async render(root: HTMLElement) {
			localStorage.clear();
			await mount(pane(420), root);
			await sleep(200);
		},
		async measure(body: ParentNode) {
			return measureTile(body);
		},
		expect: tileExpect,
	},
	// The unpinned main bot as a list row: same fixed disc on the 32px row
	// face, whose box used to clip it via overflow hidden.
	"bot-row-badge": {
		capture: ".gui-side-keeper",
		async render(root: HTMLElement) {
			localStorage.clear();
			await mount(pane(280, false, rowBots), root);
			await sleep(200);
		},
		async measure(body: ParentNode) {
			const row = body.querySelector<HTMLElement>("[data-bot-id='chief']");
			return flattenBadge("row", row?.querySelector(".gui-bot-row-face"));
		},
		expect: {
			rowPresent: true,
			rowBadgeW: { min: 16, max: 18 },
			rowOverhangLeft: { min: 3, max: 7 },
			rowOverhangTop: { min: 3, max: 7 },
			rowInTopLeftQuadrant: true,
			rowRingIs2px: true,
		},
	},
	// The collapsed rail capsule: the main bot's face in the pill (28px)
	// and in the hover card's rows (32px, circle-clipped face wrapper) —
	// the disc must straddle whole in both, ring and all.
	"bot-capsule-badge": {
		capture: "viewport",
		async render(root: HTMLElement) {
			localStorage.clear();
			await mount(pane(280, true), root);
			await sleep(200);
			root.querySelector<HTMLElement>(".gui-bot-capsule-pill")?.click();
			await sleep(400);
		},
		async measure(body: ParentNode) {
			const pill = body.querySelector<HTMLElement>(".gui-bot-capsule-pill");
			const cardRow = body.querySelector<HTMLElement>("[data-bot-capsule-row='chief']");
			return {
				...flattenBadge("pill", pill),
				...flattenBadge("cardRow", cardRow),
			};
		},
		expect: capsuleBadgeExpect,
	},
} satisfies Record<string, GuiScenario>;
