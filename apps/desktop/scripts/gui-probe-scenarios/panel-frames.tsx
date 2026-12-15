/**
 * Panel outer-frame audit (#W344): computed frame styles of the three
 * workspace surfaces that share the L1 card recipe —
 * the contributed Bot pane (inside its W304 resident wrapper), a builtin
 * side pane (the standard), and the middle chat column. The frame verdict
 * is read from computed styles, not eyeballed from screenshots.
 */
import type { CSSProperties } from "react";
import type { SessionEntry } from "@musepi/pi-wire";
import { ChatView } from "@musepi/client-ui-conversation/src/client/ChatView";
import type { RpcClient } from "@musepi/client-core";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import BotPanel from "../../src/plugins/bot-lane/panel";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

function frameOf(el: Element | null): Record<string, unknown> {
	if (!el) return { found: false };
	const cs = getComputedStyle(el);
	const r = el.getBoundingClientRect();
	return {
		found: true,
		borderRadius: cs.borderRadius,
		boxShadow: cs.boxShadow === "none" ? "none" : cs.boxShadow.slice(0, 80),
		backgroundColor: cs.backgroundColor,
		borderTopWidth: cs.borderTopWidth,
		borderTopColor: cs.borderTopColor,
		overflow: cs.overflow,
		margin: `${cs.marginTop} ${cs.marginRight} ${cs.marginBottom} ${cs.marginLeft}`,
		rect: { w: Math.round(r.width), h: Math.round(r.height) },
		element: readElement(el as HTMLElement),
	};
}

const botRpc = {
	request: async (method: string) =>
		method === "bot.list"
			? [
					{ id: "marvin", name: "Marvin" },
					{ id: "trillian", name: "Trillian" },
				]
			: null,
	addEventListener: () => () => {},
} as unknown as RpcClient;

const botShell = (
	<div className="gui-workspace-keeper" style={{ width: 900, height: 640 }}>
		<div className="gui-main relative flex min-h-0 flex-1">
			<div
				className="gui-side-keeper"
				data-panel="bot"
				data-docked-panel="bot"
				style={{ "--gui-side-w": "256px" } as CSSProperties}
			>
				<div data-contributed-panel="bot" data-promoted="true">
					<BotPanel rpc={botRpc} />
				</div>
			</div>
		</div>
	</div>
);

const builtinShell = (
	<div className="gui-workspace-keeper" style={{ width: 900, height: 640 }}>
		<div className="gui-main relative flex min-h-0 flex-1">
			<div
				className="gui-side-keeper"
				data-panel="home"
				data-docked-panel="home"
				style={{ "--gui-side-w": "256px" } as CSSProperties}
			>
				<div className="gui-pane-side gui-side-panel flex h-full flex-col overflow-hidden">
					<div className="gui-pane-drag" />
					<div className="gui-side-panel-scroll">builtin pane body</div>
				</div>
			</div>
		</div>
	</div>
);

const chatEntries = [
	{
		type: "message",
		id: "user-1",
		parentId: null,
		timestamp: "2026-01-01T00:00:00.000Z",
		message: { role: "user", timestamp: 1, content: "hello" },
	},
	{
		type: "message",
		id: "assistant-1",
		parentId: "user-1",
		timestamp: "2026-01-01T00:00:01.000Z",
		message: { role: "assistant", timestamp: 2, content: [{ type: "text", text: "hi" }] },
	},
] as unknown as SessionEntry[];

const chatRpc = {
	request: async (method: string) => {
		if (method.startsWith("models.list")) return [];
		if (method === "session.list")
			return [{ id: "session-1", agentRole: { id: "coder" }, owner: undefined }];
		return {};
	},
	addEventListener: () => () => {},
} as unknown as RpcClient;

const chatStore = new GuiSessionStore("session-1", { entries: chatEntries, cursor: 0 }, "C:/workspace");

const chatShell = (
	<div style={{ width: 900, height: 640, display: "flex", background: "var(--color-background)" } as CSSProperties}>
		<ChatView
			store={chatStore}
			rpc={chatRpc}
			onSend={() => {}}
			onStop={() => {}}
			onDecideApproval={() => {}}
			busy={false}
			project="C:/workspace"
			onProject={() => {}}
			onSubmitNewSession={() => {}}
			rightPanelOpen={false}
			terminalOpen={false}
			focusMode={false}
			onToggleFocus={() => {}}
		/>
	</div>
);

export default {
	"bot pane frame": {
		capture: ".gui-side-keeper",
		async render(root: HTMLElement) {
			await mount(botShell, root);
			await new Promise(resolve => setTimeout(resolve, 500));
		},
		measure(body: ParentNode) {
			const pane = body.querySelector(".gui-side-keeper .gui-pane-side");
			return { pane: frameOf(pane) };
		},
	},
	"builtin pane frame": {
		capture: ".gui-side-keeper",
		async render(root: HTMLElement) {
			await mount(builtinShell, root);
			await new Promise(resolve => setTimeout(resolve, 300));
		},
		measure(body: ParentNode) {
			const pane = body.querySelector(".gui-side-keeper > .gui-pane-side");
			return { pane: frameOf(pane) };
		},
	},
	"chat column frame": {
		capture: ".gui-chat-column",
		async render(root: HTMLElement) {
			await mount(chatShell, root);
			await new Promise(resolve => setTimeout(resolve, 500));
		},
		measure(body: ParentNode) {
			const column = body.querySelector(".gui-chat-column");
			return { column: frameOf(column) };
		},
	},
} satisfies Record<string, GuiScenario>;
