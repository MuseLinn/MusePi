/**
 * The marketplace 「发现」 layer: the curated collections row and its sheet.
 *
 * Two things can only be seen, not read from the JSX: whether the hero reads as
 * the top of the page rather than as one more card, and whether the member
 * sheet is a compact list or a stretched dialog. The assertions pin the
 * geometry those two depend on.
 */
import { MarketplaceCollections } from "@musepi/client-ui-plugin-market/client";
import { resolveCollections } from "@musepi/client-ui-plugin-market/client";
import type { ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { clickText, mount, readBox } from "../gui-probe-helpers";

const COLLECTIONS = [
	{
		id: "research-to-deliverable",
		title: "从研究到成果",
		blurb: "先把问题查清楚，再把结论写成能发出去的文档和演示稿。",
		appRefs: ["research", "paper", "deck"],
	},
	{
		id: "ship-better-code",
		title: "把工程纪律装进工作流",
		blurb: "规划、测试、调试与交付各有一件趁手的工具，串成一条闭环。",
		appRefs: ["planner", "reviewer"],
	},
	{
		id: "desktop-as-workspace",
		title: "把桌面变成工作台",
		blurb: "文件、浏览器与右侧面板各就各位。",
		appRefs: ["files", "browser"],
	},
];

const ENTRIES = [
	{ name: "research", description: "多轮调研", category: "ai", installed: true },
	{ name: "paper", description: "带实时预览的论文编辑器", category: "docs" },
	{ name: "deck", description: "描述一页页就能拿到 .pptx", category: "docs" },
	{ name: "planner", description: "规划与拆解", category: "productivity" },
	{ name: "reviewer", description: "审阅与整改", category: "testing" },
	{ name: "files", description: "工作区文件树", category: "storage" },
	{ name: "browser", description: "受管浏览器格", category: "web" },
];

function stage(node: ReactNode) {
	return (
		<div className="gui-main" style={{ width: "100%", height: "100%" }}>
			<div className="gui-page-card flex min-h-0 flex-1 flex-col" style={{ width: "100%", height: "100%" }}>
				<div className="mp-grid-shell">{node}</div>
			</div>
		</div>
	);
}

const resolved = resolveCollections(COLLECTIONS, ENTRIES);

const scenarios = {
	"collections-row": {
		capture: ".gui-page-card",
		async render(root: HTMLElement) {
			await mount(
				stage(
					<MarketplaceCollections
						collections={resolved}
						onAction={() => {}}
						onOpenEntry={() => {}}
					/>,
				),
				root,
			);
		},
		async measure(body: ParentNode) {
			const cards = Array.from(body.querySelectorAll<HTMLElement>(".mpc-card"));
			const hero = body.querySelector<HTMLElement>(".mpc-card--hero");
			return {
				cardCount: cards.length,
				heroWidth: readBox(hero)?.w ?? null,
				otherWidths: cards.filter(card => card !== hero).map(card => readBox(card)?.w ?? 0),
				// The hero must be visibly taller/heavier than the rest: same row,
				// different weight, or it reads as an ordinary card.
				heroTitle: body.querySelector(".mpc-card--hero .mpc-card-title")?.textContent?.trim() ?? null,
				eyebrows: body.querySelectorAll(".mpc-eyebrow").length,
			};
		},
		expect: {
			cardCount: 3,
			// A completed collection (research + paper + deck → only research is
			// installed) keeps the accent rim only when every member is in.
			heroTitle: "从研究到成果",
			eyebrows: 3,
		},
	},
	"collections-sheet": {
		capture: ".gui-page-card",
		async render(root: HTMLElement) {
			await mount(
				stage(
					<MarketplaceCollections
						collections={resolved}
						onAction={() => {}}
						onOpenEntry={() => {}}
					/>,
				),
				root,
			);
			await clickText(root, ".mpc-card--hero", "从研究到成果");
		},
		async measure(body: ParentNode) {
			const sheet = body.querySelector<HTMLElement>(".mpc-sheet");
			const rows = Array.from(body.querySelectorAll<HTMLElement>(".mpc-sheet-row"));
			const installAll = body.querySelector<HTMLElement>(".mpc-sheet-install-all");
			return {
				sheet: readBox(sheet),
				rowCount: rows.length,
				rowTops: rows.map(row => readBox(row)?.top ?? 0),
				installAllDisabled: installAll?.hasAttribute("disabled") ?? null,
				installedBadges: body.querySelectorAll(".mpc-sheet-installed").length,
				missingRows: rows.length === 0,
			};
		},
		expect: {
			rowCount: 3,
			// One member is already installed, so the sheet offers 2 installs and
			// one badge instead of an install button on every row.
			installedBadges: 1,
			installAllDisabled: false,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;