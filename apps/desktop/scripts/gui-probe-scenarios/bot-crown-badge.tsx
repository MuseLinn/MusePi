/**
 * The main bot's crown disc on the two lane identity surfaces (W464): the
 * pinned tile and the unpinned list row. Same fixed 17px straddling disc,
 * same panel-surface ring (cuts it out of the art), same raised material
 * (highlight + shade + drop shadow). The wrapper must not clip the badge or
 * its ring, and the badge must stay clear of the name.
 */
import type { CSSProperties } from "react";
import BotLanePanel from "../../src/plugins/bot-lane/panel";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

interface FixtureBot {
	id: string;
	name: string;
	title?: string;
	main?: boolean;
	pinned?: boolean;
	model: string;
	activity: { text: string; working: boolean; updatedAt: number };
}

const tileBots: FixtureBot[] = [
	{
		id: "chief",
		name: "Whale·主理人",
		title: "统筹",
		main: true,
		pinned: true,
		model: "deepseek/deepseek-chat",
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

const rowBots: FixtureBot[] = [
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

const rpcFor = (fixture: FixtureBot[]) =>
	({
		request: async (method: string) =>
			method === "bot.list" ? fixture : method === "group.list" ? [] : null,
		addEventListener: () => () => {},
	}) as never;

const pane = (fixture: FixtureBot[]) => (
	<div
		className="gui-shell"
		style={{ display: "flex", width: 380, height: 620, background: "var(--color-background)" }}
	>
		<div
			className="gui-side-keeper"
			data-panel="bot"
			style={{ "--gui-side-w": "360px", height: 620 } as CSSProperties}
		>
			<div data-contributed-panel="" data-promoted="true" style={{ height: 620 }}>
				<BotLanePanel rpc={rpcFor(fixture)} collapsed={false} onExpandPanel={() => {}} />
			</div>
		</div>
	</div>
);

function rectOf(selector: string, scope: ParentNode): DOMRect | null {
	const el = scope.querySelector<HTMLElement>(selector);
	return el ? el.getBoundingClientRect() : null;
}

function badgeFacts(scope: ParentNode, faceSelector: string, nameSelector: string) {
	const face = scope.querySelector<HTMLElement>(faceSelector);
	const avatar = face?.querySelector<HTMLElement>(".gui-agent-avatar");
	const badge = avatar?.querySelector<HTMLElement>(".gui-agent-avatar-badge:not(.gui-agent-avatar-model-badge)");
	const name = scope.querySelector<HTMLElement>(nameSelector);
	const b = badge?.getBoundingClientRect();
	const f = avatar?.getBoundingClientRect();
	const n = name?.getBoundingClientRect();
	if (!badge || !b || !f) return { present: false };
	const shadow = getComputedStyle(badge).boxShadow;
	const bg = getComputedStyle(badge).backgroundImage;
	const fc = { x: f.left + f.width / 2, y: f.top + f.height / 2 };
	const bc = { x: b.left + b.width / 2, y: b.top + b.height / 2 };
	return {
		present: true,
		badgeW: Math.round(b.width),
		badgeH: Math.round(b.height),
		overhangLeft: Math.round(f.left - b.left),
		overhangTop: Math.round(f.top - b.top),
		inTopLeftQuadrant: bc.x < fc.x && bc.y < fc.y,
		// 2px spread ring in the panel surface colour.
		ring2px: /0px 0px 0px 2px/.test(shadow),
		// Raised material: radial face, inset highlight/shade, drop shadow.
		radialFace: bg.includes("radial-gradient"),
		insetEdges: shadow.includes("inset"),
		dropShadow: /0px 1px 2px/.test(shadow),
		// The face wrapper clips only the art children, never the badge.
		faceOverflow: face ? getComputedStyle(face).overflow : "",
		// The disc must not cover the name line.
		badgeOnName: Boolean(b && n && b.bottom > n.top && b.top < n.bottom && b.right > n.left && b.left < n.right),
		nameVisible: Boolean(n && n.width > 0 && n.height > 0),
		badgeText: badge.textContent?.trim() ?? "",
	};
}

const badgeExpect = {
	present: true,
	badgeW: { min: 16, max: 18 },
	badgeH: { min: 16, max: 18 },
	overhangLeft: { min: 3, max: 7 },
	overhangTop: { min: 3, max: 7 },
	inTopLeftQuadrant: true,
	ring2px: true,
	radialFace: true,
	insetEdges: true,
	dropShadow: true,
	faceOverflow: "visible",
	badgeOnName: false,
	nameVisible: true,
};

export default {
	"bot-crown-tile": {
		capture: "viewport",
		async render(root: HTMLElement) {
			localStorage.clear();
			await mount(pane(tileBots), root);
			await sleep(250);
		},
		async measure(body: ParentNode) {
			const tile = body.querySelector<HTMLElement>('[data-bot-tile="main"]');
			return {
				...badgeFacts(tile ?? body, ".gui-bot-tile-face", ".gui-bot-tile-name"),
				tilePresent: tile !== null,
				tileBoxW: tile ? Math.round(tile.getBoundingClientRect().width) : -1,
				// Crown only (the separate provider model disc is not a crown);
				// other (non-main) pinned/plain faces carry no crown.
				tileBadgeCount: body.querySelectorAll(
					".gui-bot-tiles .gui-agent-avatar-badge:not(.gui-agent-avatar-model-badge)",
				).length,
				plainTileBadgeCount: body.querySelectorAll(
					'[data-bot-id="fangxu"] .gui-agent-avatar-badge:not(.gui-agent-avatar-model-badge)',
				).length,
			};
		},
		expect: {
			...badgeExpect,
			tilePresent: true,
			tileBoxW: { min: 80, max: 112 },
			tileBadgeCount: 1,
			plainTileBadgeCount: 0,
		},
	},
	"bot-crown-row": {
		capture: "viewport",
		async render(root: HTMLElement) {
			localStorage.clear();
			await mount(pane(rowBots), root);
			await sleep(250);
		},
		async measure(body: ParentNode) {
			const row = body.querySelector<HTMLElement>("[data-bot-id='chief']");
			const tileCount = body.querySelectorAll(".gui-bot-tiles .gui-agent-avatar-badge").length;
			return {
				...badgeFacts(row ?? body, ".gui-bot-row-face", ".gui-bot-row-name"),
				rowPresent: row !== null,
				tileCount,
				rowBadgeCount: body.querySelectorAll(
					".gui-bot-list .gui-agent-avatar-badge:not(.gui-agent-avatar-model-badge)",
				).length,
				otherRowBadgeCount: body.querySelectorAll(
					"[data-bot-id='fangxu'] .gui-agent-avatar-badge:not(.gui-agent-avatar-model-badge)",
				).length,
			};
		},
		expect: {
			...badgeExpect,
			rowPresent: true,
			tileCount: 0,
			rowBadgeCount: 1,
			otherRowBadgeCount: 0,
		},
	},
} satisfies Record<string, GuiScenario>;
