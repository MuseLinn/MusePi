/**
 * W471 before/after probe — two surfaces rendered from their real components
 * against a stub RPC with the real stylesheets:
 *
 *  - PR board repo picker: open the picker on the real PrBoardPage and measure
 *    the trigger/menu/items, whether the menu is clipped by the rail, how wide
 *    it is, and whether item labels are left-aligned;
 *  - Artifacts page: measure the list/detail column boxes, border, scrollbar and
 *    the horizontal space between list and detail in the empty state and with a
 *    selected preview.
 *
 * Both are run at `--width 1180` (desktop) and `--width 760` (narrow).
 */
import { ensureLiquidGlass } from "@musepi/client-core/src/lib/liquid-glass";
import type { ReactNode } from "react";
import { ArtifactsPage } from "../../src/plugins/panel-artifacts/page";
import { PrBoardPage } from "../../src/plugins/pr-board/PrBoardPage";
import type { GuiScenario } from "../gui-probe-helpers";
import { measure, mount, readBox, sleep } from "../gui-probe-helpers";

const pr = (number: number, title: string) => ({
	number,
	title,
	author: { login: "MuseLinn" },
	isDraft: false,
	state: "OPEN",
	headRefName: "cursor/w471-pr-picker",
	baseRefName: "main",
	url: `https://github.com/MuseLinn/MusePi/pull/${number}`,
	comments: [{}],
	statusCheckRollup: [{ conclusion: "SUCCESS" }],
	mergeable: true,
	mergeStateStatus: "CLEAN",
	reviewDecision: "APPROVED",
	additions: 120,
	deletions: 18,
	changedFiles: 4,
	reviewRequests: [],
	assignees: [{ login: "MuseLinn" }],
	labels: [{ name: "bug", color: "d73a4a" }],
	createdAt: "2026-12-01T00:00:00Z",
	updatedAt: "2026-12-06T00:00:00Z",
});

const prBoardStub = {
	request(method: string, params?: { cwd?: string; repo?: string }): Promise<unknown> {
		switch (method) {
			case "workspace.list":
				return Promise.resolve({
					workspaces: [
						{ id: "w1", root: "/repo", name: "MusePi", gitRemote: "MuseLinn/MusePi" },
						{ id: "w2", root: "/site", name: "site", gitRemote: "MuseLinn/musepi-site" },
						{ id: "w3", root: "/notes", name: "notes" },
					],
				});
			case "github.repoList":
				return Promise.resolve({
					repos: [
						{ slug: "MuseLinn/MusePi" },
						{ slug: "MuseLinn/musepi-site" },
						{ slug: "MuseLinn/design-assets" },
						{ slug: "MuseLinn/long-repository-name-for-team-docs" },
					],
				});
			case "github.prStatus":
				return Promise.resolve({ pr: null });
			case "github.prs":
				return Promise.resolve({
					prs: [pr(57, "fix(desktop): repo picker floats above its rail"), pr(44, "docs: team page notes")],
				});
			case "git.status":
				return Promise.resolve({ branch: "main", ahead: 0 });
			case "git.branches":
				return Promise.resolve({ branches: ["main"] });
			case "github.authStatus":
				return Promise.resolve({ authenticated: true, login: "MuseLinn" });
			case "github.repoInfo":
				return Promise.resolve({ slug: "MuseLinn/MusePi", host: "github.com" });
			default:
				return Promise.resolve({});
		}
	},
};

const artifacts = [
	{
		dir: "artifacts/release-notes",
		dirName: "release-notes",
		title: "发布说明",
		entry: "index.md",
		kind: "page",
		renderer: "markdown",
		description: "2026 年 12 月发布说明",
		exports: ["md"],
	},
	{
		dir: "artifacts/team-dashboard",
		dirName: "team-dashboard",
		title: "团队仪表盘",
		entry: "index.html",
		kind: "page",
		renderer: "html",
		description: "团队协作与任务状态一览",
	},
	{
		dir: "artifacts/poster",
		dirName: "poster",
		title: "发布海报",
		entry: "poster.html",
		kind: "poster",
		renderer: "html",
		description: "发布日海报与分享卡片",
	},
	{
		dir: "artifacts/deck",
		dirName: "deck",
		title: "评审演示",
		entry: "deck.html",
		kind: "deck",
		renderer: "deck-html",
		description: "评审会演示稿",
	},
	{
		dir: "artifacts/notes",
		dirName: "notes",
		title: "会议纪要",
		entry: "notes.md",
		kind: "page",
		renderer: "markdown",
		description: "本周会议结论与待办",
	},
];

