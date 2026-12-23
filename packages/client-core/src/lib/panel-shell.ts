/**
 * The panel-shell contract: everything the right-panel shell (ContextPanel)
 * receives from its host (ChatView). Extracted from ContextPanel so the
 * slot props type (`panelShell` channel) and the chat surface can depend on
 * it without importing the panel implementation.
 */
import type { BotIdentity } from "@musepi/pi-coding-agent/bots/store";
import type { PdfQuoteAnchor } from "@musepi/pi-wire";
import type { ReactNode } from "react";
import type { ToolRenderHost } from "../tool-render/types";
import type { RoomSettingsValue } from "./room-settings";
import type { RpcClient } from "./rpc";
import type { GuiSessionState } from "./session-store";
import type { SlotComponent } from "./slot-registry";
import type { UsePanelTabsResult } from "./use-panel-tabs";

/** Props of the desktop bot-manage pane, mirrored structurally so the shell
 *  contract can inject its renderer without depending on the pane's home
 *  package (the pane itself joins ui-agents with the computer cluster). */
export interface BotManagePaneProps {
	rpc: RpcClient;
	bot: BotIdentity;
	sessionId?: string;
	computerEnabled?: boolean;
	activeTools?: ReadonlyMap<string, { toolCallId: string; toolName: string; partialResult?: unknown }>;
	approvalWaiting?: boolean;
	tabRequest?: { tab: "details" | "activity" | "channels" | "library"; nonce: number } | null;
	onComputerChanged?(enabled: boolean): void;
	onSaved?(next: BotIdentity): void;
	onOpenKnowledge?(): void;
	onOpenSession?(sessionId: string): void;
	onJumpToTurn?(sessionId: string, entryId: string): void;
	onOpenFileInPanel?(path: string): void;
}

