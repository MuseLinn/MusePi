import type { MarketplaceCollection } from "@musepi/client-core";

/**
 * The curated layer of the plugin market — the 「发现」 top of the page.
 *
 * Deliberately a small, hand-written document rather than a field on each
 * catalog entry: curation is an EDITORIAL act, and a catalog that carries its
 * own groupings cannot be re-ordered without every app's manifest going along.
 * `resolveCollections` drops any collection whose members are not in the
 * catalog actually loaded, so this file never promises an app this build
 * cannot install.
 *
 * Adding a row here is the whole procedure for a new collection: name the
 * member plugins exactly as their catalog `name`, give it a title and one line
 * of purpose, and it appears once at least two of its members exist.
 */
export const MARKETPLACE_COLLECTIONS: readonly MarketplaceCollection[] = [
	{
		// 从研究到成果 — the reference marketplace's own flagship set, re-cut for
		// the plugins this project actually ships.
		id: "research-to-deliverable",
		title: "从研究到成果",
		blurb: "先把问题查清楚，再把结论写成能发出去的文档和演示稿。",
		appRefs: ["musepi-memory", "musepi-index-library", "musepi-file-workspace"],
	},
	{
		id: "ship-better-code",
		title: "把工程纪律装进工作流",
		blurb: "规划、测试、调试与交付各有一件趁手的工具，串成一条闭环。",
		appRefs: ["superpowers", "modern-web-guidance"],
	},
	{
		id: "desktop-as-workspace",
		title: "把桌面变成工作台",
		blurb: "文件、浏览器与右侧面板各就各位，不必在窗口之间来回找东西。",
		appRefs: ["musepi-file-workspace", "musepi-browser-ui", "musepi-panel"],
	},
];
