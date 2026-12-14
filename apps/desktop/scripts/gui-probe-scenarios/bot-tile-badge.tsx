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
		name: "Whale·主理人全能管家·统筹部",
		title: "统筹",
		main: true,
		pinned: true,
		model: "deepseek/deepseek-chat",
		engine: "local:claude",
		activity: { text: "刚整理完", working: false, updatedAt: 9_000 },
	},
	{
		id: "fangxu",
		name: "方叙·编导",
		pinned: false,
		model: "acme/whatever-1",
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
		model: "openai/gpt-5",
		activity: { text: "刚整理完", working: false, updatedAt: 9_000 },
	},
	{
		id: "fangxu",
		name: "方叙·编导",
		pinned: false,
		model: "acme/whatever-1",
		activity: { text: "等你确认", working: false, updatedAt: 8_000 },
	},
];

type TileFixtureBot = Omit<(typeof bots)[number], "engine"> & { engine?: string };

const rpcFor = (fixture: readonly TileFixtureBot[]) =>
	({
		request: async (method: string) =>
			method === "bot.list" ? fixture : method === "group.list" ? [] : null,
	}) as never;

const pane = (width: number, collapsed = false, fixture: readonly TileFixtureBot[] = bots) => (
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
	const badge = face?.querySelector<HTMLElement>(".gui-agent-avatar-badge:not(.gui-agent-avatar-model-badge)");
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

/** Provider model disc (bottom-left): diameter follows the face formula
 *  max(14, size×0.4); 5px overhang past the bottom/left edges; 2px ring. */
function modelBadgeGeometry(scope: ParentNode | null | undefined) {
	const face = scope?.querySelector<HTMLElement>(".gui-agent-avatar");
	const disc = face?.querySelector<HTMLElement>(".gui-agent-avatar-model-badge");
	const f = face?.getBoundingClientRect();
	const d = disc?.getBoundingClientRect();
	if (!face || !disc || !f || !d) return { present: false };
	const fc = centre(f);
	const dc = centre(d);
	return {
		present: true,
		discW: Math.round(d.width),
		overhangLeft: Math.round(f.left - d.left),
		overhangBottom: Math.round(d.bottom - f.bottom),
		inBottomLeftQuadrant: dc.x < fc.x && dc.y > fc.y,
		ringIs2px: /0px 0px 0px 2px/.test(getComputedStyle(disc).boxShadow),
		provider: disc.dataset.modelBadge ?? "",
	};
}

function engineBadgeGeometry(scope: ParentNode | null | undefined) {
	const badge = scope?.querySelector<HTMLElement>("[data-bot-engine-badge]");
	const name = scope?.querySelector<HTMLElement>(".gui-bot-tile-name, .gui-bot-row-name")?.getBoundingClientRect();
	const b = badge?.getBoundingClientRect();
	if (!badge || !b) return { present: false };
	return {
		present: true,
		engine: badge.dataset.botEngineBadge ?? "",
		discW: Math.round(b.width),
		discH: Math.round(b.height),
		// Inline companion of the name: same line, small gap after the text.
		gapAfterName: name ? Math.round(b.left - name.right) : -1,
		sameLine: name ? Math.abs(b.top + b.height / 2 - (name.top + name.height / 2)) < 12 : false,
	};
}

function measureTile(body: ParentNode) {
	const tile = body.querySelector<HTMLElement>('[data-bot-tile="main"]');
	const engine = engineBadgeGeometry(tile);
	// The other tile face (no engine binding) must carry no engine badge.
	const plainTile = body.querySelector<HTMLElement>('[data-bot-id="fangxu"] .gui-bot-tile-name, [data-bot-id="fangxu"]');
	const plainEngineCount = body.querySelectorAll("[data-bot-id='fangxu'] [data-bot-engine-badge]").length;
	const face = tile?.querySelector<HTMLElement>(".gui-agent-avatar");
	const badgeEl = face?.querySelector<HTMLElement>(".gui-agent-avatar-badge:not(.gui-agent-avatar-model-badge)");
	const badgeBox = badgeEl?.getBoundingClientRect();
	const name = tile?.querySelector<HTMLElement>(".gui-bot-tile-name")?.getBoundingClientRect();
	const unread = tile?.querySelector<HTMLElement>(".gui-bot-tile-unread");
	const f = face?.getBoundingClientRect();
	const u = unread?.getBoundingClientRect();
	const badge = badgeGeometry(tile);
	const model = modelBadgeGeometry(tile);
	const bc = badgeBox ? centre(badgeBox) : null;
	const fc = f ? centre(f) : null;
	const uc = u ? centre(u) : null;
	const modelDisc = face?.querySelector<HTMLElement>(".gui-agent-avatar-model-badge");
	const mc = modelDisc ? centre(modelDisc.getBoundingClientRect()) : null;
	// Three-corner system: crown TL, model BL, unread BR — no shared corner.
	const shareCorner = (a: { x: number; y: number } | null, b: { x: number; y: number } | null) =>
		Boolean(a && b && fc && (a.x < fc.x) === (b.x < fc.x) && (a.y < fc.y) === (b.y < fc.y));
	return {
		...badge,
		modelPresent: model.present,
		modelDiscW: model.present ? model.discW : -1,
		modelOverhangLeft: model.present ? model.overhangLeft : -1,
		modelOverhangBottom: model.present ? model.overhangBottom : -1,
		modelInBottomLeftQuadrant: model.present ? model.inBottomLeftQuadrant : false,
		modelRingIs2px: model.present ? model.ringIs2px : false,
		modelProvider: model.present ? model.provider : "",
		badgeOnName: Boolean(badgeBox && name && badgeBox.bottom > name.top && badgeBox.top < name.bottom),
		unreadPresent: Boolean(unread),
		unreadW: u ? Math.round(u.width) : -1,
		unreadInBottomRightQuadrant: Boolean(u && fc && uc && uc.x > fc.x && uc.y > fc.y),
		unreadOverhangBottom: u && f ? Math.round(u.bottom - f.bottom) : -1,
		unreadOverhangRight: u && f ? Math.round(u.right - f.right) : -1,
		marksShareCorner: Boolean(shareCorner(bc, uc) || shareCorner(bc, mc) || shareCorner(mc, uc)),
		enginePresent: engine.present,
		engineId: engine.present ? engine.engine : "",
		// The tile button fills its grid column; the cap binds the column
		// track (grid width / cols), not the button box.
		tileW: tile ? Math.round(tile.getBoundingClientRect().width) : -1,
		tileCols: tile?.closest<HTMLElement>(".gui-bot-tiles")?.style.getPropertyValue("--tile-cols") ?? "none",
		gridW: tile?.closest<HTMLElement>(".gui-bot-tiles")
			? Math.round(tile.closest<HTMLElement>(".gui-bot-tiles")!.getBoundingClientRect().width)
			: -1,
		tokenW: getComputedStyle(document.documentElement).getPropertyValue("--gui-bot-tile-w").trim(),
		engineDiscW: engine.present ? engine.discW : -1,
		engineDiscH: engine.present ? engine.discH : -1,
		engineGapAfterName: engine.present ? engine.gapAfterName : -1,
		engineSameLine: engine.present ? engine.sameLine : false,
		plainEngineCount,
		plainTilePresent: plainTile !== null,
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
	cardRowModelPresent: true,
	cardRowModelDiscW: { min: 13, max: 15 },
	cardRowModelInBottomLeftQuadrant: true,
	cardRowModelRingIs2px: true,
};

const tileExpect = {
	// Narrow rail (280px): three columns share the pane (~88px each) —
	// the cap binds only when the pane has room (wide scenario).
	tileW: { min: 80, max: 96 },
	tokenW: "107px",
	present: true,
	badgeW: { min: 16, max: 18 },
	badgeH: { min: 16, max: 18 },
	overhangLeft: { min: 3, max: 7 },
	overhangTop: { min: 3, max: 7 },
	badgeInTopLeftQuadrant: true,
	ringIs2px: true,
	// Provider disc on the 64px tile face: max(14, 64×0.4) = 26px.
	modelPresent: true,
	modelDiscW: { min: 24, max: 28 },
	modelOverhangLeft: { min: 3, max: 7 },
	modelOverhangBottom: { min: 3, max: 7 },
	modelInBottomLeftQuadrant: true,
	modelRingIs2px: true,
	modelProvider: "deepseek",
	enginePresent: true,
	engineId: "claude",
	engineDiscW: { min: 18, max: 20 },
	engineDiscH: { min: 18, max: 20 },
	engineSameLine: true,
	plainEngineCount: 0,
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
			// 360px pane: three 107px tiles (token cap) + gaps need ~330px;
			// the 280px narrow rail keeps its 88px columns (see wide case).
			await mount(pane(360), root);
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
			// Wide pane: the single main tile takes the token cap (107px)
			// instead of stretching — the add-width proof.
			await mount(pane(420), root);
			await sleep(200);
		},
		async measure(body: ParentNode) {
			return measureTile(body);
		},
		// Wide pane, one tile: the grid column track takes the token cap
		// (107px + 1px slack in the container formula → 108px grid).
		expect: { ...tileExpect, gridW: { min: 104, max: 112 } },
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
			const model = modelBadgeGeometry(row?.querySelector(".gui-bot-row-face"));
			return {
				...flattenBadge("row", row?.querySelector(".gui-bot-row-face")),
				rowModelPresent: model.present,
				// 32px row face: max(14, 32×0.4) = 14px (floor).
				rowModelDiscW: model.present ? model.discW : -1,
				rowModelInBottomLeftQuadrant: model.present ? model.inBottomLeftQuadrant : false,
				rowModelRingIs2px: model.present ? model.ringIs2px : false,
				rowModelProvider: model.present ? model.provider : "",
			};
		},
		expect: {
			rowPresent: true,
			rowBadgeW: { min: 16, max: 18 },
			rowOverhangLeft: { min: 3, max: 7 },
			rowOverhangTop: { min: 3, max: 7 },
			rowInTopLeftQuadrant: true,
			rowRingIs2px: true,
			rowModelPresent: true,
			rowModelDiscW: { min: 13, max: 15 },
			rowModelInBottomLeftQuadrant: true,
			rowModelRingIs2px: true,
			rowModelProvider: "openai",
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
			const model = modelBadgeGeometry(cardRow?.querySelector(".gui-bot-capsule-row-face"));
			return {
				...flattenBadge("pill", pill),
				...flattenBadge("cardRow", cardRow),
				cardRowModelPresent: model.present,
				cardRowModelDiscW: model.present ? model.discW : -1,
				cardRowModelInBottomLeftQuadrant: model.present ? model.inBottomLeftQuadrant : false,
				cardRowModelRingIs2px: model.present ? model.ringIs2px : false,
			};
		},
		expect: capsuleBadgeExpect,
	},
} satisfies Record<string, GuiScenario>;
