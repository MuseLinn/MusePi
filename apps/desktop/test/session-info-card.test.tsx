import "./happy-dom-shim"; // MUST be first: component module graphs define HTMLElement subclasses at evaluation time.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { setLocale, t } from "@musepi/client-core";
import { invalidateGitStatus } from "@musepi/client-core/src/lib/git-status-cache";
import type { PanelTab } from "@musepi/client-core/src/lib/panel-tabs";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import { SURFACE_HIDDEN_KEY } from "@musepi/client-core/src/lib/surfaces/registry";
import { CONNECTOR_STATUS_KEY } from "@musepi/client-ui-composer/src/composer/connector-panel";
import { ChatView } from "@musepi/client-ui-conversation/src/client/ChatView";
import {
	SESSION_INFO_DOCK_MIN_ROW_PX,
	SESSION_INFO_DOCK_WIDTH_PX,
	SESSION_INFO_PANEL_ROW_PX,
	SessionInfoCard,
	sessionInfoSeat,
	useSessionInfoCardVisibility,
} from "@musepi/client-ui-conversation/src/client/session-info-card";
import type { SessionEntry, SubagentProgressPayload } from "@musepi/pi-wire";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { collectSlotComponents } from "../../../packages/coding-agent/src/daemon/extension-artifact-compiler";
import type { RpcClient } from "../src/lib/rpc";
import { SESSION_INFO_SLOT } from "../src/lib/slot-host";

setLocale("zh-CN");
afterAll(() => {
	setLocale("en-US");
});

/**
 * The plugins section is a Cordis contribution (`chat.session-info.plugins`),
 * not a card built-in (see session-info-plugins.test.tsx for the section's
 * own suite). These card-level cases therefore inject the section's REAL
 * compiled code through `extensions.list`'s components — the same payload
 * the daemon serves — instead of expecting a built-in fallback that no
 * longer exists. Compiled once here and shared by the five cases.
 */
let pluginSectionComponent: { slot: string; extensionId: string; code: string } | null = null;
beforeAll(async () => {
	const components = await collectSlotComponents(
		[
			{
				kind: "plugin-module",
				state: "active",
				path: path.resolve(import.meta.dir, "..", "..", "..", "packages/client/session-info/plugins/entry.ts"),
			},
		],
		path.resolve(import.meta.dir, "..", "..", "..", "packages/client/session-info"),
	);
	const compiled = components.find(component => component.slot === SESSION_INFO_SLOT && !component.error);
	if (!compiled) throw new Error("plugins section did not compile for injection");
	pluginSectionComponent = {
		slot: SESSION_INFO_SLOT,
		extensionId: "/plugins/session-info/plugins/entry.ts",
		code: compiled.code,
	};
}, 60_000);

function withPluginSection<T extends { extensions: unknown[] }>(payload: T): T & { components: unknown[] } {
	if (!pluginSectionComponent) throw new Error("plugin section not compiled (beforeAll)");
	return { ...payload, components: [pluginSectionComponent] };
}

interface RpcCall {
	method: string;
	params?: unknown;
}

type Handler = (params: Record<string, unknown>) => unknown;

/** Fake daemon: unknown methods answer `{}` (arrays for model lists) so
 *  ChatView's boot effects settle instead of crashing a selector. */
function makeRpc(handlers: Partial<Record<string, Handler>> = {}, calls: RpcCall[] = []): RpcClient {
	return {
		request: async (method: string, params?: unknown): Promise<unknown> => {
			calls.push({ method, params });
			const handler = handlers[method];
			if (handler) return handler((params ?? {}) as Record<string, unknown>);
			return method.startsWith("models.list") ? [] : {};
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
}

function tab(index: number, surface = "files"): PanelTab {
	const label = `file-${index}.ts`;
	return {
		id: `${surface}::${label}`,
		surface,
		target: label,
		label,
		readOnly: false,
		touchedAt: index,
		dedupeKey: null,
		dirty: false,
		preview: false,
		column: 0,
	};
}

async function flush(): Promise<void> {
	await act(async () => {
		await Promise.resolve();
		await Promise.resolve();
	});
}

/**
 * Wait until `predicate` holds. A seat swap is two timers deep — the row
 * measurement, then the seat's exit window — so a fixed sleep races them: the
 * same assertion passed or failed depending on what else was running.
 */
async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error("waitFor timed out");
		await act(async () => {
			await Bun.sleep(16);
		});
	}
}

interface Mounted {
	host: HTMLElement;
	rerender(node: ReactNode): Promise<void>;
	unmount(): Promise<void>;
}

async function mount(node: ReactNode): Promise<Mounted> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	await act(async () => {
		root.render(node);
	});
	// Superseded `act` batches: the data effects resolve on later microtasks.
	await flush();
	return {
		host,
		rerender: async (next: ReactNode) => {
			await act(async () => root.render(next));
			await flush();
		},
		unmount: async () => {
			await act(async () => root.unmount());
			host.remove();
		},
	};
}

const CARD_PROPS = {
	sessionId: "session-1",
	cwd: "C:/workspace",
	title: "修复会话信息卡",
	contextUsage: {
		model: "anthropic/claude-x",
		tokens: 1,
		contextWindow: 10,
		percent: 10,
		usage: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 1, cost: 0, cacheHitRate: null },
	},
	tabs: [] as PanelTab[],
	activeTabId: null,
	top: 54,
};

afterEach(() => {
	vi.restoreAllMocks();
	invalidateGitStatus();

	localStorage.clear();
	document.head.querySelectorAll("style").forEach(node => node.remove());
});

