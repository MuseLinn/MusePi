import { describe, expect, it } from "bun:test";
import { createMessageBotTool, type MessageBotHandle } from "../../src/tools/message-bot";

/**
 * message_bot tool surface (W340): `when` lane + toolCallId idempotency
 * key forwarded to the daemon handle; steered replies marked.
 */

function fakeHandle(sent: Awaited<ReturnType<MessageBotHandle["send"]>> = { delivered: true, woke: true }) {
	const calls: Array<Parameters<MessageBotHandle["send"]>[0]> = [];
	const handle: MessageBotHandle = {
		sender: () => "sender-bot",
		resolve: target => ({ botId: `bot-${target}`, name: target }),
		send: async input => {
			calls.push(input);
			return sent;
		},
	};
	return { handle, calls };
}

/** CustomTool execute takes (id, params, onUpdate, ctx, signal); the tool
 *  under test uses only the first two. */
function runTool(tool: ReturnType<typeof createMessageBotTool>, id: string, params: unknown) {
	const execute = tool.execute as unknown as (
		toolCallId: string,
		params: unknown,
		onUpdate: unknown,
		ctx: unknown,
		signal: unknown,
	) => Promise<{ content: Array<{ text: string }> }>;
	return execute(id, params, undefined, undefined, undefined);
}

describe("message_bot when + requestIdentity", () => {
	it("forwards when and derives requestIdentity from the tool call id", async () => {
		const { handle, calls } = fakeHandle();
		const tool = createMessageBotTool(handle);
		const result = await runTool(tool, "call-123", {
			to: "Hagen",
			mode: "ask",
			message: "status?",
			when: "queue",
		} as never);
		expect(calls).toEqual([
			{ botId: "bot-Hagen", mode: "ask", message: "status?", when: "queue", requestIdentity: "call-123" },
		]);
		const body = JSON.parse((result.content[0] as { text: string }).text) as Record<string, unknown>;
		expect(body.ok).toBe(true);
		expect(body.steered).toBeUndefined();
	});

	it("surfaces steered:true on a steer-lane ask reply", async () => {
		const { handle } = fakeHandle({ delivered: true, woke: true, steered: true, reply: "after the steer" });
		const tool = createMessageBotTool(handle);
		const result = await runTool(tool, "call-9", {
			to: "Hagen",
			mode: "ask",
			message: "change of plans",
			when: "now",
		} as never);
		const body = JSON.parse((result.content[0] as { text: string }).text) as Record<string, unknown>;
		expect(body.steered).toBe(true);
		expect(body.reply).toBe("after the steer");
	});

	it("omits when when the caller did not choose a lane", async () => {
		const { handle, calls } = fakeHandle();
		const tool = createMessageBotTool(handle);
		await runTool(tool, "call-1", { to: "Hagen", mode: "tell", message: "fyi" });
		expect(calls[0]).not.toHaveProperty("when");
		expect(calls[0].requestIdentity).toBe("call-1");
	});
});
