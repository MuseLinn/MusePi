import "./happy-dom-shim";
import { describe, expect, it } from "bun:test";
import type { SessionEntry } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { ChatView } from "../src/components/ChatView";
import type { RpcClient } from "../src/lib/rpc";
import { GuiSessionStore } from "../src/lib/session-store";

/**
 * The chat view declares the session's lane to the transcript.
 *
 * The transcript hides tool activity per lane (its own suite covers that), but
 * only the HOST knows which lane it opened: the role rides the `session.list`
 * row as `agentRole`. These cases pin that mapping — a bot session's work stays
 * off the conversation, and a failed call still shows.
 */

const TOOL_NAME = "probe_tool";
const TOOL_CALL_ID = "call-1";

function entriesWith(resultIsError: boolean): SessionEntry[] {
	return [
		{
			type: "message",
			id: "user-1",
			parentId: null,
			timestamp: "2026-01-01T00:00:00.000Z",
			message: { role: "user", timestamp: 1, content: "check the tree" },
		},
		{
			type: "message",
			id: "assistant-1",
			parentId: null,
			timestamp: "2026-01-01T00:00:01.000Z",
			message: {
				role: "assistant",
				timestamp: 2,
				content: [
					{ type: "text", text: "Running it." },
					{ type: "toolCall", id: TOOL_CALL_ID, name: TOOL_NAME, arguments: { path: "." } },
				],
				stopReason: "toolUse",
			},
		},
		{
			type: "message",
			id: "result-1",
			parentId: null,
			timestamp: "2026-01-01T00:00:02.000Z",
			message: {
				role: "toolResult",
				toolCallId: TOOL_CALL_ID,
				toolName: TOOL_NAME,
				content: [{ type: "text", text: resultIsError ? "exit 1" : "ok" }],
				isError: resultIsError,
				timestamp: 3,
			},
		},
	] as unknown as SessionEntry[];
}

async function render(role: { id: string; name?: string }, resultIsError = false): Promise<string> {
	const rpc = {
		request: async (method: string) => {
			if (method.startsWith("models.list")) return [];
			if (method === "session.list") return [{ id: "session-1", agentRole: role }];
			return {};
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
	const store = new GuiSessionStore("session-1", { entries: entriesWith(resultIsError), cursor: 0 }, "C:/workspace");
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	await act(async () => {
		root.render(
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
			/>,
		);
	});
	const html = host.innerHTML;
	await act(async () => root.unmount());
	host.remove();
	store.dispose();
	return html;
}

describe("ChatView lane", () => {
	it("keeps the workbench lane's tool card", async () => {
		expect(await render({ id: "coder" })).toContain(TOOL_NAME);
	});

	it("keeps a bot session's tool card out of the conversation", async () => {
		expect(await render({ id: "bot", name: "Kimi" })).not.toContain(TOOL_NAME);
	});

	it("still shows a bot session's failed tool call", async () => {
		expect(await render({ id: "bot", name: "Kimi" }, true)).toContain(TOOL_NAME);
	});
});