describe("SessionInfoCard 数据契约", () => {
	const primaryList = (path = "C:/workspace") => ({
		directories: [{ path, primary: true, exists: true }],
	});

	it("主目录行显示分支、文件数与 +/−，并带主目录徽标", async () => {
		const rpc = makeRpc({
			"session.contextUsage": () => ({ tokens: 1, contextWindow: 10, percent: 10, model: "anthropic/claude-x" }),
			"session.directories.list": () => primaryList(),
			"git.status": () => ({
				branch: "main",
				added: 5,
				deleted: 5,
				staged: [{ path: "a.ts", status: "M" }],
				unstaged: [{ path: "b.ts", status: "M" }],
				untracked: [],
				fileStats: {
					staged: { "a.ts": { added: 3, removed: 1, binary: false } },
					working: { "b.ts": { added: 2, removed: 4, binary: false } },
				},
			}),
		});
		const { host, unmount } = await mount(<SessionInfoCard {...CARD_PROPS} rpc={rpc} />);
		expect(host.querySelector(".gui-session-info-model-value")?.textContent).toBe("anthropic/claude-x");
		expect(host.querySelector(".gui-session-info-title")?.textContent).toBe(CARD_PROPS.title);
		const block = host.querySelector(".gui-session-info-dir-block")!;
		expect(block.getAttribute("data-state")).toBe("ready");
		expect(block.querySelector(".gui-session-info-dir-badge")?.textContent).toBe(t("sessionInfo.primaryDirectory"));
		expect(block.querySelector(".gui-session-info-dir-branch-name")?.textContent).toBe("main");
		const nums = block.querySelector(".gui-session-info-dir-nums")?.textContent;
		expect(nums).toContain("+5");
		expect(nums).toContain("−5");
		expect([...block.querySelectorAll(".gui-session-info-file-path")].map(node => node.textContent)).toEqual([
			"a.ts",
			"b.ts",
		]);
		await unmount();
	});

	it("附加目录与主目录用同一种可折叠行，只有主目录带徽标", async () => {
		const rpc = makeRpc({
			"session.contextUsage": () => ({ model: "openai/gpt" }),
			"session.directories.list": () => ({
				directories: [
					{ path: "C:/workspace", primary: true, exists: true },
					{ path: "C:/references", primary: false, exists: true },
				],
			}),
			"git.status": params =>
				params.cwd === "C:/references"
					? { branch: "docs", added: 0, deleted: 0, staged: [], unstaged: [], untracked: [] }
					: { branch: "main", added: 1, deleted: 0, staged: [], unstaged: [], untracked: [] },
		});
		const { host, unmount } = await mount(<SessionInfoCard {...CARD_PROPS} rpc={rpc} />);
		const blocks = [...host.querySelectorAll<HTMLElement>(".gui-session-info-dir-block")];
		expect(blocks).toHaveLength(2);
		expect(blocks[0]!.querySelector(".gui-session-info-dir-badge") === null).toBe(false);
		expect(blocks[1]!.querySelector(".gui-session-info-dir-badge") === null).toBe(true);
		// The primary opens by default; an added root starts folded.
		expect(blocks[0]!.querySelector(".gui-collapse")?.getAttribute("aria-hidden")).toBe("false");
		expect(blocks[1]!.querySelector(".gui-collapse")?.getAttribute("aria-hidden")).toBe("true");
		await act(async () => blocks[1]!.querySelector<HTMLButtonElement>(".gui-session-info-dir")!.click());
		expect(blocks[1]!.querySelector(".gui-collapse")?.getAttribute("aria-hidden")).toBe("false");
		expect(blocks[1]!.querySelector(".gui-session-info-dir-branch-name")?.textContent).toBe("docs");
		await unmount();
	});

	it("当前分支有 PR 时显示编号与状态", async () => {
		const rpc = makeRpc({
			"session.contextUsage": () => ({ model: "openai/gpt" }),
			"session.directories.list": () => primaryList(),
			"git.status": () => ({ branch: "main", staged: [], unstaged: [], untracked: [] }),
			"github.prStatus": () => ({
				pr: { number: 12, title: "Fix things", state: "OPEN", isDraft: false, url: "https://example.test/pr/12" },
			}),
		});
		const { host, unmount } = await mount(<SessionInfoCard {...CARD_PROPS} rpc={rpc} />);
		const row = host.querySelector(".gui-session-info-pr");
		expect(row === null).toBe(false);
		expect(row!.textContent).toContain("PR #12");
		expect(row!.textContent).toContain(t("general.prStateOpen"));
		await unmount();
	});

	it("非 git 目录降级为状态文案而不是错误", async () => {
		const rpc = makeRpc({
			"session.contextUsage": () => ({ model: "openai/gpt" }),
			"session.directories.list": () => primaryList(),
			"git.status": () => ({ error: "not a git repository" }),
		});
		const { host, unmount } = await mount(<SessionInfoCard {...CARD_PROPS} rpc={rpc} />);
		const block = host.querySelector(".gui-session-info-dir-block")!;
		expect(block.getAttribute("data-state")).toBe("non-git");
		expect(block.textContent).toContain(t("general.notGitDirectory"));
		expect(block.textContent).not.toContain("not a git repository");
		expect(block.querySelector(".gui-session-info-chev") === null).toBe(true);
		await unmount();
	});

	it("git.status 拒绝时给出错误态，重试重新请求", async () => {
		const calls: RpcCall[] = [];
		let attempts = 0;
		const rpc = makeRpc(
			{
				"session.contextUsage": () => ({ model: "openai/gpt" }),
				"session.directories.list": () => primaryList(),
				"git.status": () => {
					attempts += 1;
					if (attempts === 1) throw new Error("daemon offline");
					return { branch: "main", added: 1, deleted: 0, staged: [], unstaged: [], untracked: [] };
				},
			},
			calls,
		);
		const { host, unmount } = await mount(<SessionInfoCard {...CARD_PROPS} rpc={rpc} />);
		const block = host.querySelector(".gui-session-info-dir-block")!;
		expect(block.getAttribute("data-state")).toBe("error");
		await act(async () => {
			block.querySelector<HTMLButtonElement>(".gui-session-info-dir-retry")!.click();
		});
		await flush();
		expect(calls.filter(call => call.method === "git.status")).toHaveLength(2);
		expect(host.querySelector(".gui-session-info-dir-block")?.getAttribute("data-state")).toBe("ready");
		await unmount();
	});

	it("请求未返回时显示加载态", async () => {
		const rpc = makeRpc({
			"session.contextUsage": () => new Promise(() => {}),
			"session.directories.list": () => primaryList(),
			"git.status": () => new Promise(() => {}),
		});
		const { host, unmount } = await mount(<SessionInfoCard {...CARD_PROPS} contextUsage={null} rpc={rpc} />);
		expect(host.querySelector(".gui-session-info-changes")?.textContent).toContain(t("sessionInfo.loading"));
		expect(host.querySelector(".gui-session-info-model")?.getAttribute("data-state")).toBe("loading");
		await unmount();
	});
});

describe("SessionInfoCard 标签与可打开表面", () => {
	it("空间足够时直接列出全部标签，不再折叠为查看更多", async () => {
		const tabs = Array.from({ length: 8 }, (_, index) => tab(index));
		const opened: string[] = [];
		const { host, unmount } = await mount(
			<SessionInfoCard
				{...CARD_PROPS}
				rpc={makeRpc()}
				tabs={tabs}
				activeTabId={tabs[1]!.id}
				onSelectTab={id => opened.push(id)}
			/>,
		);
		expect(host.querySelectorAll(".gui-session-info-item")).toHaveLength(8);
		expect(host.querySelector(".gui-session-info-fold") === null).toBe(true);
		expect(host.querySelectorAll('[aria-current="true"]')).toHaveLength(1);
		await act(async () => {
			host.querySelectorAll<HTMLButtonElement>(".gui-session-info-item")[3]!.click();
		});
		expect(opened).toEqual([tabs[3]!.id]);
		await unmount();
	});

	it("无打开标签时给出空态，并列出可用表面（尊重 rail 隐藏）", async () => {
		localStorage.setItem(SURFACE_HIDDEN_KEY, JSON.stringify(["git"]));
		const opened: string[] = [];
		const { host, unmount } = await mount(
			<SessionInfoCard {...CARD_PROPS} rpc={makeRpc()} onOpenSurface={id => opened.push(id)} />,
		);
		expect(host.querySelector(".gui-session-info-tabs-empty")?.textContent).toContain(t("general.sessionInfoNoTabs"));
		const labels = [...host.querySelectorAll(".gui-session-info-surface")].map(node => node.textContent);
		expect(labels).toContain(t("files"));
		expect(labels).not.toContain(t("git"));
		await act(async () => {
			host.querySelectorAll<HTMLButtonElement>(".gui-session-info-surface")[0]!.click();
		});
		expect(opened).toHaveLength(1);
		await unmount();
	});
});

