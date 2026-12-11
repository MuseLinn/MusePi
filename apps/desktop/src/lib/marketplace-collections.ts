import type { MarketplaceCollection } from "@musepi/client-core";

/**
 * The curated layer of the plugin market — the 「发现」 top of the page.
 *
 * Deliberately a small, hand-written document rather than a field on each
 * catalog entry: curation is an EDITORIAL act, and a catalog that carries its
 * own groupings cannot be re-ordered without every app's manifest going along.
 * `resolveCollections` drops any collection whose members are not in the
 * inventory actually loaded, so this file never promises an app this build
 * cannot present.
 *
 * Members come from two inventories the market can act on:
 *  - marketplace catalog entries, by their catalog `name` (`superpowers`,
 *    `modern-web-guidance`) — installable from here;
 *  - bundled first-party plugins, by their extension-list name (the short
 *    module names `memory-tools`, `lsp`, …) — already shipped with the app,
 *    supplied to the grid as `collectionEntries` and shown present.
 *
 * Adding a row here is the whole procedure for a new collection: name the
 * member plugins exactly as those inventories spell them, give it a title and
 * one line of purpose, and it appears once at least two of its members exist.
 * (Names must be verified against the loaded inventory — a full package name
 * such as `musepi-memory-tools` matches nothing: extension entries carry the
 * short module name.)
 */
export const MARKETPLACE_COLLECTIONS: readonly MarketplaceCollection[] = [
	{
		// 从研究到成果 — the flagship set: first-party memory, index and file
		// workspace plugins that ship with the app.
		id: "research-to-deliverable",
		title: "从研究到成果",
		blurb: "先把问题查清楚，再把结论写成能发出去的文档和演示稿。",
		appRefs: ["memory", "index-library", "file-workspace"],
	},
	{
		id: "ship-better-code",
		title: "把工程纪律装进工作流",
		blurb: "规划、测试、调试与交付各有一件趁手的工具，串成一条闭环。",
		appRefs: ["superpowers", "modern-web-guidance"],
	},
	{
		id: "memory-workbench",
		title: "让记忆真正干活",
		blurb: "长期记忆的写入、检索与整理工具，配上知识库和上下文笔记。",
		appRefs: ["memory-tools", "tool-knowledge", "context-notes"],
	},
	{
		id: "code-toolchain",
		title: "代码与调试工具链",
		blurb: "LSP 导航、GitHub 操作、调试与评测，覆盖写代码到查问题全程。",
		appRefs: ["lsp", "tool-github", "tool-debug", "tool-eval"],
	},
	{
		id: "multi-agent",
		title: "多模型子代理",
		blurb: "统一委派配上多个模型子代理，子任务按擅长分给谁就给谁。",
		appRefs: ["delegation", "subagent-claude-code", "subagent-codex", "subagent-kimi-code", "subagent-opencode"],
	},
	{
		id: "web-workbench",
		title: "网页与浏览器工作台",
		blurb: "联网检索、受管浏览器与页面图像检查，调研类任务有现成的手。",
		appRefs: ["tool-web", "browser", "browser-ui", "tool-inspect-image"],
	},
	{
		id: "secrets-and-safety",
		title: "凭据与安全",
		blurb: "密钥的申请与列示先过扫描，敏感操作不裸奔。",
		appRefs: ["tool-security-scan", "tool-list-secrets", "tool-request-secret", "tool-request-login"],
	},
	{
		id: "task-flow",
		title: "任务与流程",
		blurb: "任务、待办、流程编排与检查点回滚，长任务有头有尾、能回头。",
		appRefs: ["tool-task", "tool-todo", "tool-workflow", "tool-checkpoint", "tool-rewind"],
	},
	{
		id: "desktop-as-workspace",
		title: "把桌面变成工作台",
		blurb: "文件、浏览器与右侧面板各就各位，不必在窗口之间来回找东西。",
		appRefs: ["file-workspace", "browser-ui", "panel"],
	},
];