const manyArtifacts = Array.from({ length: 12 }, (_, index) => ({
	...artifacts[index % artifacts.length]!,
	dir: `artifacts/extra-${index}`,
	dirName: `extra-${index}`,
	title: `产物 ${index + 1}`,
	description: `用于触发列表内部滚动的第 ${index + 1} 个产物`,
}));

function artifactsStub(list: typeof artifacts) {
	return {
		request(method: string, params?: { dir?: string }) {
			if (method === "artifact.list") return Promise.resolve({ rootPath: "/w", truncated: false, artifacts: list });
			if (method === "artifact.read") {
				return Promise.resolve({
					text: `## ${params?.dir ?? "artifact"}\n\n这是一段用于预览排版的真实内容。\n\n- 列表列与详情列应当相邻，中间只有一条细分隔线。\n- 空白带不应出现在两列之间。\n`,
					truncated: false,
				});
			}
			return Promise.resolve({});
		},
	};
}

function page(node: ReactNode, height = 760) {
	// The probe sets #root's max-width from --width (viewport = width + 60).
	// Give the stage an explicit pixel width (minus the card's 8px gutters) so
	// the page lays out at the requested width instead of shrink-wrapping.
	const width = Math.max(320, window.innerWidth - 60 - 16);
	return (
		<div className="gui-page-card flex min-h-0 flex-1 flex-col" style={{ width, height }}>
			{node}
		</div>
	);
}

function round(value: number | null | undefined): number | null {
	return typeof value === "number" && Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
}

function prMetrics(body: ParentNode) {
	const root = body.querySelector<HTMLElement>(".gui-pr-repo-picker");
	const trigger = root?.querySelector<HTMLElement>("summary, .gui-pr-repo-picker-trigger") ?? null;
	const rail = body.querySelector<HTMLElement>(".gui-pr-scope-tree");
	const menu = body.querySelector<HTMLElement>(".gui-pr-repo-picker-menu");
	const items = [...body.querySelectorAll<HTMLElement>(".gui-pr-repo-picker-item")];
	const active = body.querySelector<HTMLElement>(".gui-pr-repo-picker-item--active");
	const rb = rail?.getBoundingClientRect();
	const mb = menu?.getBoundingClientRect();
	const firstItem = items[0];
	const label = firstItem?.querySelector<HTMLElement>("span.flex-1, .gui-pr-repo-picker-label") ?? null;
	const firstIcon = firstItem?.querySelector<HTMLElement>("svg, .gui-pr-repo-picker-icon") ?? null;
	const check = firstItem?.querySelector<HTMLElement>(".gui-pr-repo-picker-check, svg:last-child") ?? null;
	const checkSlots = [...body.querySelectorAll<HTMLElement>(".gui-pr-repo-picker-check")];
	const iconSlots = [...body.querySelectorAll<HTMLElement>(".gui-pr-repo-picker-icon")];
	const labelStyle = label ? getComputedStyle(label) : null;
	const itemStyle = firstItem ? getComputedStyle(firstItem) : null;
	const itemBox = firstItem?.getBoundingClientRect();
	const checkBox = check?.getBoundingClientRect();
	const probeX = mb ? Math.round(mb.right - 3) : 0;
	const probeY = mb ? Math.round(mb.top + Math.min(16, mb.height / 2)) : 0;
	const hit = menu && mb ? document.elementFromPoint(probeX, probeY) : null;
	const checkRight = checkSlots[0]?.getBoundingClientRect().right;
	const iconLeft = iconSlots[0]?.getBoundingClientRect().left;
	return {
		elements: measure(body, {
			root: ".gui-pr-repo-picker",
			trigger: ".gui-pr-repo-picker summary, .gui-pr-repo-picker-trigger",
			rail: ".gui-pr-scope-tree",
			menu: ".gui-pr-repo-picker-menu",
			active: ".gui-pr-repo-picker-item--active",
			group: ".gui-pr-repo-picker-group",
		}),
		menuOpen: menu !== null,
		menuClass: menu?.className ?? null,
		menuBackdropFilter: menu ? getComputedStyle(menu).backdropFilter : null,
		menuBackground: menu ? getComputedStyle(menu).backgroundColor : null,
		itemCount: items.length,
		groupCount: body.querySelectorAll(".gui-pr-repo-picker-group").length,
		itemTextAlign: itemStyle?.textAlign ?? null,
		labelTextAlign: labelStyle?.textAlign ?? null,
		activeCount: body.querySelectorAll(".gui-pr-repo-picker-item--active").length,
		activeHasCheck: active ? active.querySelector(".gui-pr-repo-picker-check svg, svg:last-child") !== null : false,
		checkSlotCount: checkSlots.length,
		checkColumnAligned:
			checkRight !== undefined &&
			checkSlots.every(slot => Math.abs(slot.getBoundingClientRect().right - checkRight) < 1),
		iconColumnAligned:
			iconLeft !== undefined && iconSlots.every(slot => Math.abs(slot.getBoundingClientRect().left - iconLeft) < 1),
		triggerAriaExpanded: trigger?.getAttribute("aria-expanded") ?? null,
		triggerAriaHasPopup: trigger?.getAttribute("aria-haspopup") ?? null,
		menuWidth: round(mb?.width),
		menuLeft: round(mb?.left),
		menuRight: round(mb?.right),
		railLeft: round(rb?.left),
		railRight: round(rb?.right),
		viewportWidth: window.innerWidth,
		menuBeyondRail: rb && mb ? Math.round(mb.right - rb.right) : null,
		menuBeyondViewport: mb ? Math.round(mb.right - window.innerWidth) : null,
		menuHitAtRightEdge: hit ? hit.closest(".gui-pr-repo-picker-menu") !== null : null,
		labelLeft: round(label?.getBoundingClientRect().left),
		itemLeft: round(itemBox?.left),
		iconRight: firstIcon ? round(firstIcon.getBoundingClientRect().right) : null,
		labelRight: round(label?.getBoundingClientRect().right),
		checkRight: round(checkBox?.right),
		textOverflow: labelStyle?.textOverflow ?? null,
		firstItemTitle: firstItem?.getAttribute("title") ?? null,
		longestItemRight: round(Math.max(...items.map(item => item.getBoundingClientRect().right))),
	};
}