describe("SessionInfoCard 连接器与插件", () => {
	it("连接器 section 列出服务器与状态，取消勾选写回窄化选择", async () => {
		let selected: string[] | null = null;
		const calls: RpcCall[] = [];
		const servers = [
			{ name: "fs", transport: "stdio", status: "connected" },
			{ name: "web", transport: "http", status: "disconnected" },
		];
		const rpc = makeRpc(
			{
				"connectors.list": () => ({ servers, selected }),
				"connectors.setSelected": params => {
					selected = (params.servers as string[] | null) ?? null;
					return { ok: true, appliedToLive: true };
				},
			},
			calls,
		);
		const opened: Array<string | undefined> = [];
		const { host, unmount } = await mount(
			<SessionInfoCard {...CARD_PROPS} rpc={rpc} onOpenSettings={section => opened.push(section)} />,
		);
		const rows = [...host.querySelectorAll(".gui-session-info-connectors .gui-connector-row")];
		expect(rows).toHaveLength(2);
		expect(rows.map(row => row.querySelector(".gui-connector-row-name")?.textContent)).toEqual(["fs", "web"]);
		expect(host.querySelector(".gui-connector-dot--connected") === null).toBe(false);
		expect(host.querySelector(".gui-connector-dot--disconnected") === null).toBe(false);
		// The dot's tooltip names the real health, not the configured state.
		expect(host.querySelector(".gui-connector-dot--connected")?.getAttribute("title")).toBe(
			t(CONNECTOR_STATUS_KEY.connected),
		);
		expect(host.querySelector(".gui-connector-dot--disconnected")?.getAttribute("title")).toBe(
			t(CONNECTOR_STATUS_KEY.disconnected),
		);
		const boxes = [...host.querySelectorAll<HTMLInputElement>(".gui-session-info-connectors input[type='checkbox']")];
		expect(boxes.map(box => box.checked)).toEqual([true, true]);

		await act(async () => boxes[0]!.click());
		await flush();
		const write = calls.find(call => call.method === "connectors.setSelected");
		expect(write?.params).toEqual({ sessionId: "session-1", servers: ["web"] });
		const after = [...host.querySelectorAll<HTMLInputElement>(".gui-session-info-connectors input[type='checkbox']")];
		expect(after.map(box => box.checked)).toEqual([false, true]);

		// The card's connector section is a disclosure: folding hides the rows but
		// keeps the header actions (manage / select all) reachable.
		const toggle = host.querySelector<HTMLButtonElement>(".gui-connector-panel-toggle")!;
		expect(toggle.getAttribute("aria-expanded")).toBe("true");
		await act(async () => toggle.click());
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
		expect(host.querySelectorAll(".gui-session-info-connectors .gui-connector-row")).toHaveLength(0);
		await act(async () => toggle.click());
		expect(host.querySelectorAll(".gui-session-info-connectors .gui-connector-row")).toHaveLength(2);

		// One connector surface: the settings entry rides the panel header instead
		// of a second "MCP servers" row under the list.
		expect(host.querySelector(".gui-session-info-manage-connectors") === null).toBe(true);
		const manage = [
			...host.querySelectorAll<HTMLButtonElement>(".gui-connector-panel-head .gui-connector-link"),
		].find(button => button.textContent === t("tools.connectorsManage"));
		expect(manage === undefined).toBe(false);
		await act(async () => manage!.click());
		// The connector page owns enablement and auth; MCP servers are a kind in
		// it, so the manage entry lands there rather than on a retired page.
		expect(opened).toEqual(["connectors"]);
		await unmount();
	});

	it("connector 行在 authRequired 时显示警告圆点与未登录文案", async () => {
		const rpc = makeRpc({
			"connectors.list": () => ({
				servers: [
					{ name: "connector:google-drive", transport: "http", status: "disconnected", authRequired: true },
				],
				selected: null,
			}),
		});
		const { host, unmount } = await mount(<SessionInfoCard {...CARD_PROPS} rpc={rpc} />);
		const dot = host.querySelector(".gui-connector-dot--warn");
		expect(dot === null).toBe(false);
		expect(dot?.getAttribute("title")).toBe(t("marketplace.pluginAuthUnauthenticated"));
		expect(dot?.getAttribute("aria-label")).toBe(t("marketplace.pluginAuthUnauthenticated"));
		await unmount();
	});

	it("插件 section 显示运行数，展开后列出运行/禁用状态", async () => {
		const rpc = makeRpc({
			"extensions.list": () =>
				withPluginSection({
					extensions: [
						{ id: "alpha", kind: "plugin-module", name: "alpha", displayName: "Alpha", state: "active" },
						{ id: "beta", kind: "plugin-module", name: "beta", displayName: "", state: "disabled" },
						{ id: "gamma", kind: "extension-module", name: "gamma", displayName: "", state: "active" },
						{ id: "theme", kind: "theme-pack", name: "theme", displayName: "", state: "active" },
					],
				}),
		});
		const { host, unmount } = await mount(<SessionInfoCard {...CARD_PROPS} rpc={rpc} />);
		const head = host.querySelector<HTMLButtonElement>(".gui-session-info-plugins-head")!;
		expect(head.textContent).toContain(t("general.sessionInfoPlugins"));
		// Two of the three plugin entries are active; the theme pack is not a plugin.
		expect(head.textContent).toContain("2/3");
		expect(head.getAttribute("aria-expanded")).toBe("false");
		const body = host.querySelector<HTMLElement>(".gui-session-info-plugins .gui-collapse")!;
		expect(body.getAttribute("aria-hidden")).toBe("true");

		await act(async () => head.click());
		expect(head.getAttribute("aria-expanded")).toBe("true");
		expect(body.getAttribute("aria-hidden")).toBe("false");
		const rows = [...host.querySelectorAll(".gui-session-info-plugin")].map(node => node.textContent);
		expect(rows).toHaveLength(3);
		expect(rows[0]).toContain("Alpha");
		expect(rows[0]).toContain(t("settings.extensionsStateRunning"));
		await unmount();
	});

	it("插件只有一个入口：分区头展开列表，不再有重复的状态条与浮层", async () => {
		const rpc = makeRpc({
			"extensions.list": () =>
				withPluginSection({
					extensions: [
						{ id: "alpha", kind: "plugin-module", name: "alpha", displayName: "Alpha", state: "active" },
						{ id: "beta", kind: "plugin-module", name: "beta", displayName: "", state: "disabled" },
					],
				}),
		});
		const { host, unmount } = await mount(<SessionInfoCard {...CARD_PROPS} rpc={rpc} />);
		expect(host.querySelector(".gui-session-info-plugin-status") === null).toBe(true);
		const head = host.querySelector<HTMLButtonElement>(".gui-session-info-plugins-head")!;
		expect(head === null).toBe(false);
		await act(async () => head.click());
		// The disclosure renders in place; nothing portals a second roster.
		expect(document.querySelector(".gui-ext-status-menu") === null).toBe(true);
		expect(host.querySelectorAll(".gui-session-info-plugin")).toHaveLength(2);
		await unmount();
	});

	it("全部插件停用时分区仍保留禁用读数", async () => {
		const rpc = makeRpc({
			"extensions.list": () =>
				withPluginSection({
					extensions: [{ id: "beta", kind: "plugin-module", name: "beta", displayName: "", state: "disabled" }],
				}),
		});
		const { host, unmount } = await mount(<SessionInfoCard {...CARD_PROPS} rpc={rpc} />);
		expect(host.querySelector(".gui-session-info-plugin-status") === null).toBe(true);
		expect(host.querySelector(".gui-session-info-plugins-head")?.textContent).toContain("0/1");
		expect(host.querySelector(".gui-session-info-plugin-state")?.textContent).toBe(
			t("settings.extensionsStateDisabled"),
		);
		await unmount();
	});

	it("没有任何插件时分区不渲染（无贡献组件时）", async () => {
		const rpc = makeRpc({
			"extensions.list": () => withPluginSection({ extensions: [] as Array<Record<string, unknown>> }),
		});
		const { host, unmount } = await mount(<SessionInfoCard {...CARD_PROPS} rpc={rpc} />);
		expect(host.querySelector(".gui-session-info-plugins-head") === null).toBe(true);
		expect(host.querySelector(".gui-session-info-plugin-status") === null).toBe(true);
		await unmount();
	});

	it("最后一个插件停用后分区计数随 extensions.changed 更新", async () => {
		let extensions: Array<Record<string, unknown>> = [
			{ id: "alpha", kind: "plugin-module", name: "alpha", displayName: "Alpha", state: "active" },
		];
		const listeners: Array<(event: { payload?: unknown }) => void> = [];
		const rpc = {
			request: async (method: string): Promise<unknown> =>
				method === "extensions.list"
					? withPluginSection({ extensions })
					: method.startsWith("models.list")
						? []
						: {},
			addEventListener: (listener: (event: { payload?: unknown }) => void) => {
				listeners.push(listener);
				return () => {};
			},
		} as unknown as RpcClient;
		const { host, unmount } = await mount(<SessionInfoCard {...CARD_PROPS} rpc={rpc} />);
		expect(host.querySelector(".gui-session-info-plugins-head")?.textContent).toContain("1/1");

		extensions = [{ id: "alpha", kind: "plugin-module", name: "alpha", displayName: "Alpha", state: "disabled" }];
		for (const listener of listeners) listener({ payload: { type: "extensions.changed" } });
		await flush();
		await flush();
		expect(host.querySelector(".gui-session-info-plugins-head")?.textContent).toContain("0/1");
		expect(host.querySelector(".gui-session-info-plugin-status") === null).toBe(true);
		await unmount();
	});
});

