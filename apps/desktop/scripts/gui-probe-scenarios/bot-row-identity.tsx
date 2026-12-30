/**
 * The row's identity line: name, role label, and the archived state.
 *
 * `title` became real data (bot.title) instead of the first line of IDENTITY.md,
 * and archiving became a third absence state beside hidden and delete. Both show
 * up in the row, and both are the kind of change that a passing test proves
 * nothing about: the row can carry all the right attributes and still read as a
 * wall of badges or a clipped label.
 *
 * So this measures the line's GEOMETRY, not its text: does the name stay the
 * dominant element, does a long title truncate instead of pushing the row wider,
 * does the archived chip keep its whole label, and is the row still one row.
 */
import type { CSSProperties } from "react";
import BotLanePanel from "../../src/plugins/bot-lane/panel";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

/* None of these is pinned and none is main: a pinned or main bot renders as a
 * TILE at the top of the lane, not as a list row, so a fixture with pinned bots
 * measures tiles and reports every row field as "not measured". */
const bots = [
	// A role label present, short: the ordinary case.
	{ id: "lead", name: "鲸娘", title: "主理人", activity: { text: "刚整理完", working: false, updatedAt: 9_000 } },
	// A long label: it must truncate, not widen the row or shove the name out.
	{
		id: "long",
		name: "阮青",
		title: "负责全部前端视觉与交互规范的评审与落地",
		activity: null,
	},
	// Archived: out of the plain list, still reachable by search.
	{
		id: "old",
		name: "旧助手",
		title: "已退场",
		archivedAt: 1_700_000_000_000,
		activity: { text: "上次说了再见", working: false, updatedAt: 8_000 },
	},
	// No title at all: the row must still look complete.
	{ id: "plain", name: "无名", activity: null },
];

