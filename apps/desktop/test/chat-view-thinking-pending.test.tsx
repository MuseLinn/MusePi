import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { invalidateGitStatus } from "@musepi/client-core/src/lib/git-status-cache";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import { ChatView } from "@musepi/client-ui-conversation/src/client/ChatView";
import type { SessionEntry } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";

const entries = [
	{
		type: "thinking_level_change",
		id: "thinking-1",
		parentId: null,
		timestamp: "2026-01-01T00:00:00.000Z",
		thinkingLevel: "high",
		configured: null,
	},
	{
		type: "message",
		id: "user-1",
		parentId: "thinking-1",
		timestamp: "2026-01-01T00:00:01.000Z",
		message: { role: "user", timestamp: 1, content: "hello" },
	},
] as unknown as SessionEntry[];

function view(store: GuiSessionStore, rpc: RpcClient) {
	return (
		<ChatView
			store={store}
			rpc={rpc}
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
			sessionInfoOpen={false}
			onToggleSessionInfo={() => {}}
		/>
	);
}

afterEach(() => {
	invalidateGitStatus();
	localStorage.clear();
});

describe("session view with a pending thinking ladder", () => {
	it("renders the chat while session.thinkingInfo never answers", async () => {
		// Regression: the model-switch clamp read `thinkingEfforts.length` on the
		// null initial state and the app error boundary covered the whole window
		// ("界面渲染出错，重新连接即可恢复"). The ladder now lives in the agent info
		// tab, so the session view must paint without waiting for that RPC at all.
		const rpc = {
			request: async (method: string) => {
				if (method === "session.thinkingInfo") return new Promise(() => {});
				if (method.startsWith("models.list")) return [];
				if (method === "git.branches") return { error: "not a repository" };
				return {};
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;
		const store = new GuiSessionStore("session-1", { entries, cursor: 0 }, "C:/workspace");
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);

		await act(async () => root.render(view(store, rpc)));

		expect(host.querySelector(".gui-chat-body") === null).toBe(false);
		// The composer no longer waits on the ladder for a chip of its own.
		expect(host.querySelector(".gui-composer .gui-model-capsule") === null).toBe(true);

		await act(async () => root.unmount());
		host.remove();
		store.dispose();
	});
});