describe("SessionInfoCard 子代理与待办", () => {
	function progressPayload(
		id: string,
		agent: string,
		task: string,
		status: "running" | "completed",
		toolCount: number,
		cost = 0,
		durationMs = 0,
	): SubagentProgressPayload {
		return {
			index: 0,
			agent,
			task,
			progress: {
				index: 0,
				id,
				agent,
				status,
				task,
				recentTools: [],
				recentOutput: [],
				toolCount,
				requests: 0,
				tokens: 0,
				cost,
				durationMs,
			},
		};
	}

	it("列出运行中的子代理与进度条，已结束的折叠在计数后", async () => {
		const progress = new Map<string, SubagentProgressPayload>([
			["a", progressPayload("a", "explorer", "审查文件", "running", 2)],
			["b", progressPayload("b", "fixer", "修复缺陷", "completed", 5)],
		]);
		const opened: string[] = [];
		const { host, unmount } = await mount(
			<SessionInfoCard {...CARD_PROPS} rpc={makeRpc()} progress={progress} onOpenSurface={id => opened.push(id)} />,
		);
		const agents = host.querySelector<HTMLElement>(".gui-session-info-agents")!;
		expect(agents === null).toBe(false);
		expect(agents.textContent).toContain("explorer");
		expect(agents.textContent).toContain("审查文件");
		// The bar carries the shared progress fraction (2 tools → 2/4) and
		// announces the same value it paints.
		const bar = agents.querySelector<HTMLElement>(".gui-session-info-bar")!;
		expect(bar.getAttribute("role")).toBe("progressbar");
		expect(bar.getAttribute("aria-valuenow")).toBe("50");
		expect(bar.getAttribute("aria-label")).toBe("explorer");
		expect(bar.style.getPropertyValue("--progress-value")).toBe("0.5");
		expect(agents.textContent).toContain(t("general.ended"));
		expect(agents.textContent).toContain("1");
		// Ended rows mount behind the disclosure, not inline.
		const endedBody = agents.querySelector<HTMLElement>(".gui-collapse")!;
		expect(endedBody.getAttribute("aria-hidden")).toBe("true");

		await act(async () => {
			agents.querySelector<HTMLButtonElement>(".gui-session-info-agent--ended")!.click();
		});
		expect(endedBody.getAttribute("aria-hidden")).toBe("false");
		expect(host.querySelector(".gui-session-info-agents")!.textContent).toContain("fixer");
		await act(async () => {
			host.querySelectorAll<HTMLButtonElement>(".gui-session-info-agent")[0]!.click();
		});
		expect(opened).toEqual(["trajectory"]);
		await unmount();
	});

	it("等待审批的子代理排在最前，换告警图标并显示文案", async () => {
		const blockedFixer = progressPayload("b", "fixer", "修复缺陷", "running", 3);
		blockedFixer.progress.awaitingApproval = true;
		const blockedPlanner = progressPayload("c", "planner", "补计划", "running", 1);
		blockedPlanner.progress.awaitingApproval = true;
		const progress = new Map<string, SubagentProgressPayload>([
			["a", progressPayload("a", "explorer", "审查文件", "running", 2)],
			["b", blockedFixer],
			["c", blockedPlanner],
		]);
		const { host, unmount } = await mount(<SessionInfoCard {...CARD_PROPS} rpc={makeRpc()} progress={progress} />);
		const rows = [...host.querySelectorAll<HTMLElement>(".gui-session-info-agents > .gui-session-info-agent")];
		// Both blocked rows lead in wire order; the still-running row follows.
		expect(rows.map(row => row.querySelector(".gui-session-info-item-label")?.textContent)).toEqual([
			"fixer · 修复缺陷",
			"planner · 补计划",
			"explorer · 审查文件",
		]);
		expect(rows[0]!.classList.contains("gui-session-info-agent--blocked")).toBe(true);
		expect(rows[0]!.textContent).toContain(t("sessionInfo.awaitingApproval"));
		expect(rows[0]!.querySelector("use")?.getAttribute("href")).toBe("#oc-alert");
		// A parked agent has nothing to plot: the state text takes the track's place.
		expect(rows[0]!.querySelector(".gui-session-info-bar") === null).toBe(true);
		// The running row keeps the spinning loader and its bar.
		expect(rows[2]!.classList.contains("gui-session-info-agent--blocked")).toBe(false);
		expect(rows[2]!.querySelector("use")?.getAttribute("href")).toBe("#oc-loader-4");
		expect(rows[2]!.querySelector(".gui-session-info-bar") === null).toBe(false);
		await unmount();
	});

	it("已结束子代理显示耗时与成本", async () => {
		const progress = new Map<string, SubagentProgressPayload>([
			["c", progressPayload("c", "worker", "整理数据", "completed", 3, 0.42, 62_000)],
		]);
		const { host, unmount } = await mount(<SessionInfoCard {...CARD_PROPS} rpc={makeRpc()} progress={progress} />);
		await act(async () => {
			host.querySelector<HTMLButtonElement>(".gui-session-info-agent--ended")!.click();
		});
		const text = host.querySelector(".gui-session-info-agents")!.textContent ?? "";
		expect(text).toContain("1m02s");
		expect(text).toContain("$0.420");
		await unmount();
	});

	it("待办进行中显示当前任务与完成比，点行打开轨迹面；完成后 section 消失", async () => {
		const entries = (todoStatus: "in_progress" | "completed"): readonly SessionEntry[] =>
			[
				{
					type: "message",
					message: {
						role: "toolResult",
						toolName: "todo",
						isError: false,
						details: {
							phases: [
								{
									name: "阶段一",
									tasks: [
										{ content: "改代码", status: "completed" },
										{ content: "写测试", status: todoStatus },
									],
								},
							],
						},
					},
				},
			] as never;
		const opened: string[] = [];
		const view = await mount(
			<SessionInfoCard
				{...CARD_PROPS}
				rpc={makeRpc()}
				entries={entries("in_progress")}
				working={true}
				onOpenSurface={id => opened.push(id)}
			/>,
		);
		const section = view.host.querySelector<HTMLElement>(".gui-session-info-section")!;
		expect(section.textContent).toContain(t("general.todoProgress"));
		expect(section.textContent).toContain("写测试");
		expect(section.textContent).toContain("1/2");
		await act(async () => section.querySelector<HTMLButtonElement>(".gui-session-info-agent")!.click());
		expect(opened).toEqual(["trajectory"]);

		await view.rerender(
			<SessionInfoCard {...CARD_PROPS} rpc={makeRpc()} entries={entries("completed")} working={true} />,
		);
		expect(view.host.querySelector(".gui-session-info-section") === null).toBe(true);
		await view.unmount();
	});
});

