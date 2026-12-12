import { describe, expect, test } from "bun:test";
import type { ComputerHandoffAsk, ComputerHandoffDecision } from "../src/computer/handoff-ui";
import { ComputerHandoffTool } from "../src/tools/computer-handoff";
import type { ToolSession } from "../src/tools/contract";

function fakeSession(decision: ComputerHandoffDecision | undefined): ToolSession {
	return {
		cwd: "/tmp",
		hasUI: true,
		...((decision
			? {
					uiContext: {
						requestComputerHandoff: async (ask: ComputerHandoffAsk) => {
							seen.push(ask);
							return decision;
						},
					},
				}
			: {}) as Partial<ToolSession>),
	} as unknown as ToolSession;
}

const seen: ComputerHandoffAsk[] = [];

async function run(session: ToolSession, reason: string) {
	const tool = new ComputerHandoffTool(session);
	const result = await tool.execute("1", { reason });
	return JSON.parse((result.content[0] as { text: string }).text) as Record<string, unknown>;
}

describe("computer_handoff", () => {
	test("done resumes the bot told the step is finished", async () => {
		seen.length = 0;
		const result = await run(fakeSession("done"), "扫码登录一下");
		expect(result.ok).toBe(true);
		expect(result.handedBack).toBe(true);
		expect(seen[0]?.reason).toBe("扫码登录一下");
	});

	test("decline resumes the bot told the step was NOT done", async () => {
		const result = await run(fakeSession("decline"), "插上 U 盘");
		expect(result.ok).toBe(true);
		expect(result.handedBack).toBe(false);
		expect(String(result.note)).toMatch(/NOT done/);
	});

	test("without a handoff surface it reports unavailable instead of hanging", async () => {
		const result = await run(fakeSession(undefined), "做点什么");
		expect(result.ok).toBe(false);
		expect(String(result.error)).toMatch(/cannot hand the computer/);
	});

	test("an empty reason is refused", async () => {
		const tool = new ComputerHandoffTool(fakeSession("done"));
		await expect(tool.execute("1", { reason: "  " })).rejects.toThrow(/needs a reason/);
	});
});
