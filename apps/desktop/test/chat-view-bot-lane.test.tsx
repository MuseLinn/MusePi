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

async function render(
	role: { id: string; name?: string; ownerId?: string },
	resultIsError = false,
	opts: { withMessages?: boolean } = {},
): Promise<string> {
	const rpc = {
		request: async (method: string) => {
			if (method.startsWith("models.list")) return [];
			if (method === "session.list") return [{ id: "session-1", agentRole: role }];
			if (method === "bot.get")
				return {
					id: role.ownerId ?? "kimi",
					name: role.name ?? "Kimi",
					avatar: "punk:notes",
					color: "#4f7cff",
				};
			if (method === "bot.opening") return { ok: true, started: false };
			if (method === "settings.get") return {};
			return {};
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
	const store = new GuiSessionStore(
		"session-1",
		{ entries: opts.withMessages === false ? [] : entriesWith(resultIsError), cursor: 0 },
		"C:/workspace",
	);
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
	// The role and the bot identity are read in effects; let them land.
	await act(async () => {
		for (let index = 0; index < 6; index++) await Bun.sleep(10);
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
		expect(await render({ id: "bot", name: "Kimi", ownerId: "kimi" })).not.toContain(TOOL_NAME);
	});

	it("still shows a bot session's failed tool call", async () => {
		expect(await render({ id: "bot", name: "Kimi", ownerId: "kimi" }, true)).toContain(TOOL_NAME);
	});
});

/**
 * A bot's chat shows the BOT's chrome.
 *
 * `agentRole.ownerId` is the address every bot surface keys on: without it the
 * capsule fell back to the workbench lane and the right pane opened the
 * coding-session inspector. These assertions pin the consequence the
 * 0.8.0 regression produced — a bot lane with workbench chrome.
 */
describe("a bot chat's identity chrome", () => {
	it("tags the capsule as the bot lane, named after the bot", async () => {
		const html = await render({ id: "bot", name: "Kimi", ownerId: "kimi" });
		expect(html).toContain('data-agent-role="bot"');
		expect(html).toContain("Kimi");
		// The workbench lane's name would mean the role never arrived.
		expect(html).not.toContain('data-agent-role="coder"');
		// The capsule must draw the bot's configured face, not a seed of the
		// session id that ignores the identity's avatar.
		expect(html).toContain('data-bot-face="punk"');
	});

	it("wires the ownerId into the bot's own first-run intro", async () => {
		// An empty bot conversation carries the identity's setup block, keyed by
		// the BOT id — the contract `readAgentRole` used to drop.
		const empty = await render({ id: "bot", name: "Kimi", ownerId: "kimi" }, false, { withMessages: false });
		expect(empty).toContain('data-bot-intro="kimi"');
	});

	it("does not put the bot intro on a workbench session", async () => {
		const coder = await render({ id: "coder" }, false, { withMessages: false });
		expect(coder).not.toContain("data-bot-intro");
	});
});