/**
 * Mirrors app.tsx: keep the hook's latest state on the DOM.
 */
function VisibilityHost({ sessionId }: { sessionId: string | null }): ReactNode {
	const { open, toggle } = useSessionInfoCardVisibility({ sessionId });
	return (
		<>
			<span data-open={open ? "1" : "0"} />
			<button type="button" onClick={toggle}>
				toggle
			</button>
		</>
	);
}

function openState(host: HTMLElement): string | null {
	return host.querySelector("[data-open]")!.getAttribute("data-open");
}

describe("会话信息卡展开状态", () => {
	it("没有存储偏好时默认显示，手动切换后按会话持久化", async () => {
		const view = await mount(<VisibilityHost sessionId="session-1" />);
		expect(openState(view.host)).toBe("1");
		await act(async () => view.host.querySelector("button")!.click());
		expect(openState(view.host)).toBe("0");
		expect(localStorage.getItem("musepi-gui-session-info-session-1")).toBe("0");
		await view.unmount();

		// Remount = reopening the session: the manual choice survives. The panel's
		// state is not an input here, so opening it cannot overwrite this.
		const again = await mount(<VisibilityHost sessionId="session-1" />);
		expect(openState(again.host)).toBe("0");
		await again.unmount();
	});

	it("切换会话时读取该会话自己的偏好，而不是沿用上一个会话", async () => {
		const view = await mount(<VisibilityHost sessionId="session-a" />);
		await act(async () => view.host.querySelector("button")!.click());
		expect(openState(view.host)).toBe("0");

		// No stored preference for b: the default (open) applies.
		await view.rerender(<VisibilityHost sessionId="session-b" />);
		expect(openState(view.host)).toBe("1");

		// Back to a: its own stored choice returns.
		await view.rerender(<VisibilityHost sessionId="session-a" />);
		expect(openState(view.host)).toBe("0");
		await view.unmount();
	});
});

/**
 * Mirrors the chat scene's real boxes: every element answers the same row width,
 * so the seat decision reads a deterministic value.
 */
function mockLayout({ rowWidth }: { rowWidth: number }): void {
	vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
		return new DOMRect(0, 0, rowWidth, 600);
	});
}

describe("SessionInfoCard 座位", () => {
	it("停靠列不写浮卡几何，浮卡才写", async () => {
		const dock = await mount(<SessionInfoCard {...CARD_PROPS} rpc={makeRpc()} mode="dock" />);
		const dockEl = dock.host.querySelector<HTMLElement>(".gui-session-info")!;
		expect(dockEl.getAttribute("data-mode")).toBe("dock");
		expect(dockEl.classList.contains("gui-session-info--dock")).toBe(true);
		expect(dockEl.style.top).toBe("");
		expect(dockEl.style.maxHeight).toBe("");
		expect(dockEl.getAttribute("role")).toBe("region");
		expect(dockEl.getAttribute("aria-label")).toBe(t("sessionInfo.title"));
		await dock.unmount();

		const float = await mount(<SessionInfoCard {...CARD_PROPS} rpc={makeRpc()} top={154} />);
		const floatEl = float.host.querySelector<HTMLElement>(".gui-session-info")!;
		expect(floatEl.getAttribute("data-mode")).toBe("float");
		expect(floatEl.classList.contains("gui-session-info--float")).toBe(true);
		expect(floatEl.style.top).toBe("154px");
		// The cap also clears the composer: the composer floats over the
		// transcript and owns no flow space, so its measured height arrives as
		// `bottomInset` — otherwise a long card is painted under the input.
		expect(floatEl.style.maxHeight).toBe("calc(100% - 154px - 0px - 12px)");
		await float.unmount();
	});

	it("浮卡的封顶扣掉宿主传入的 composer 高度，停靠列不受影响", async () => {
		const float = await mount(<SessionInfoCard {...CARD_PROPS} rpc={makeRpc()} top={44} bottomInset={137} />);
		const floatEl = float.host.querySelector<HTMLElement>(".gui-session-info")!;
		expect(floatEl.style.maxHeight).toBe("calc(100% - 44px - 137px - 12px)");
		await float.unmount();

		// The dock is an in-flow column beside the chat: the composer is not
		// under it, so its box stays CSS-owned.
		const dock = await mount(<SessionInfoCard {...CARD_PROPS} rpc={makeRpc()} mode="dock" bottomInset={137} />);
		const dockEl = dock.host.querySelector<HTMLElement>(".gui-session-info")!;
		expect(dockEl.style.maxHeight).toBe("");
		expect(dockEl.style.top).toBe("");
		await dock.unmount();
	});
});

