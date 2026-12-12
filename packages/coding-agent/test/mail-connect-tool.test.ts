import { describe, expect, test } from "bun:test";
import type { ToolSession } from "../src/tools/contract";
import { MailConnectTool } from "../src/tools/mail";

function fakeSession(decision: "connected" | "cancelled" | undefined): ToolSession {
	return {
		cwd: "/tmp",
		hasUI: true,
		settings: { getAgentDir: () => "/tmp/agent" },
		...((decision
			? {
					uiContext: {
						requestMailConnect: async () =>
							decision === "connected"
								? { status: "connected" as const, accountId: "mail-1", address: "me@gmail.com" }
								: { status: "cancelled" as const },
					},
				}
			: {}) as Partial<ToolSession>),
	} as unknown as ToolSession;
}

async function run(session: ToolSession, args: Record<string, unknown>) {
	const tool = new MailConnectTool(session);
	const result = await tool.execute("1", args as never);
	return JSON.parse((result.content[0] as { text: string }).text) as Record<string, unknown>;
}

describe("mail_connect", () => {
	test("a connected outcome reports the address and the next-session note", async () => {
		const result = await run(fakeSession("connected"), {});
		expect(result.ok).toBe(true);
		expect(result.address).toBe("me@gmail.com");
		expect(String(result.note)).toMatch(/next session/);
	});

	test("a cancelled outcome reports cancellation without pretending success", async () => {
		const result = await run(fakeSession("cancelled"), { mode: "password" });
		expect(result.ok).toBe(false);
		expect(String(result.error)).toMatch(/cancelled/);
	});

	test("without a connect surface it points at Settings instead of hanging", async () => {
		const result = await run(fakeSession(undefined), {});
		expect(result.ok).toBe(false);
		expect(String(result.error)).toMatch(/Settings/);
	});
});