function artMetrics(body: ParentNode) {
	const bodyEl = body.querySelector<HTMLElement>(".gui-art-page-body");
	const list = body.querySelector<HTMLElement>(".gui-art-page-list");
	const detail = body.querySelector<HTMLElement>(".gui-art-page-detail");
	const lb = list?.getBoundingClientRect();
	const db = detail?.getBoundingClientRect();
	const ls = list ? getComputedStyle(list) : null;
	const ds = detail ? getComputedStyle(detail) : null;
	const bs = bodyEl ? getComputedStyle(bodyEl) : null;
	const borderLeft = ls ? Number.parseFloat(ls.borderLeftWidth || "0") : 0;
	const borderRight = ls ? Number.parseFloat(ls.borderRightWidth || "0") : 0;
	const listPaddingRight = ls ? Number.parseFloat(ls.paddingRight || "0") : 0;
	const detailPaddingLeft = ds ? Number.parseFloat(ds.paddingLeft || "0") : 0;
	// Only the side-by-side layout has a vertical seam; when the columns stack
	// (narrow pane) the boundary is horizontal and is not measured as a band.
	const sideBySide = lb !== undefined && db !== undefined && Math.abs(db.top - lb.top) < 2;
	return {
		elements: measure(body, {
			body: ".gui-art-page-body",
			list: ".gui-art-page-list",
			detail: ".gui-art-page-detail",
			viewer: ".gui-art-viewer",
			empty: ".gui-art-page-empty",
			sessionEmpty: ".gui-art-session-empty",
			card: ".gui-art-card",
		}),
		sideBySide,
		columnGap: sideBySide && lb && db ? round(db.left - lb.right) : 0,
		listWidth: round(lb?.width),
		detailWidth: round(db?.width),
		listBorderRight: ls?.borderRightWidth ?? null,
		listBorderLeft: ls?.borderLeftWidth ?? null,
		listPaddingRight: round(listPaddingRight),
		detailPaddingLeft: round(detailPaddingLeft),
		seamWidth: sideBySide ? round(listPaddingRight + borderRight + detailPaddingLeft) : 0,
		listScrollbar: list ? round(list.offsetWidth - list.clientWidth - borderLeft - borderRight) : null,
		listScrolls: list ? list.scrollHeight > list.clientHeight + 1 : null,
		listOverflowY: ls?.overflowY ?? null,
		listOverflowX: ls?.overflowX ?? null,
		bodyGap: bs?.gap ?? null,
		bodyColumnGap: bs?.columnGap ?? null,
		listHasEmpty: body.querySelector(".gui-art-session-empty, .gui-art-page-empty") !== null,
		viewerCount: body.querySelectorAll(".gui-art-viewer").length,
	};
}