describe("会话信息卡层级与座位几何", () => {
	it("浮卡是会话列内的绝对定位层，停靠列脱离浮层", () => {
		// The generated width tokens live outside this directory; without them a
		// `calc()` reading `--gui-card-gutter` resolves to an empty operand.
		const style = document.createElement("style");
		style.textContent = [
			fs.readFileSync(
				path.resolve(import.meta.dir, "../../../packages/client-core/src/styles/generated/layout-tokens.css"),
				"utf8",
			),
			fs.readFileSync(path.resolve(import.meta.dir, "../src/styles/gui-chat.css"), "utf8"),
		].join("\n");
		document.head.appendChild(style);
		const host = document.createElement("div");
		host.innerHTML = `
			<div class="gui-transcript-wrap">
				<div class="gui-session-info gui-session-info--float"></div>
				<div class="gui-session-info gui-session-info--dock"></div>
			</div>`;
		document.body.appendChild(host);

		const float = getComputedStyle(host.querySelector<HTMLElement>(".gui-session-info--float")!);
		const dock = getComputedStyle(host.querySelector<HTMLElement>(".gui-session-info--dock")!);

		// Below the header tool cluster (30), menus and tooltips.
		expect(Number(float.zIndex)).toBe(3);
		expect(float.position).toBe("absolute");
		expect(float.right).toBe("12px");
		// The dock is an in-flow card, not an overlay: nothing to stack against.
		expect(dock.position).toBe("relative");
		expect(dock.width).toBe(`${SESSION_INFO_DOCK_WIDTH_PX}px`);
		// Content-sized in both themes: a stretched column painted a tall empty
		// card in dark mode. The seat wrapper already offsets below the header,
		// so the card keeps only the bottom gutter as its cap.
		expect(dock.alignSelf).toBe("flex-start");
		expect(dock.maxHeight).toBe("calc(100% - 8px)");
		// The shared card gutter, resolved: the dock sits in the same row rhythm
		// as the chat column and the right panel.
		expect(dock.marginLeft).toBe("8px");
		expect(dock.overflowY).toBe("auto");

		host.remove();
	});

	it("面板开合改走 GPU View Transition clip-path，不再对宽度做逐帧 CSS 过渡", () => {
		const css = fs.readFileSync(path.resolve(import.meta.dir, "../src/styles/gui-chat.css"), "utf8");
		const style = document.createElement("style");
		style.textContent = [
			fs.readFileSync(
				path.resolve(import.meta.dir, "../../../packages/client-core/src/styles/generated/layout-tokens.css"),
				"utf8",
			),
			css,
		].join("\n");
		document.head.appendChild(style);
		const host = document.createElement("div");
		host.innerHTML = `
			<aside class="gui-pane-right--inner"></aside>
			<aside class="gui-pane-right--inner gui-pane-right--inner--closed"></aside>`;
		document.body.appendChild(host);
		const [open, closed] = [...host.querySelectorAll<HTMLElement>(".gui-pane-right--inner")];

		// Layout commits once (no per-frame width CSS transition reflowing the
		// transcript); both open and close directions morph via GPU clip-path
		// View Transition snapshots instead.
		expect(/\bwidth\s+\d+ms/.test(getComputedStyle(open!).transition)).toBe(false);
		expect(/\bwidth\s+\d+ms/.test(getComputedStyle(closed!).transition)).toBe(false);
		expect(getComputedStyle(closed!).width).toBe("0px");
		expect(css).toContain("::view-transition-group(gui-right-panel-surface)");
		expect(css).toContain("gui-right-panel-clip-from-anchor");
		expect(css).toContain("gui-right-panel-clip-to-anchor");

		host.remove();
		style.remove();
	});
});

