import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { toolActivityPolicy } from "@musepi/client-core/src/components/transcript/tool-activity-policy";
import { AssistantBody } from "@musepi/client-core/src/components/transcript/transcript-content";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

/**
 * `message_bot` is a conversation event, not tool process.
 *
 * The bot lane hides tool activity by default (`hideBotToolActivity ?? true`),
 * so the sender's message_bot call used to be dropped before ToolCard could
 * turn it into the centered capsule — the receiver saw its arrival capsule,
 * the sender saw nothing. It must stay visible (and clickable into the DM
 * room) under the hidden policy and in a closed fold's text-only reply row.
 */

const mounted = new Set<Root>();
const flush = async (frames = 4): Promise<void> => {
	await act(async () => {
		for (let i = 0; i < frames; i++) await Bun.sleep(10);
	});
};
afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

async function mount(ui: React.ReactNode): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	mounted.add(root);
	await act(async () => root.render(ui));
	await flush();
	return container;
}

const assistantMessage = (toolName: string, args: Record<string, unknown>) =>
	({
		role: "assistant",
		content: [
			{ type: "text", text: "已通知 Leo" },
			{ type: "toolCall", id: "call-1", name: toolName, arguments: args },
		],
		provider: "mock",
		model: "mock-model",
		api: "openai-completions",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "toolUse",
		timestamp: Date.now(),
	}) as never;

const botMessageResult = () =>
	({
		role: "toolResult",
		toolCallId: "call-1",
		toolName: "message_bot",
		content: [
			{
				type: "text",
				text: JSON.stringify({ ok: true, to: { botId: "leo", name: "Leo" }, mode: "tell", woke: true }),
			},
		],
		isError: false,
		timestamp: Date.now(),
	}) as never;

describe("message_bot capsule survives the bot-lane hidden tool policy", () => {
	const hiddenBotPolicy = toolActivityPolicy(
		{ hideToolActivity: true, hideBotToolActivity: true, toolCallSummary: true },
		"bot",
	);

	for (const textOnly of [false, true]) {
		it(`renders the sender capsule as a clickable button (textOnly=${textOnly})`, async () => {
			const opened: Array<[string, string]> = [];
			const host = {
				selfBotId: "alice",
				botFaceInfo: () => ({ name: "Leo", color: "#2563eb" }),
				openBotDm: async (from: string, to: string) => {
					opened.push([from, to]);
					return "session-dm";
				},
			};
			const message = assistantMessage("message_bot", { to: "leo", mode: "tell", message: "秘密" });
			const results = new Map([["call-1", botMessageResult()]]);
			const container = await mount(
				<AssistantBody
					message={message}
					results={results as never}
					active={new Map()}
					pending={false}
					working={false}
					host={host as never}
					toolPolicy={hiddenBotPolicy}
					textOnly={textOnly}
				/>,
			);
			const pill = container.querySelector<HTMLElement>("[data-bot-marker]");
			expect(pill !== null).toBe(true);
			expect(pill?.tagName).toBe("BUTTON");
			expect(pill?.textContent).toContain("Leo");
			// The private message body is not dumped into the 1v1 chat card.
			expect(container.textContent).not.toContain("秘密");
			await act(async () => {
				pill!.click();
			});
			await flush(8);
			expect(opened).toEqual([["alice", "leo"]]);
		});
	}

	it("still hides ordinary tool calls under the same policy", async () => {
		const container = await mount(
			<AssistantBody
				message={assistantMessage("read", { path: "/tmp/x" })}
				results={new Map() as never}
				active={new Map()}
				pending={false}
				working={false}
				toolPolicy={hiddenBotPolicy}
				textOnly={false}
			/>,
		);
		expect(container.querySelector("[data-bot-marker]") === null).toBe(true);
		expect(container.querySelector(".tv-card") === null).toBe(true);
	});
});