export interface PanelShellProps {
	/** 无会话时的目录（欢迎页右栏）：会话内仍以 `snap.state.cwd` 为准。 */
	cwd?: string;
	/** 活动会话标题（app 的 activeSessionLabel）。Agent 身份头不能从
	 *  `snap.state.sessionName` 读取——该字段只在 collab 的 state 里出现，
	 *  daemon 快照没有它，读出来只会是「未命名会话」。 */
	sessionTitle?: string | null;
	/** The room this conversation belongs to, when it is a group: its settings
	 *  pane opens from here, because the room's own facts (notice, answering
	 *  rule, shared list) are what a person looks for while reading it. */
	room?: RoomSettingsValue | null;
	/** Called after the room pane writes, so the chat's own copy keeps up
	 *  without waiting for the next poll. */
	onRoomSaved?(next: RoomSettingsValue): void;
	/** The bot whose own chat this room was entered from, when the entry
	 *  carries one (DM button / message marker in that bot's chat, or the
	 *  bot lane this surface was showing). A DM room's stored name was
	 *  written from its initiator's side, so the detail title flips to the
	 *  viewer's side. Absent = no context (cold restore, search entry):
	 *  the title falls back to the neutral member-name join. */
	selfBotId?: string;
	/** Open a bot's own conversation (room member rows in the detail pane).
	 *  Absent = member rows stay inert. */
	onOpenBotChat?(botId: string): void;
	/** The bot this conversation belongs to, when it is a bot chat.
	 *  `undefined` means this is not a bot session; a value (possibly
	 *  null while `bot.get` is in flight) means the identity pane should
	 *  open here instead of the coding-session inspector. */
	bot?: BotIdentity | null;
	/** Called after the settings dialog behind this pane writes, so the
	 *  chat's own copy of the identity keeps up without waiting for a poll. */
	onBotSaved?(next: BotIdentity): void;
	/** Materialized snapshot, passed down from ChatView's own store
	 *  subscription (a second useStore here double-subscribed the same
	 *  store for four fields — every notify ran two listeners). */
	snap: GuiSessionState | null;
	rpc: RpcClient;
	/** Optional extra class (inner-panel styling). */
	className?: string;
	/** Width-collapse state: `false` folds the panel to a 0px sliver
	 *  (ChatView keeps it mounted so the width animates on toggle). */
	open?: boolean;
	/** External reveal request (artifact cards / transcript paths):
	 *  switches to the files tab and previews the path. */
	openRequest?: {
		path: string;
		nonce: number;
		pdf?: PdfQuoteAnchor;
		imageAnnotationId?: string;
		quote?: string;
		line?: number;
		column?: number;
		pin?: boolean;
	} | null;
	/** External browser reveal (chat link click / agent browser.open):
	 *  switches to the browser tool and navigates the active tab. */
	browserOpenRequest?: { url: string; nonce: number } | null;
	/** Hand the agent-controlled tab to the user: the managed browser stops and
	 *  refuses agent commands on it, and the turn keeps running. The payload
	 *  names the tab so plugins can react without re-deriving it. */
	onBrowserTakeover?(info: { tabId: string; url: string; title: string }): void;
	/** Extension panel-tab slots (panel.tab.*); nav items live in the
	 *  RightRail — the panel only renders their content. */
	extTabs?: SlotComponent[];
	/** 当前已累积的历史窗口，与对话共用同一分页数据。 */
	overviewEntries?: readonly unknown[] | null;
	/** 下一页历史正在加载。 */
	overviewLoading?: boolean;
	/** 更早历史不可达或加载失败——轨迹面板据此显示降级提示。 */
	overviewError?: boolean;
	/** 轨迹面板挂载或重试时只请求下一页。 */
	onLoadOlderHistory?(): void;
	/** Active view — DERIVED from the active panel tab inside this component
	 *  (tab-primary, docs §3.3.2): the panel body switches on the active
	 *  tab's surface, so a view/tab disagreement is unrepresentable.
	 *  onViewChange remains the navigation request channel (effects here
	 *  reveal files/browser; the rail and shortcuts land via ChatView). */
	onViewChange(view: string | null): void;
	/** Panel-level tab state (tab-primary model, docs §3.3.2): the strip at
	 *  the top of the panel hosts every open surface; the rail launches tabs. */
	panelTabs: UsePanelTabsResult;
	/** Expand a folded panel. The agent-activity reveal needs it (and only
	 *  it): the rail and ⌘-shortcut paths expand for the same reason. */
	onExpandPanel?(): void;
	/** Fold the panel when its last tab closes. An empty panel is a surface
	 *  with nothing to show, and leaving it open keeps a 450px column of blank
	 *  chrome beside the chat. */
	onCollapsePanel?(): void;
	/** Selected swarm subagent (swarm-card member row / roster row): its
	 *  trajectory detail docks over the pane as a layer — same panel, not a
	 *  second navigation surface. */
	agentId: string | null;
	onAgentSelect(id: string | null): void;
	/** Open a session as the main chat surface (sub-session rows in the
	 *  agents hub switch the whole view, same as clicking the sidebar row). */
	onOpenSession?(id: string): void;
	/** Start a new session carrying the given text (notes todo send).
	 *  The transcript/file selection toolbars no longer offer this. */
	onNewSession?(text: string): void;
	/** Drill-down host for the docked detail (a nested task card opens
	 *  another subagent's transcript in place). */
	agentHost?: ToolRenderHost;
	/** Jump the transcript to an entry id (trajectory rows; provided by
	 *  ChatView — absent = trajectory rows render without jump action). */
	onJumpToEntry?(entryId: string): void;
	/** Layer-2 分支树(轨迹 Tree 模式):当前叶 + 活动路径 + 分支/fork 动作。 */
	leafId?: string | null;
	activePathIds?: ReadonlySet<string>;
	/** 激活路径过滤后的条目;null = 拓扑不可信,时间线回退全量。 */
	pathEntries?: readonly unknown[] | null;
	onBranchTo?(id: string): void;
	/** branchAt 纯切换(非 user 节点):leaf 落节点、不回填草稿——与
	 *  TrajectoryView 树行按 kind 分派的切换操作对应。 */
	onSwitchTo?(id: string): void;
	onForkAt?(id: string): void;
	/** modes.list catalog. Carried by the panel-shell payload; the panel itself
	 *  renders no mode row (the chat header owns the session's mode). */
	modeCatalog?: readonly unknown[] | null;
	/** `knowledge` show request (the agent opened a plan for the user): the
	 *  project-knowledge surface consumes it to open that plan once its list
	 *  has loaded. Nonce-bumped by ChatView so a repeat re-opens. */
	planShowRequest?: { directory: string; id: string; title: string; nonce: number } | null;
	/** `knowledge` show on a note: expand that note in the notes list (same
	 *  nonce contract as `planShowRequest`). */
	noteShowRequest?: { directory: string; id: string; title: string; nonce: number } | null;
	/** Turn-review request from a turn-files card click: select this file. */
	reviewRequest?: { path: string; nonce: number } | null;
	/** Open the settings surface at a section — the agent info tab's memory
	 *  entrance uses it (`memory`). */
	onOpenSettings?(section?: string): void;
	/** The agent info tab's model list carries the same add-a-provider action
	 *  the composer menu has. */
	onAddProvider?(): void;
	/** Desktop bot-manage pane renderer injected by the host shell (the pane
	 *  still lives with the computer cluster on desktop). Absent renders
	 *  the unavailable-identity state. */
	renderBotManagePane?(props: BotManagePaneProps): ReactNode;
	/** Nonce-bumped request to switch the BotManagePane active tab (e.g. to "activity"). */
	botManageTabRequest?: BotManagePaneProps["tabRequest"];
	/** Jump to a specific message inside a bot conversation (current or archived part). */
	onJumpToSessionEntry?(sessionId: string, entryId: string): void;
	/** Open a file path inside the right-side Files panel. */
	onOpenFileInPanel?(path: string): void;
	/** Desktop composer renderer forwarded to side-session surfaces. Typed
	 *  loosely on purpose: the concrete props type lives in ui-composer,
	 *  which client-core cannot depend on (cycle). */
	renderComposer?(props: any): ReactNode;
	/** Optional renderer for a named MCP App tab (`mcp-app:<server>/<tool>`). */
	renderMcpAppPanel?(appKey: string): ReactNode;
}
