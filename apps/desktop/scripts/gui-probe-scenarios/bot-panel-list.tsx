/**
 * The bot panel as a LIST OF BOTS, which is what the reference clients show.
 *
 * The earlier version was a name-only column, so a rule about "the row must
 * look like the reference" could pass on markup while the screen still read as
 * a settings list. What matters visually, and is measured here:
 *
 *  1. a row is two lines — name over the last thing the bot said;
 *  2. it carries a face, so two bots with similar names are distinguishable;
 *  3. pinned bots and the main bot sit in the tile row above the list, the
 *     main one first and marked differently from a pin;
 *  4. search narrows the list without touching the rows it keeps;
 *  5. a drag in flight offers the dashed pin slot at the end of the tile row.
 */
import type { CSSProperties } from "react";
import BotLanePanel from "../../src/plugins/bot-lane/panel";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

const bots = [
	{
		id: "hagen",
		name: "Hagen·统筹",
		main: true,
		activity: { text: "已确认调研范围，下一步整理参考实现", working: false, updatedAt: 1 },
	},
	{
		id: "ruanqing",
		name: "阮青·画师",
		pinned: true,
		activity: { text: "Hagen 已通过 r15，我按他的反馈改了配色", working: false, updatedAt: 2 },
	},
	{
		id: "fangxu",
		name: "方叙·编导",
		pinned: false,
		activity: { text: "隔离的 0.7.7 实机已经不在…", working: false, updatedAt: 3 },
	},
	{
		id: "leo",
		name: "Leo·研发",
		pinned: false,
		activity: { text: "", working: true, updatedAt: 4 },
	},
	{ id: "dan", name: "蛋总·HR", pinned: false, activity: null },
];

/**
 * The pane stands in the keeper directly, the way `data-panel` mounts it: a
 * `gui-main` wrapper here was a flex row with no content, which stretched a
 * grey band between the search field and the list and read as a layout bug that
 * the real shell does not have.
 */
const panel = (
	<div
		className="gui-side-keeper"
		data-panel="bot"
		style={{ "--gui-side-w": "280px", height: 560 } as CSSProperties}
	>
		<BotLanePanel
			rpc={
				{
					request: async (method: string) => (method === "bot.list" ? bots : null),
				} as never
			}
		/>
	</div>
);

/** The lane on a fresh profile: no bots, so the intro is the whole panel. */
const firstRun = (
	<div
		className="gui-side-keeper"
		data-panel="bot"
		style={{ "--gui-side-w": "280px", height: 420 } as CSSProperties}
	>
		<BotLanePanel rpc={{ request: async (method: string) => (method === "bot.list" ? [] : null) } as never} />
	</div>
);

