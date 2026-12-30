import { MARKETPLACE_COLLECTIONS } from "@musepi/client-core/src/lib/marketplace-collections";
/**
 * The marketplace page as it ships: the collections layer above the grid.
 *
 * The isolated `marketplace-collections` scenario proves the cards and the
 * sheet; this one proves the WIRING — that the grid renders the curated layer
 * above its own toolbar, that a search folds it away, and that the entry cards
 * below keep their own layout. Reading the JSX cannot show any of that.
 */
import { MarketplaceGrid, resolveCollections } from "@musepi/client-ui-plugin-market/client";
import { MarketplaceDetailDialog } from "@musepi/client-ui-plugin-market/src/client/MarketplaceDetailDialog";
import type { ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { clickText, mount, readBox, sleep, typeInto } from "../gui-probe-helpers";

const COLLECTIONS = [
	{
		id: "research-to-deliverable",
		title: "从研究到成果",
		blurb: "先把问题查清楚，再把结论写成能发出去的文档和演示稿。",
		appRefs: ["research-lab", "papyrus", "pptx-maker"],
	},
	{
		id: "ship-better-code",
		title: "把工程纪律装进工作流",
		blurb: "规划、测试、调试与交付各有一件趁手的工具，串成一条闭环。",
		appRefs: ["spec-builder", "code-review-sage"],
	},
];

const ENTRIES = [
	{
		name: "research-lab",
		description: "多轮调研，读完再给结论",
		category: "ai",
		installed: true,
		marketplace: "default",
	},
	{ name: "papyrus", description: "带实时预览的论文编辑器", category: "docs", marketplace: "default" },
	{ name: "pptx-maker", description: "描述一页页，拿到 .pptx", category: "docs", marketplace: "default" },
	{
		name: "spec-builder",
		description: "把模糊需求写成可执行的规格",
		category: "productivity",
		marketplace: "default",
	},
	{ name: "code-review-sage", description: "审阅、整改、再检查", category: "testing", marketplace: "default" },
];

const resolved = resolveCollections(COLLECTIONS, ENTRIES);

/**
 * The shipped wiring, with the reported defects as fixtures: a catalog that
 * lags the newest tag (installed 1.0.3, catalog 1.0.3, latest known 1.0.4)
 * and collections composed of bundled first-party plugins supplied through
 * `collectionEntries` — the shape that used to resolve to nothing.
 */
const SHIPPED_ENTRIES = [
	{
		name: "superpowers",
		description: "Core skills library for Claude Code: TDD, debugging, collaboration patterns",
		version: "7.0.2",
		icon: "https://raw.githubusercontent.com/obra/superpowers/v7.0.2/assets/app-icon.png",
		installed: true,
		installedVersion: "7.0.2",
		marketplace: "superpowers-dev",
	},
	{
		name: "modern-web-guidance",
		description: "Keep your coding agent up to date with the latest web best practices",
		version: "1.0.3",
		latestVersion: "1.0.4",
		icon: "https://raw.githubusercontent.com/GoogleChrome/modern-web-guidance/v1.0.4/assets/logo.png",
		installed: true,
		installedVersion: "1.0.3",
		updateAvailable: true,
		marketplace: "googlechrome",
	},
];

// Icons are the manifests' real declared glyphs.
const BUNDLED_POOL = [
	{ name: "memory", description: "记忆设置页", icon: "◈", installed: true, marketplace: "bundled", bundled: true },
	{
		name: "index-library",
		description: "索引库设置页",
		icon: "📚",
		installed: true,
		marketplace: "bundled",
		bundled: true,
	},
	{
		name: "file-workspace",
		description: "文件工作区",
		icon: "▤",
		installed: true,
		marketplace: "bundled",
		bundled: true,
	},
	{
		name: "browser-ui",
		description: "受管浏览器",
		icon: "🌐",
		installed: true,
		marketplace: "bundled",
		bundled: true,
	},
	{ name: "panel", description: "右侧面板外壳", icon: "▥", installed: true, marketplace: "bundled", bundled: true },
];

const page = (node: ReactNode) => (
	<div className="gui-main" style={{ width: "100%", height: "100%" }}>
		<div className="gui-page-card flex min-h-0 flex-1 flex-col" style={{ width: "100%", height: "100%" }}>
			{node}
		</div>
	</div>
);

const scenarios = {
	"market-with-collections": {
		capture: ".gui-page-card",
		async render(root: HTMLElement) {
			await mount(page(<MarketplaceGrid entries={ENTRIES} collections={COLLECTIONS} />), root);
		},
		async measure(body: ParentNode) {
			const layer = readBox(body.querySelector(".mpc-section"));
			const toolbar = readBox(body.querySelector(".mp-grid-toolbar"));
			const hero = readBox(body.querySelector(".mpc-card--hero"));
			const firstCard = readBox(body.querySelector(".mp-card"));
			return {
				hasLayer: layer !== null,
				// The curated layer sits ABOVE the search toolbar.
				layerAboveToolbar: layer !== null && toolbar !== null ? layer.top < toolbar.top : null,
				heroPresent: hero !== null,
				heroIsWidest: hero !== null && layer !== null ? hero.w >= layer.w - 24 : null,
				entryCards: body.querySelectorAll(".mp-card").length,
				firstCardTop: firstCard?.top ?? null,
			};
		},
		expect: {
			hasLayer: true,
			layerAboveToolbar: true,
			heroPresent: true,
			entryCards: 5,
		},
	},
	"market-search-folds-layer": {
		capture: ".gui-page-card",
		async render(root: HTMLElement) {
			await mount(page(<MarketplaceGrid entries={ENTRIES} collections={COLLECTIONS} />), root);
			const input = root.querySelector<HTMLInputElement>(".mp-search");
			if (!input) throw new Error("no search field");
			await typeInto(input, "papyrus");
		},
		async measure(body: ParentNode) {
			return {
				// Searching must give the results the whole page: the curated layer
				// is guidance for "where do I start", not a permanent banner.
				layerFolded: body.querySelector(".mpc-section") === null,
				results: body.querySelectorAll(".mp-card").length,
			};
		},
		expect: {
			layerFolded: true,
			results: 1,
		},
	},
	"market-bundled-collections-and-update-badge": {
		capture: ".gui-page-card",
		async render(root: HTMLElement) {
			// The search-fold scenario above persisted its filter; start clean.
			localStorage.removeItem("musepi-gui-marketplace-view-v1");
			await mount(
				page(
					<MarketplaceGrid
						entries={SHIPPED_ENTRIES}
						collections={MARKETPLACE_COLLECTIONS}
						collectionEntries={BUNDLED_POOL}
					/>,
				),
				root,
			);
		},
		async measure(body: ParentNode) {
			return {
				collectionCards: body.querySelectorAll(".mpc-card").length,
				heroTitle: body.querySelector(".mpc-card--hero .mpc-card-title")?.textContent?.trim() ?? null,
				// Bundled members join collections only — never the card grid.
				entryCards: body.querySelectorAll(".mp-card").length,
				bundledCards: body.querySelectorAll('.mp-card[data-marketplace="bundled"]').length,
				// The catalog lags the newest tag: the badge must name the tag
				// version the update delivers, not the stale catalog string.
				updateLabel: body.querySelector(".mp-card-version")?.textContent?.trim() ?? null,
				updateBadges: body.querySelectorAll(".mp-card-badge--update").length,
				// Covers draw each member's own mark: artwork logos for the
				// marketplace pair, declared glyphs for bundled members — never
				// a row of identical generic cubes.
				coverArtwork: body.querySelectorAll(".mpc-cover-icons .mp-entry-icon-artwork").length,
				coverGlyphs: body.querySelectorAll(".mpc-cover-icons .mp-entry-icon-glyph").length,
				covers: body.querySelectorAll(".mpc-cover").length,
			};
		},
		expect: {
			collectionCards: 3,
			heroTitle: "从研究到成果",
			entryCards: 2,
			bundledCards: 0,
			updateLabel: "v1.0.3 → v1.0.4",
			updateBadges: 1,
			coverArtwork: 2,
			coverGlyphs: 6,
			covers: 3,
		},
	},
	"market-bundled-sheet": {
		// The sheet portals to the body and covers the viewport, so the
		// capture target is the layer itself, not the page card behind it.
		capture: ".mpc-sheet-layer",
		async render(root: HTMLElement) {
			localStorage.removeItem("musepi-gui-marketplace-view-v1");
			await mount(
				page(
					<MarketplaceGrid
						entries={SHIPPED_ENTRIES}
						collections={MARKETPLACE_COLLECTIONS}
						collectionEntries={BUNDLED_POOL}
					/>,
				),
				root,
			);
			await clickText(root, ".mpc-card", "把桌面变成工作台");
			// Let the cover morph land before measuring/capturing the sheet.
			await sleep(450);
		},
		async measure(body: ParentNode) {
			const installAll = body.querySelector<HTMLElement>(".mpc-sheet-install-all");
			const layerEl = body.querySelector<HTMLElement>(".mpc-sheet-layer");
			const sheetEl = body.querySelector<HTMLElement>(".mpc-sheet");
			const view = layerEl?.ownerDocument?.defaultView;
			const layerBox = readBox(layerEl);
			const sheetBox = readBox(sheetEl);
			return {
				// Layering: the sheet portals to the body so its `fixed`
				// box is the viewport. In place, the pane's filled entrance
				// transform / the glass page card trapped it inside the
				// scroller — centred against the scroll height, scrolling
				// away with the list.
				layerAtBody: layerEl && view ? layerEl.parentElement === view.document.body : null,
				layerCoversViewport:
					layerBox && view ? layerBox.w >= view.innerWidth - 1 && layerBox.h >= view.innerHeight - 1 : null,
				sheetCenteredInViewport:
					sheetBox && view
						? Math.abs(sheetBox.left + sheetBox.w / 2 - view.innerWidth / 2) <= 2 &&
							Math.abs(sheetBox.top + sheetBox.h / 2 - view.innerHeight / 2) <= 2
						: null,
				rowCount: body.querySelectorAll(".mpc-sheet-row").length,
				// Bundled members are labels, not buttons that open a
				// marketplace detail which does not exist for them.
				spanOpeners: body.querySelectorAll("span.mpc-sheet-open").length,
				buttonOpeners: body.querySelectorAll("button.mpc-sheet-open").length,
				installedBadges: body.querySelectorAll(".mpc-sheet-installed").length,
				installAllDisabled: installAll?.hasAttribute("disabled") ?? null,
				sheetGlyphs: body.querySelectorAll(".mpc-sheet-icon .mp-entry-icon-glyph").length,
				// The sheet carries the same cover banner as the card (the
				// shared-element morph destination), with its member glyphs.
				sheetCoverGlyphs: body.querySelectorAll(".mpc-sheet .mpc-cover-icons .mp-entry-icon-glyph").length,
				// The WHOLE sheet is the shared element (card grows into sheet),
				// not just its cover — a cover-only name flies detached while
				// the sheet body pops in at its final place.
				sheetNamed: (() => {
					const el = body.querySelector<HTMLElement>(".mpc-sheet");
					return el ? (el.ownerDocument?.defaultView?.getComputedStyle(el).viewTransitionName ?? null) : null;
				})(),
			};
		},
		expect: {
			layerAtBody: true,
			layerCoversViewport: true,
			sheetCenteredInViewport: true,
			rowCount: 3,
			spanOpeners: 3,
			buttonOpeners: 0,
			installedBadges: 3,
			installAllDisabled: true,
			sheetGlyphs: 3,
			sheetCoverGlyphs: 3,
			sheetNamed: "marketplace-collection",
		},
	},
	// Captured 120ms into the 300ms morph: the WHOLE sheet surface is in
	// flight between card and final place. A cover-only shared element
	// showed up here as a banner detached from an already-placed sheet body.
	"market-bundled-sheet-mid-morph": {
		capture: ".gui-page-card",
		async render(root: HTMLElement) {
			localStorage.removeItem("musepi-gui-marketplace-view-v1");
			await mount(
				page(
					<MarketplaceGrid
						entries={SHIPPED_ENTRIES}
						collections={MARKETPLACE_COLLECTIONS}
						collectionEntries={BUNDLED_POOL}
					/>,
				),
				root,
			);
			await clickText(root, ".mpc-card", "把桌面变成工作台");
			await sleep(120);
		},
		async measure(body: ParentNode) {
			const el = body.querySelector<HTMLElement>(".mpc-sheet");
			return {
				sheetPresent: el !== null,
				sheetNamed: el ? (el.ownerDocument?.defaultView?.getComputedStyle(el).viewTransitionName ?? null) : null,
			};
		},
		expect: {
			sheetPresent: true,
			sheetNamed: "marketplace-collection",
		},
	},
	"marketplace-detail-loading": {
		capture: ".gui-marketplace-detail",
		async render(root: HTMLElement) {
			await mount(
				<MarketplaceDetailDialog
					open={true}
					entry={{
						name: "modern-web-guidance",
						marketplace: "googlechrome",
						version: "1.0.3",
						latestVersion: "1.0.4",
						description: "Keep your coding agent up to date with the latest web best practices",
						installed: true,
						installedVersion: "1.0.3",
						updateAvailable: true,
					}}
					busy={false}
					loading={true}
					error={null}
					onClose={() => {}}
					onAction={async () => {}}
					onToggleEnabled={async () => {}}
				/>,
				root,
			);
		},
		async measure(body: ParentNode) {
			return {
				loadingLine: body.querySelector(".gui-marketplace-detail-loading")?.textContent?.trim() ?? null,
				hasLoading: body.querySelector(".gui-marketplace-detail-loading") !== null,
			};
		},
		expect: {
			hasLoading: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
