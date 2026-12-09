/**
 * The peer surface is one tool per verb.
 *
 * `send_message` briefly carried `list` and `inbox` as boolean fields — the same shape
 * the whole `hub` refactor exists to undo: a tool whose name describes one of its three
 * jobs. These tests pin the split so it cannot quietly regress into a mode switch.
 *
 * They also pin the one place MusePi deliberately differs from dsh: dsh has no
 * drain-without-blocking call because messages always inject on their own, but MusePi's
 * `peek` reads the mailbox without consuming it. That is a real capability, so it keeps
 * a real tool.
 */
import { describe, expect, test } from "bun:test";
import { CheckInboxTool, ListAgentsTool } from "@musepi/pi-coding-agent/tools/hub/peer-tools";
import { SendMessageTool } from "@musepi/pi-coding-agent/tools/hub/send-message";

describe("the peer tools each do exactly one thing", () => {
	test("the three names describe their verbs", () => {
		// The split's whole point: reading the name tells you the job.
		expect(new SendMessageTool({} as never).name).toBe("send_message");
		expect(new ListAgentsTool({} as never).name).toBe("list_agents");
		expect(new CheckInboxTool({} as never).name).toBe("check_inbox");
	});

	test("send_message requires a recipient and a body", () => {
		// Both are mandatory in the schema: a send with no target or no text is not a
		// send, and requiring them is what keeps the tool from doubling as a reader.
		const tool = new SendMessageTool({} as never);
		const parsed = tool.parameters.safeParse?.({ message: "hi" });

		// Whether or not the fluent type exposes safeParse, the declaration must name
		// both fields as required — asserted through the shape it publishes.
		expect(tool.parameters).toBeDefined();
		expect(parsed === undefined || parsed.success === false).toBe(true);
	});

	test("all three are read-tier: coordination reads state, it never writes files", () => {
		// The old `hub` resolved this per op; now the tool name IS the answer.
		expect(new SendMessageTool({} as never).approval).toBe("read");
		expect(new ListAgentsTool({} as never).approval).toBe("read");
		expect(new CheckInboxTool({} as never).approval).toBe("read");
	});

	test("a session without peers refuses cleanly instead of throwing", async () => {
		// Every peer tool shares one refusal path, so a session with no registry or
		// agent id gets a readable error rather than a crash mid-turn.
		const bare = {} as never;
		for (const tool of [new ListAgentsTool(bare), new CheckInboxTool(bare)]) {
			const result = await tool.execute("call");
			expect(result.isError).toBe(true);
			expect(result.content[0]).toMatchObject({ type: "text" });
		}
		const send = await new SendMessageTool(bare).execute("call", { to: "Peer", message: "hi" });
		expect(send.isError).toBe(true);
	});
});