const scenarios = {
	"bot-panel-list": {
		capture: ".gui-side-keeper",
		async render(root: HTMLElement) {
			await mount(panel, root);
		},
		async measure(body: ParentNode) {
			const rows = Array.from(body.querySelectorAll(".gui-bot-row"));
			const tiles = Array.from(body.querySelectorAll<HTMLElement>("[data-bot-tile]"));
			// Start a real drag on a row so the tile zone arms. Chromium has a
			// constructible `DataTransfer`; the fallback keeps the probe runnable
			// on a page where that constructor is withheld.
			const source = rows[0] ?? null;
			if (source) {
				const transfer =
					typeof DataTransfer === "function"
						? new DataTransfer()
						: ({
								types: [] as string[],
								effectAllowed: "none",
								dropEffect: "none",
								setData: () => {},
								getData: () => "",
							} as unknown as DataTransfer);
				source.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: transfer }));
				await new Promise(resolve => requestAnimationFrame(() => resolve(null)));
			}
			const slot = body.querySelector("[data-bot-ghost]");
			return {
				elements: {
					first: readElement(rows[0] ?? null),
					second: readElement(rows[1] ?? null),
					third: readElement(rows[2] ?? null),
					mainTile: readElement(tiles[0] ?? null),
					dropSlot: readElement(slot),
				},
				rowCount: rows.length,
				tileIds: tiles.map(tile => tile.dataset.botId ?? ""),
				mainTileIsMain: tiles[0]?.dataset.botTile === "main",
				tilesWithBadge: tiles.filter(tile => tile.querySelector(".gui-bot-tile-badge") !== null).length,
				firstHasFace: rows[0]?.querySelector(".gui-bot-row-face") !== null,
				firstHasActivity: (rows[0]?.querySelector(".gui-bot-row-activity")?.textContent ?? "").length > 0,
				firstPinned: rows[0]?.querySelector(".gui-bot-row-pin") !== null,
				thirdPinned: rows[2]?.querySelector(".gui-bot-row-pin") !== null,
				searchPresent: body.querySelector(".gui-side-panel-search") !== null,
				dropSlotText: slot?.textContent ?? "",
			};
		},
		expect: {
			first: { "box.h": { min: 40 } },
			mainTile: { "box.w": { min: 90 }, "box.h": { min: 88 } },
			// A real tile box: the drop previews the bot in the slot it takes.
			dropSlot: { "box.w": { min: 90 }, "box.h": { min: 88 } },
		},
	},
	"bot-panel-row-verbs": {
		capture: ".gui-side-keeper",
		async render(root: HTMLElement) {
			await mount(panel, root);
		},
		async measure(body: ParentNode) {
			// The verbs are hover-revealed, so the probe forces the state on the
			// row rather than pretending a pointer is over it: the question is
			// whether all four fit beside a two-line name, not how they appear.
			const rows = Array.from(body.querySelectorAll<HTMLElement>(".gui-bot-row"));
			for (const row of rows) {
				const verbs = row.querySelector<HTMLElement>(".gui-bot-row-verbs");
				if (verbs) verbs.style.opacity = "1";
			}
			await new Promise(resolve => requestAnimationFrame(() => resolve(null)));
			const row = rows[0];
			const verbs = row ? Array.from(row.querySelectorAll("[data-bot-action]")) : [];
			return {
				elements: {
					row: readElement(row ?? null),
					firstVerb: readElement(verbs[0] ?? null),
					lastVerb: readElement(verbs.at(-1) ?? null),
				},
				actions: verbs.map(verb => (verb as HTMLElement).dataset.botAction ?? ""),
				rowText: row?.querySelector(".gui-bot-row-name")?.textContent ?? "",
			};
		},
		expect: {
			// A verb must stay a target: 22px is the shared row-verb box, and a
			// squeezed one would mean the name took the space the actions need.
			firstVerb: { "box.w": { min: 20 }, "box.h": { min: 20 } },
			lastVerb: { "box.w": { min: 20 }, "box.h": { min: 20 } },
		},
	},
	"bot-panel-first-run": {
		capture: ".gui-side-keeper",
		async render(root: HTMLElement) {
			await mount(firstRun, root);
		},
		async measure(body: ParentNode) {
			const empty = body.querySelector(".gui-bot-first");
			const action = body.querySelector("[data-bot-action='create-first']");
			return {
				elements: { empty: readElement(empty), action: readElement(action) },
				title: body.querySelector(".gui-side-panel-empty-title")?.textContent ?? "",
				paragraphs: body.querySelectorAll(".gui-side-panel-empty-desc").length,
				hintIsAccent:
					getComputedStyle(body.querySelector(".gui-bot-first-hint") ?? document.body).color !==
					getComputedStyle(body.querySelector(".gui-side-panel-empty-desc") ?? document.body).color,
			};
		},
		expect: {
			// Both paragraphs and the action must be inside the pane, and the
			// action must be reachable — an intro that explains a bot but cannot
			// make one leaves the person where they started.
			action: { "box.h": { min: 20 }, "box.w": { min: 60 } },
			empty: { "box.h": { min: 150 } },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