describe("sessionInfoSeat 三层宽度判定", () => {
	const base = {
		rowWidth: 1400,
		panelRowWidth: SESSION_INFO_PANEL_ROW_PX,
		panelOpen: false,
		open: true,
		focusMode: false,
		floatRequested: false,
	};

	it("未测量时不停靠：把「还不知道」当成够宽会挤出聊天列", () => {
		const seat = sessionInfoSeat({ ...base, rowWidth: null });
		expect(seat.dock).toBe(false);
		expect(seat.narrow).toBe(true);
		expect(seat.visible).toBe(false);
	});

	it("bot 会话里卡片不存在，而不是只是收起", () => {
		// 卡片的每个事实都关于代码工作区：分支、改动文件、diff。bot 会话是一段
		// 对话，没有工作区可报，给一个打开后为空的开关比不给更糟。
		const seat = sessionInfoSeat({ ...base, lane: "bot", floatRequested: true, open: true });
		expect(seat.visible).toBe(false);
		expect(seat.dock).toBe(false);
		expect(seat.float).toBe(false);
	});

	it("workbench 会话不受影响", () => {
		expect(sessionInfoSeat({ ...base, lane: "workbench" }).visible).toBe(true);
		// 没有 lane（更旧的调用方）保持原行为，而不是静默隐藏。
		expect(sessionInfoSeat(base).visible).toBe(true);
	});

	it("窄行不挤压 820px 固定阅读宽度：阈值减 1px 时概览优先收起", () => {
		expect(SESSION_INFO_DOCK_MIN_ROW_PX).toBeGreaterThanOrEqual(1232);
		const tight = sessionInfoSeat({ ...base, rowWidth: SESSION_INFO_DOCK_MIN_ROW_PX - 1 });
		expect(tight.roomy).toBe(false);
		expect(tight.dock).toBe(false);
		expect(tight.visible).toBe(false);
		expect(tight.narrow).toBe(true);
		const exact = sessionInfoSeat({ ...base, rowWidth: SESSION_INFO_DOCK_MIN_ROW_PX });
		expect(exact.roomy).toBe(true);
		expect(exact.dock).toBe(true);
		expect(exact.visible).toBe(true);
	});

	it("面板收起且行够宽：停靠列就是座位", () => {
		const seat = sessionInfoSeat(base);
		expect(seat.roomy).toBe(true);
		expect(seat.dock).toBe(true);
		expect(seat.visible).toBe(true);
		expect(seat.narrow).toBe(false);
	});

	it("面板打开且整行放得下两者：仍然停靠，不换座位", () => {
		const seat = sessionInfoSeat({
			...base,
			rowWidth: SESSION_INFO_DOCK_MIN_ROW_PX + SESSION_INFO_PANEL_ROW_PX,
			panelOpen: true,
		});
		expect(seat.roomyBesidePanel).toBe(true);
		expect(seat.dock).toBe(true);
		expect(seat.visible).toBe(true);
	});

	it("面板打开但放不下两者：折叠让位给面板，且不自动浮出", () => {
		const seat = sessionInfoSeat({
			...base,
			rowWidth: SESSION_INFO_DOCK_MIN_ROW_PX + SESSION_INFO_PANEL_ROW_PX - 1,
			panelOpen: true,
		});
		// Still roomy on its own, so the row is not narrow — the column simply
		// yields to the panel rather than switching seats.
		expect(seat.roomy).toBe(true);
		expect(seat.roomyBesidePanel).toBe(false);
		expect(seat.dock).toBe(false);
		expect(seat.float).toBe(false);
		expect(seat.visible).toBe(false);
	});

	it("面板最大化时不再占行宽，并排判定按收起面板算", () => {
		// A maximized panel floats over the chat column, so it spends no row width.
		const seat = sessionInfoSeat({ ...base, panelOpen: true, panelRowWidth: 0 });
		expect(seat.roomyBesidePanel).toBe(true);
		expect(seat.dock).toBe(true);
	});

	it("窄行只有显式展开才浮出；焦点模式两个座位都不给", () => {
		const narrow = { ...base, rowWidth: 600 };
		expect(sessionInfoSeat(narrow).float).toBe(false);
		const revealedInput = { ...narrow, floatRequested: true };
		const revealed = sessionInfoSeat(revealedInput);
		expect(revealed.narrow).toBe(true);
		expect(revealed.float).toBe(true);
		expect(revealed.visible).toBe(true);
		expect(sessionInfoSeat({ ...revealedInput, focusMode: true }).visible).toBe(false);
		expect(sessionInfoSeat({ ...base, open: false }).visible).toBe(false);
	});
});

