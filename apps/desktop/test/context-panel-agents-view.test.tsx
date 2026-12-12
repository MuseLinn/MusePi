import "./happy-dom-shim"; // MUST be first: component modules define DOM classes at evaluation time.
import { describe, expect, it } from "bun:test";
import type { GuiSessionState } from "@musepi/client-core/src/lib/session-store";
import type { UsePanelTabsResult } from "@musepi/client-core/src/lib/use-panel-tabs";
import { ContextPanel } from "@musepi/client-ui-panel/src/client/ContextPanel";
import type { AgentSnapshot } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";

// 面板级 tab 状态替身（tab-primary 接线后 ContextPanel 从 panelTabs 派生 view，
// 不再收 view prop）：agents 视图只有在 agents tab 处于激活时才可达，所以替身
// 必须带上一个激活的 agents tab —— 空的 tabs 会渲染成零 tab 空态导航页。
const agentsPanelTabs: UsePanelTabsResult = {
	tabs: [
		{
			id: "agents::",
			surface: "agents",
			target: null,
			label: "Agents",
			readOnly: false,
			touchedAt: 1,
			dedupeKey: null,
			dirty: false,
			column: 0,
		},
	],
	activeId: "agents::",
	split: false,
	columnActive: ["agents::", null],
	open: () => {},
	close: () => {},
	closeMany: () => {},
	duplicate: () => {},
	activate: () => {},
	reorder: () => {},
	moveToColumn: () => {},
	setSplit: () => {},
	setDirty: () => {},
};

// 右面板 agents 视图的挂载契约:swarm 子 agent 的详情层必须渲染在面板内部(不是独立
// 浮层),且关着也保持挂载 —— 进出动效由 .gui-agent-dock--open 驱动,条件挂载会
// 让关闭没有过渡。客户端渲染而非 renderToString:面板常驻的拖拽盾牌是 portal,
// 服务端渲染器不支持。

const rpc = {
	request: async () => null,
	// Client rendering runs effects: plugin surfaces subscribe to broadcasts.
	addEventListener: () => () => {},
} as unknown as RpcClient;

function snapshot(agents: readonly AgentSnapshot[]): GuiSessionState {
	return {
		sessionId: "s1",
		entries: [],
		state: { cwd: "C:/workspace" } as unknown as GuiSessionState["state"],
		streaming: false,
		activeTools: new Map(),
		working: false,
		cursor: 0,
		agents,
		progress: new Map(),
		lifecycle: new Map(),
		unviewedCompleted: [],
		approvals: [],
		recap: null,
		roundDurations: new Map(),
	};
}

const scout: AgentSnapshot = {
	id: "a1",
	displayName: "ListExtensionDirs",
	agentName: "scout",
	kind: "sub",
	status: "running",
	hasSessionFile: false,
	createdAt: 1,
	lastActivity: 2,
};

function render(agents: readonly AgentSnapshot[], agentId: string | null): string {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	act(() => {
		root.render(
			<ContextPanel
				snap={snapshot(agents)}
				rpc={rpc}
				onViewChange={() => {}}
				panelTabs={agentsPanelTabs}
				agentId={agentId}
				onAgentSelect={() => {}}
			/>,
		);
	});
	const html = host.innerHTML;
	act(() => root.unmount());
	host.remove();
	return html;
}

describe("ContextPanel agents 视图", () => {
	it("渲染 roster,详情层始终在面板内部挂载", () => {
		const html = render([scout], null);
		expect(html).toContain("ag-row");
		expect(html).toContain("gui-agent-dock");
		// 行名是实例，类型只做标签：同一定义的多个 spawn 不能都显示成 scout。
		expect(html).toContain("ListExtensionDirs");
		expect(html).toContain(">scout<");
		// 未选中 = 关闭态(仍挂载,z 层与 panel 同栈)。
		expect(html).not.toContain("gui-agent-dock--open");
		expect(html.indexOf("gui-pane-right")).toBeLessThan(html.indexOf("gui-agent-dock"));
	});

	it("选中子 agent 时详情层打开", () => {
		const html = render([scout], scout.id);
		expect(html).toContain("gui-agent-dock--open");
		expect(html).toContain("ag-drawer");
	});

	it("无子 agent 时给出空态而不是空白视图", () => {
		const html = render([], null);
		expect(html).toContain("gui-pane-tab-empty-title");
	});
});