function pane(width: number) {
	return (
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
}

/** The width a label needs at its own computed font, measured off-layout.
 *  `scrollWidth <= clientWidth` is NOT a truncation test for a flex item:
 *  Chromium returns the clipped box for both, so a label ellipsized by one
 *  pixel reads as fitting. */
function neededWidth(el: HTMLElement): number {
	const cs = getComputedStyle(el);
	const sample = document.createElement("span");
	const label = el.textContent ?? "";
	sample.textContent = label ? `· ${label}` : "·";
	sample.style.position = "absolute";
	sample.style.visibility = "hidden";
	sample.style.whiteSpace = "nowrap";
	sample.style.font = cs.font;
	sample.style.letterSpacing = cs.letterSpacing;
	document.body.appendChild(sample);
	const width = sample.getBoundingClientRect().width;
	sample.remove();
	return width;
}

function measureRow(body: ParentNode, botId: string) {
	// Tiles and list rows BOTH carry data-bot-id; the list row is the one that
	// has the row classes. Without this the probe measured a 64px tile and
	// reported "not measured" for every field it wanted.
	const row = body.querySelector<HTMLElement>(`.gui-bot-row[data-bot-id="${botId}"]`);
	if (!row) return { present: false as const };
	const name = row.querySelector<HTMLElement>(".gui-bot-row-name");
	const nameText = row.querySelector<HTMLElement>(".gui-bot-row-name-text");
	const title = row.querySelector<HTMLElement>(".gui-bot-row-title");
	const archived = row.querySelector<HTMLElement>(".gui-bot-row-archived");
	const activity = row.querySelector<HTMLElement>(".gui-bot-row-activity");
	const rect = (el: Element | null) => (el ? Math.round(el.getBoundingClientRect().width) : 0);
	const rowBox = row.getBoundingClientRect();
	const nameBox = name?.getBoundingClientRect();
	const activityBox = activity?.getBoundingClientRect();
	return {
		present: true as const,
		rowWidth: Math.round(rowBox.width),
		rowHeight: Math.round(rowBox.height),
		nameWidth: rect(name),
		nameTextWidth: rect(nameText),
		titleWidth: rect(title),
		archivedWidth: rect(archived),
		// The label line must sit on ONE line: a wrapped identity line would push
		// the activity line down and change the row's rhythm.
		nameHeight: nameBox ? Math.round(nameBox.height) : 0,
		// The row is still two lines (identity + activity), not three.
		activityBelowName: nameBox && activityBox ? activityBox.top >= nameBox.bottom - 1 : null,
		hasTitle: title !== null,
		// The honest test: does the label box hold the text it must show?
		titleClipped: title ? title.getBoundingClientRect().width < neededWidth(title) - 1 : false,
		// True when the name text itself overflows its box: a role label that
		// squeezed the name would make this true.
		nameTextClipped: nameText ? nameText.scrollWidth > nameText.clientWidth + 1 : false,
		hasArchivedChip: archived !== null,
		archivedIsFullLabel: archived ? archived.scrollWidth <= archived.clientWidth + 1 : null,
		// Archived rows keep the whole row at full height; only the activity recedes.
		dataArchived: row.dataset.archived === "true",
	};
}

export default {
	"bot-row-identity": {
		capture: ".gui-side-keeper",
		async render(root: HTMLElement) {
			localStorage.clear();
			await mount(pane(320), root);
			await new Promise(resolve => setTimeout(resolve, 200));
		},
		async measure(body: ParentNode) {
			// `expect` keys are flat measurement names, so the per-bot fields are
			// flattened here rather than nested — a dotted path would be read as a
			// literal key that nothing produces, and every expectation would report
			// "not measured".
			const lead = measureRow(body, "lead");
			const long = measureRow(body, "long");
			const plain = measureRow(body, "plain");
			return {
				leadNameHeight: lead.present ? lead.nameHeight : -1,
				leadNameTextFull: lead.present ? !lead.nameTextClipped : false,
				longNameHeight: long.present ? long.nameHeight : -1,
				longNameTextWidth: long.present ? long.nameTextWidth : -1,
				longRowWidth: long.present ? long.rowWidth : -1,
				longTitleWidth: long.present ? long.titleWidth : -1,
				plainHasTitle: plain.present ? plain.hasTitle : true,
				plainNameTextWidth: plain.present ? plain.nameTextWidth : -1,
				details: { lead, long, plain },
			};
		},
		expect: {
			// The identity line never wraps to a second line in a 47px row.
			leadNameHeight: { max: 22 },
			// The name is never clipped by the label that qualifies it.
			leadNameTextFull: true,
			longNameHeight: { max: 22 },
			// A long role label truncates instead of squeezing the name away.
			longNameTextWidth: { min: 20 },
			longTitleWidth: { min: 10, max: 160 },
			longRowWidth: { max: 320 },
			// A bot with no title renders a name and no empty label.
			plainHasTitle: false,
			plainNameTextWidth: { min: 20 },
		},
	},
	// The wide end of the splitter's range: the label should fit whole, so a
	// build that always truncates cannot pass by looking right when narrow.
	"bot-row-identity-wide": {
		capture: ".gui-side-keeper",
		async render(root: HTMLElement) {
			localStorage.clear();
			await mount(pane(420), root);
			await new Promise(resolve => setTimeout(resolve, 200));
		},
		async measure(body: ParentNode) {
			const lead = measureRow(body, "lead");
			return {
				leadTitleWidth: lead.present ? lead.titleWidth : -1,
				leadTitleClipped: lead.present ? lead.titleClipped : true,
				leadNameTextFull: lead.present ? !lead.nameTextClipped : false,
				details: { lead },
			};
		},
		expect: {
			// "主理人" is three characters; at 420px it fits.
			leadTitleClipped: false,
			leadNameTextFull: true,
			leadTitleWidth: { min: 30 },
		},
	},
	// An archived bot is out of the plain list, so this scenario types a query to
	// reach it. Both halves matter: hidden from the list, still findable.
	"bot-row-archived": {
		capture: ".gui-side-keeper",
		async render(root: HTMLElement) {
			localStorage.clear();
			await mount(pane(420), root);
			await new Promise(resolve => setTimeout(resolve, 200));
			const search = root.querySelector<HTMLInputElement>(
				".gui-bot-search input, .gui-side-panel input[type='search']",
			);
			if (search) {
				const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
				setter?.call(search, "旧");
				search.dispatchEvent(new Event("input", { bubbles: true }));
			}
			await new Promise(resolve => setTimeout(resolve, 200));
		},
		async measure(body: ParentNode) {
			const row = body.querySelector<HTMLElement>('.gui-bot-row[data-bot-id="old"]');
			const chip = row?.querySelector<HTMLElement>(".gui-bot-row-archived");
			const activity = row?.querySelector<HTMLElement>(".gui-bot-row-activity");
			return {
				archivedRowFound: row !== null,
				archivedChipShown: chip !== null,
				// The chip is a short fixed label ("已归档"); it must never be clipped.
				archivedChipWhole: chip ? chip.getBoundingClientRect().width >= neededWidth(chip) - 1 : false,
				archivedChipWidth: chip ? Math.round(chip.getBoundingClientRect().width) : -1,
				// The row keeps its full identity: this is a retired role, not a
				// disabled control.
				rowIsFullHeight: row ? Math.round(row.getBoundingClientRect().height) >= 40 : false,
				activityStillShown: activity !== null,
				dataArchived: row?.dataset.archived === "true",
			};
		},
		expect: {
			archivedRowFound: true,
			archivedChipShown: true,
			archivedChipWhole: true,
			rowIsFullHeight: true,
			activityStillShown: true,
			dataArchived: true,
		},
	},
	// The private mark: a private bot still sits in the plain list (privacy is
	// about other bots, not about the person's lane), labelled in the identity
	// line without pushing the row to a third line.
	"bot-row-private": {
		capture: ".gui-side-keeper",
		async render(root: HTMLElement) {
			localStorage.clear();
			const privateBots = [
				{ id: "vault", name: "保险库", title: "私密助手", private: true, activity: null },
				{ id: "plain", name: "无名", activity: null },
			];
			await mount(
				<div
					className="gui-side-keeper"
					data-panel="bot"
					style={{ "--gui-side-w": "320px", height: 420 } as CSSProperties}
				>
					<BotLanePanel
						rpc={
							{
								request: async (method: string) =>
									method === "bot.list" ? privateBots : method === "group.list" ? [] : null,
							} as never
						}
					/>
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 200));
		},
		async measure(body: ParentNode) {
			const row = body.querySelector<HTMLElement>('.gui-bot-row[data-bot-id="vault"]');
			const chip = row?.querySelector<HTMLElement>(".gui-bot-row-private");
			return {
				privateRowFound: row !== null,
				privateChipShown: chip !== null,
				privateChipText: (chip?.textContent ?? "").trim(),
				privateChipWhole: chip ? chip.getBoundingClientRect().width >= neededWidth(chip) - 1 : false,
				rowHeight: row ? Math.round(row.getBoundingClientRect().height) : 0,
			};
		},
		expect: {
			privateRowFound: true,
			privateChipShown: true,
			privateChipWhole: true,
		},
	},
} satisfies Record<string, GuiScenario>;