export default {
	"w471-pr-picker": {
		capture: "viewport",
		async render(root: HTMLElement) {
			ensureLiquidGlass();
			localStorage.setItem("musepi-prboard-project", "MuseLinn/MusePi");
			localStorage.setItem("musepi-gui-prcenter-tab", "prs");
			await mount(page(<PrBoardPage rpc={prBoardStub as never} onBack={() => {}} />), root);
			for (let i = 0; i < 60; i++) {
				if (root.querySelector(".gui-pr-repo-picker, .gui-pr-list-toggle")) break;
				await sleep(50);
			}
			// Narrow board: the rail lives inside the list popup; open that first.
			const listToggle = root.querySelector<HTMLElement>(".gui-pr-list-toggle");
			if (listToggle) {
				listToggle.click();
				for (let i = 0; i < 60; i++) {
					if (document.querySelector(".gui-pr-repo-picker")) break;
					await sleep(50);
				}
				await sleep(200);
			}
			const trigger = document.querySelector<HTMLElement>(
				".gui-pr-repo-picker summary, .gui-pr-repo-picker-trigger",
			);
			trigger?.click();
			await sleep(350);
		},
		async measure(body: ParentNode) {
			return prMetrics(body);
		},
		expect: {
			menuOpen: true,
			itemCount: 6,
			itemTextAlign: "left",
			labelTextAlign: "left",
			activeCount: 1,
			activeHasCheck: true,
			checkSlotCount: 6,
			checkColumnAligned: true,
			iconColumnAligned: true,
			triggerAriaExpanded: "true",
			triggerAriaHasPopup: "menu",
			menuWidth: { min: 264 },
			menuHitAtRightEdge: true,
			menuBeyondViewport: { max: 0 },
		},
	},
	"w471-artifacts-empty": {
		capture: ".gui-page-card",
		async render(root: HTMLElement) {
			await mount(page(<ArtifactsPage rpc={artifactsStub([]) as never} cwd="/w" onBack={() => {}} />), root);
			await sleep(450);
		},
		async measure(body: ParentNode) {
			return artMetrics(body);
		},
		expect: {
			listHasEmpty: true,
			viewerCount: 0,
			columnGap: 0,
			seamWidth: { max: 20 },
		},
	},
	"w471-artifacts-selected": {
		capture: ".gui-page-card",
		async render(root: HTMLElement) {
			await mount(page(<ArtifactsPage rpc={artifactsStub(artifacts) as never} cwd="/w" onBack={() => {}} />), root);
			for (let i = 0; i < 40; i++) {
				if (root.querySelector(".gui-art-card")) break;
				await sleep(50);
			}
			root.querySelector<HTMLElement>(".gui-art-card")?.click();
			for (let i = 0; i < 40; i++) {
				if (root.querySelector(".gui-art-viewer-title")) break;
				await sleep(50);
			}
			await sleep(250);
		},
		async measure(body: ParentNode) {
			return artMetrics(body);
		},
		expect: {
			viewerCount: 1,
			columnGap: 0,
			seamWidth: { max: 20 },
		},
	},
	"w471-artifacts-many": {
		capture: ".gui-page-card",
		async render(root: HTMLElement) {
			await mount(
				page(<ArtifactsPage rpc={artifactsStub(manyArtifacts) as never} cwd="/w" onBack={() => {}} />),
				root,
			);
			for (let i = 0; i < 40; i++) {
				if (root.querySelector(".gui-art-card")) break;
				await sleep(50);
			}
			root.querySelector<HTMLElement>(".gui-art-card")?.click();
			for (let i = 0; i < 40; i++) {
				if (root.querySelector(".gui-art-viewer-title")) break;
				await sleep(50);
			}
			await sleep(250);
		},
		async measure(body: ParentNode) {
			return artMetrics(body);
		},
		expect: {
			viewerCount: 1,
			columnGap: 0,
			seamWidth: { max: 20 },
		},
	},
} satisfies Record<string, GuiScenario>;
