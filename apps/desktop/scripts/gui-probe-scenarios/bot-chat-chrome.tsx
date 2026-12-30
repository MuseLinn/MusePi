import { t } from "@musepi/client-core";
import type { RpcClient } from "@musepi/client-core";
import type { PanelTab } from "@musepi/client-core/src/lib/panel-tabs";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import type { UsePanelTabsResult } from "@musepi/client-core/src/lib/use-panel-tabs";
import { BotManagePane } from "@musepi/client-ui-agents/src/client/BotManagePane";
import { ChatView } from "@musepi/client-ui-conversation/src/client/ChatView";
import { ContextPanel } from "@musepi/client-ui-panel/src/client/ContextPanel";
import type { SessionEntry } from "@musepi/pi-wire";
/**
 * A bot's chat, on the bot lane: the island names the bot and the right panel
 * describes THAT identity.
 *
 * This is the 0.8.0 regression seen from the two surfaces that showed it. The
 * chain is short and every link is required:
 *
 *  1. `agentRole.ownerId` reaches the chat (the GUI used to drop it, so the
 *     lane was known and the ADDRESS was not);
 *  2. the island therefore reads the bot lane and shows the bot's name;
 *  3. the right panel opens the bot's manage pane instead of the workbench
 *     inspector.
 *
 * Rendering both with the real stylesheets is what makes this evidence rather
 * than a markup assertion: the pane has to actually be the visible body, not
 * merely mounted somewhere in the tree.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

const BOT = { id: "kimi", name: "Kimi" };

const entries = [
	{
		type: "message",
		id: "user-1",
		parentId: null,
		timestamp: "2026-01-01T00:00:00.000Z",
		message: { role: "user", timestamp: 1, content: "整理这周的发布说明" },
	},
	{
		type: "message",
		id: "assistant-1",
		parentId: "user-1",
		timestamp: "2026-01-01T00:00:01.000Z",
		message: {
			role: "assistant",
			timestamp: 2,
			content: [{ type: "text", text: "已经按模块分组，缺的两条我补上了。" }],
		},
	},
] as unknown as SessionEntry[];

/** The daemon's answers for a bot chat: the lane row, the identity, settings. */
function botRpc(): RpcClient {
	return {
		request: async (method: string) => {
			if (method.startsWith("models.list")) return [];
			if (method === "session.list") {
				return [{ id: "session-1", agentRole: { id: "bot", name: BOT.name, ownerId: BOT.id } }];
			}
			if (method === "bot.get") return BOT;
			if (method === "settings.get") return {};
			if (method === "git.status") return { error: "not a repository" };
			return {};
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
}

const store = new GuiSessionStore("session-1", { entries, cursor: 0 }, "C:/bots/kimi");

const agentTab: PanelTab = {
	id: "session.agent::session-1",
	surface: "session.agent",
	target: "session-1",
	label: "Agent",
	readOnly: false,
	touchedAt: 1,
	dedupeKey: "session-1",
	dirty: false,
	preview: false,
	column: 0,
};

const panelTabs: UsePanelTabsResult = {
	tabs: [agentTab],
	activeId: agentTab.id,
	split: false,
	columnActive: [agentTab.id, null],
	open: () => {},
	close: () => {},
	closeMany: () => {},
	duplicate: () => {},
	activate: () => {},
	reorder: () => {},
	moveToColumn: () => {},
	setSplit: () => {},
	setSplitRatio: () => {},
	setDirty: () => {},
};

const chat = (
	<div style={{ width: 900, height: 640, display: "flex", background: "var(--color-background)" } as CSSProperties}>
		<ChatView
			store={store}
			rpc={botRpc()}
			onSend={() => {}}
			onStop={() => {}}
			onDecideApproval={() => {}}
			busy={false}
			project="C:/bots/kimi"
			onProject={() => {}}
			onSubmitNewSession={() => {}}
			rightPanelOpen
			terminalOpen={false}
			focusMode={false}
			onToggleFocus={() => {}}
			sessionInfoOpen
			onToggleSessionInfo={() => {}}
		/>
	</div>
);

const panel = (
	<div style={{ width: 420, height: 640, display: "flex" } as CSSProperties}>
		<ContextPanel
			snap={store.getSnapshot()}
			rpc={botRpc()}
			bot={BOT}
			onBotSaved={() => {}}
			renderBotManagePane={props => <BotManagePane {...props} />}
			open
			onViewChange={() => {}}
			panelTabs={panelTabs}
			agentId={null}
			onAgentSelect={() => {}}
			sessionTitle={BOT.name}
		/>
	</div>
);

export default {
	"bot-chat-island": {
		preset: "desktop",
		capture: ".gui-agent-island",
		async render(root: HTMLElement) {
			await mount(chat, root);
			// The role and identity reads are effects; let them land.
			await new Promise(resolve => setTimeout(resolve, 400));
		},
		measure(body: ParentNode) {
			const island = body.querySelector<HTMLElement>(".gui-agent-island");
			return {
				elements: { island: readElement(island) },
				role: island?.dataset.agentRole ?? null,
				status: island?.dataset.agentStatus ?? null,
				name: island?.querySelector(".gui-agent-island-name")?.textContent ?? null,
				// The workbench tag would mean the role never arrived.
				tag: island?.querySelector(".gui-agent-role-tag")?.textContent ?? null,
			};
		},
		expect: {
			role: "bot",
			name: BOT.name,
			// The lane tag resolves from the bot role, not the workbench lane.
			tag: t("general.agentRoleBot"),
		},
	},
	"bot-chat-right-panel": {
		preset: "desktop",
		capture: ".gui-pane-right",
		async render(root: HTMLElement) {
			await mount(panel, root);
			await new Promise(resolve => setTimeout(resolve, 400));
		},
		measure(body: ParentNode) {
			const panelRoot = body.querySelector<HTMLElement>(".gui-pane-right") ?? body;
			const manage = panelRoot.querySelector<HTMLElement>("[data-bot-manage]");
			// ScrollFloatingHeader portals the identity head into AgentInfoScrollFrame's
			// header host above the scroller, so query it inside `.gui-pane-right`.
			const head = panelRoot.querySelector<HTMLElement>(".gui-bot-manage-head");
			return {
				elements: { manage: readElement(manage), head: readElement(head) },
				// The pane's own marker: its id, so a stale identity is visible.
				managed: manage?.dataset.botManage ?? null,
				headRole: head?.dataset.agentRole ?? null,
				headName: head?.querySelector(".gui-agent-info-name")?.textContent ?? null,
			};
		},
		expect: {
			// The right pane is THIS bot's manage surface, not the workbench
			// inspector (which carries no `data-bot-manage` at all).
			managed: BOT.id,
			headRole: "bot",
			headName: BOT.name,
		},
	},
} satisfies Record<string, GuiScenario>;