describe("ChatView 会话信息卡座位", () => {
	function chatStore(): GuiSessionStore {
		return new GuiSessionStore("session-1", { entries: [], cursor: 0 } as never, "C:/workspace");
	}

	function renderChat(opts: {
		sessionInfoOpen: boolean;
		rightPanelOpen: boolean;
		onToggleSessionInfo?: () => void;
		rpc?: RpcClient;
	}): ReactNode {
		return (
			<ChatView
				store={chatStore()}
				rpc={opts.rpc ?? makeRpc({ "git.numstat": () => ({ files: [] }) })}
				onSend={() => {}}
				onStop={() => {}}
				onDecideApproval={() => {}}
				busy={false}
				project="C:/workspace"
				onProject={() => {}}
				onSubmitNewSession={() => {}}
				rightPanelOpen={opts.rightPanelOpen}
				terminalOpen={false}
				focusMode={false}
				onToggleFocus={() => {}}
				sessionTitle="修复会话信息卡"
				sessionInfoOpen={opts.sessionInfoOpen}
				onToggleSessionInfo={opts.onToggleSessionInfo}
			/>
		);
	}

	it("面板收起：宽行下渲染独立停靠列，位于会话列与右面板/rail 之间", async () => {
		mockLayout({ rowWidth: 1400 });
		const view = await mount(renderChat({ sessionInfoOpen: true, rightPanelOpen: false }));
		const column = view.host.querySelector<HTMLElement>(".gui-chat-column")!;
		const card = view.host.querySelector<HTMLElement>(".gui-session-info--dock");
		expect(card === null).toBe(false);
		// Outside the chat column: a dock must never overlay the transcript.
		expect(card!.closest(".gui-chat-column") === null).toBe(true);
		expect(column.compareDocumentPosition(card!) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
		const rail = view.host.querySelector<HTMLElement>(".gui-right-rail")!;
		expect(card!.compareDocumentPosition(rail) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
		expect(view.host.querySelector(".gui-session-info--float") === null).toBe(true);
		await view.unmount();
	});

	it("面板展开且整行放得下两者：信息卡留在原位，与聊天列、面板并排", async () => {
		// 1700 leaves the dock (288 + gutters), the rail, the open panel
		// (288 + gutters), and the full 820px centered column (+ gutters).
		mockLayout({ rowWidth: 1700 });
		const view = await mount(renderChat({ sessionInfoOpen: true, rightPanelOpen: true }));
		const card = view.host.querySelector<HTMLElement>(".gui-session-info--dock");
		expect(card === null).toBe(false);
		// It stays a column between the chat and the panel, never an overlay.
		expect(card!.closest(".gui-chat-column") === null).toBe(true);
		const rail = view.host.querySelector<HTMLElement>(".gui-right-rail")!;
		expect(card!.compareDocumentPosition(rail) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
		expect(view.host.querySelector(".gui-session-info--float") === null).toBe(true);
		await view.unmount();
	});

	it("面板展开但整行放不下两者：停靠列折叠让位，不自动浮出", async () => {
		// 1400 fits the dock beside the full 820px chat column, not the open panel as well.
		mockLayout({ rowWidth: 1400 });
		const view = await mount(
			renderChat({ sessionInfoOpen: true, rightPanelOpen: true, onToggleSessionInfo: () => {} }),
		);
		await act(async () => Bun.sleep(220));
		expect(view.host.querySelector(".gui-session-info--dock") === null).toBe(true);
		expect(view.host.querySelector(".gui-session-info--float") === null).toBe(true);
		const toggle = view.host.querySelector<HTMLButtonElement>(".gui-chat-info-toggle")!;
		expect(toggle.getAttribute("aria-pressed")).toBe("false");

		await act(async () => toggle.click());
		const float = view.host.querySelector<HTMLElement>(".gui-session-info--float");
		expect(float === null).toBe(false);
		expect(float!.closest(".gui-chat-column") === null).toBe(false);
		expect(toggle.getAttribute("aria-pressed")).toBe("true");
		await view.unmount();
	});

	it("面板收起但行太窄：浮卡等显式开关，不自动遮挡会话", async () => {
		mockLayout({ rowWidth: 600 });
		let toggles = 0;
		const view = await mount(
			renderChat({ sessionInfoOpen: true, rightPanelOpen: false, onToggleSessionInfo: () => toggles++ }),
		);
		// The pre-measurement dock unmounts through its exit window once the row
		// measures narrow. A narrow row's float seat stays closed until the user
		// asks for it — auto-showing there would cover the transcript the card
		// summarizes.
		await waitFor(() => view.host.querySelector(".gui-session-info--dock") === null);
		expect(view.host.querySelector(".gui-session-info--float") === null).toBe(true);
		const toggle = view.host.querySelector<HTMLButtonElement>(".gui-chat-info-toggle")!;
		expect(toggle.getAttribute("aria-pressed")).toBe("false");
		expect(toggle.getAttribute("title")).toBe(t("general.sessionInfoShow"));

		await act(async () => toggle.click());
		const float = view.host.querySelector<HTMLElement>(".gui-session-info--float");
		expect(float === null).toBe(false);
		expect(float!.closest(".gui-chat-column") === null).toBe(false);
		expect(toggle.getAttribute("aria-pressed")).toBe("true");
		// The first click only reveals the suppressed seat; no preference write.
		expect(toggles).toBe(0);

		// The second click closes it and records the preference through the parent.
		await act(async () => toggle.click());
		expect(toggles).toBe(1);
		expect(view.host.querySelector(".gui-session-info--float")?.classList.contains("gui-session-info--closing")).toBe(
			true,
		);
		await act(async () => Bun.sleep(260));
		await waitFor(() => view.host.querySelector(".gui-session-info--float") === null);
		await view.unmount();
	});

	it("浮卡像其他浮层一样点外部或按 Esc 收起，且不动每会话偏好", async () => {
		mockLayout({ rowWidth: 600 });
		let toggles = 0;
		const view = await mount(
			renderChat({ sessionInfoOpen: true, rightPanelOpen: false, onToggleSessionInfo: () => toggles++ }),
		);
		await waitFor(() => view.host.querySelector(".gui-session-info--dock") === null);
		const toggle = view.host.querySelector<HTMLButtonElement>(".gui-chat-info-toggle")!;
		await act(async () => toggle.click());
		expect(view.host.querySelector(".gui-session-info--float") === null).toBe(false);

		// A press inside the card is the card's own business.
		await act(async () => {
			view.host
				.querySelector<HTMLElement>(".gui-session-info--float")!
				.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
		});
		expect(view.host.querySelector(".gui-session-info--float") === null).toBe(false);

		// A press anywhere else dismisses the reveal only: the stored preference
		// still says open, so the header toggle keeps reading "show".
		await act(async () => {
			document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
		});
		await act(async () => Bun.sleep(240));
		await waitFor(() => view.host.querySelector(".gui-session-info--float") === null);
		expect(toggles).toBe(0);
		expect(toggle.getAttribute("aria-pressed")).toBe("false");

		// Escape does the same, and claims the key so it cannot also stop a turn.
		await act(async () => toggle.click());
		expect(view.host.querySelector(".gui-session-info--float") === null).toBe(false);
		const escapeKey = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
		await act(async () => {
			document.dispatchEvent(escapeKey);
		});
		expect(escapeKey.defaultPrevented).toBe(true);
		await act(async () => Bun.sleep(240));
		await waitFor(() => view.host.querySelector(".gui-session-info--float") === null);
		expect(toggles).toBe(0);

		// Moving keyboard focus outside the card also dismisses the reveal.
		await act(async () => toggle.click());
		expect(view.host.querySelector(".gui-session-info--float") === null).toBe(false);
		const outsideFocus = document.createElement("button");
		document.body.appendChild(outsideFocus);
		await act(async () => {
			outsideFocus.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
		});
		await act(async () => Bun.sleep(240));
		await waitFor(() => view.host.querySelector(".gui-session-info--float") === null);
		outsideFocus.remove();
		expect(toggles).toBe(0);
		await view.unmount();
	});

	it("头部按钮切换座位，收起时不渲染任何座位", async () => {
		mockLayout({ rowWidth: 1400 });
		let toggles = 0;
		const shown = await mount(
			renderChat({ sessionInfoOpen: true, rightPanelOpen: false, onToggleSessionInfo: () => toggles++ }),
		);
		const button = shown.host.querySelector<HTMLButtonElement>(".gui-chat-info-toggle")!;
		expect(button === null).toBe(false);
		expect(button.getAttribute("aria-pressed")).toBe("true");
		expect(button.getAttribute("title")).toBe(t("general.sessionInfoHide"));
		expect(shown.host.querySelector(".gui-session-info") === null).toBe(false);
		await act(async () => button.click());
		expect(toggles).toBe(1);
		await shown.unmount();

		const hidden = await mount(
			renderChat({ sessionInfoOpen: false, rightPanelOpen: false, onToggleSessionInfo: () => {} }),
		);
		expect(hidden.host.querySelector(".gui-session-info") === null).toBe(true);
		expect(hidden.host.querySelector(".gui-chat-info-toggle")?.getAttribute("aria-pressed")).toBe("false");
		expect(hidden.host.querySelector(".gui-chat-info-toggle")?.getAttribute("title")).toBe(
			t("general.sessionInfoShow"),
		);
		await hidden.unmount();
	});

	it("连接器与插件入口只留在信息卡：输入框与旧状态卡不再有第二套", async () => {
		mockLayout({ rowWidth: 1400 });
		const rpc = makeRpc({
			"git.numstat": () => ({ files: [] }),
			"connectors.list": () => ({
				servers: [{ name: "fs", transport: "stdio", status: "connected" }],
				selected: null,
			}),
			"extensions.list": () =>
				withPluginSection({
					extensions: [
						{ id: "alpha", kind: "plugin-module", name: "alpha", displayName: "Alpha", state: "active" },
					],
				}),
		});
		const view = await mount(renderChat({ sessionInfoOpen: true, rightPanelOpen: false, rpc }));
		const card = view.host.querySelector<HTMLElement>(".gui-session-info--dock")!;
		expect(card.querySelector(".gui-connector-panel") === null).toBe(false);
		expect(card.querySelector(".gui-session-info-plugins") === null).toBe(false);
		// One picker in the whole scene: the composer's chip and the retired
		// status-card stack are gone.
		expect(view.host.querySelectorAll(".gui-connector-panel")).toHaveLength(1);
		expect(view.host.querySelector(".gui-connector-chip") === null).toBe(true);
		// Each concern has exactly one entry: the connector settings link lives in
		// the picker header, and plugins are the section's own disclosure — no
		// second status strip, popup menu, or "MCP servers" row.
		expect(view.host.querySelector(".gui-session-info-manage-connectors") === null).toBe(true);
		expect(view.host.querySelector(".gui-session-info-plugin-status") === null).toBe(true);
		expect(view.host.querySelector(".gui-ext-status-menu") === null).toBe(true);
		expect(view.host.querySelector(".gui-status-cards") === null).toBe(true);
		await view.unmount();
	});
});
