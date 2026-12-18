/**
 * Local-agent usage accounting contract: engine-reported usage flows through
 * the pseudo-provider's AssistantMessage (token buckets, context anchor,
 * window, cost, duration, TTFT), and an engine that reports no usage leaves
 * the zero baseline rather than inventing data.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { AssistantMessage } from "@musepi/pi-ai";
import { getCustomApi } from "@musepi/pi-ai/api-registry";
import type { SessionNotification } from "@musepi/pi-utils/acp";
import {
	disposeLocalDrivers,
	LOCAL_ACP_API,
	localAgentModel,
	registerLocalAcpDriver,
} from "../../src/local-agents/provider";
import type { LocalPromptOutcome } from "../../src/local-agents/usage";

afterEach(async () => {
	await disposeLocalDrivers();
});

interface FakeTurn {
	prompt: (emit: (update: SessionNotification) => void) => Promise<LocalPromptOutcome> | LocalPromptOutcome;
}

let seq = 0;

async function runTurn(
	turn: FakeTurn,
): Promise<{ message: AssistantMessage; model: ReturnType<typeof localAgentModel>; deltas: string[] }> {
	const sessionId = `w533-session-${++seq}`;
	const model = localAgentModel("engine-usage");
	registerLocalAcpDriver({
		sessionId,
		session: {} as never,
		resolveKind: () => "acp",
		resolveSpec: id => ({ id, command: "bun", args: [] }),
		createDriver: (_spec, hooks) =>
			({
				sessionId: "fake-session",
				async start() {
					return { sessionId: "fake-session" };
				},
				async prompt() {
					return await turn.prompt(update => hooks.onUpdate?.(update));
				},
				async cancel() {},
				async dispose() {},
			}) as never,
	});
	const api = getCustomApi(LOCAL_ACP_API);
	if (!api) throw new Error("local-acp api not registered");
	const stream = api.streamSimple(
		model,
		{ messages: [{ role: "user", content: "hello" }] } as never,
		{
			sessionId,
		} as never,
	) as AsyncIterable<Record<string, unknown>>;
	let message: AssistantMessage | undefined;
	const deltas: string[] = [];
	for await (const event of stream) {
		if (event.type === "text_delta" && typeof event.delta === "string") deltas.push(event.delta);
		if (event.type === "done") message = event.message as AssistantMessage;
	}
	if (!message) throw new Error("stream did not emit done");
	return { message, model, deltas };
}

function chunk(text: string): SessionNotification {
	return {
		sessionId: "fake-session",
		update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
	} as never;
}

describe("local agent usage accounting", () => {
	test("maps prompt usage, usage_update context/window/cost and timing onto the assistant message", async () => {
		const { message, model, deltas } = await runTurn({
			async prompt(emit) {
				await Bun.sleep(12);
				emit(chunk("hi "));
				await Bun.sleep(12);
				emit(chunk("there"));
				emit({
					sessionId: "fake-session",
					update: {
						sessionUpdate: "usage_update",
						size: 128000,
						used: 9000,
						cost: { amount: 0.0123, currency: "USD" },
					},
				} as never);
				return {
					stopReason: "end_turn",
					usage: {
						input: 1000,
						output: 300,
						cacheRead: 200,
						cacheWrite: 50,
						reasoningTokens: 40,
						totalTokens: 1550,
					},
				};
			},
		});
		expect(deltas.join("")).toBe("hi there");
		expect(message.usage.input).toBe(1000);
		expect(message.usage.output).toBe(300);
		expect(message.usage.cacheRead).toBe(200);
		expect(message.usage.cacheWrite).toBe(50);
		expect(message.usage.reasoningTokens).toBe(40);
		expect(message.usage.totalTokens).toBe(1550);
		expect(message.usage.contextTokens).toBe(9000);
		expect(message.usage.cost.total).toBeCloseTo(0.0123, 6);
		expect(message.contextWindow).toBe(128000);
		expect(model.contextWindow).toBe(128000);
		expect(typeof message.duration).toBe("number");
		expect(message.duration!).toBeGreaterThanOrEqual(20);
		expect(typeof message.ttft).toBe("number");
		expect(message.ttft!).toBeGreaterThan(0);
		expect(message.ttft!).toBeLessThanOrEqual(message.duration!);
	});

	test("without engine usage the buckets stay zero, timing is still measured, and no anchor is fabricated", async () => {
		const { message } = await runTurn({
			async prompt(emit) {
				await Bun.sleep(8);
				emit(chunk("plain"));
				return { stopReason: "end_turn" };
			},
		});
		expect(message.usage.input).toBe(0);
		expect(message.usage.output).toBe(0);
		expect(message.usage.cacheRead).toBe(0);
		expect(message.usage.cacheWrite).toBe(0);
		expect(message.usage.totalTokens).toBe(0);
		expect("contextTokens" in message.usage).toBe(false);
		expect(message.usage.cost.total).toBe(0);
		expect(message.contextWindow).toBeUndefined();
		expect(typeof message.duration).toBe("number");
		expect(message.duration!).toBeGreaterThan(0);
		expect(typeof message.ttft).toBe("number");
	});

	test("usage_update alone supplies the context anchor, window and cost without billable tokens", async () => {
		const { message } = await runTurn({
			prompt(emit) {
				emit({
					sessionId: "fake-session",
					update: {
						sessionUpdate: "usage_update",
						size: 64000,
						used: 12000,
						cost: { amount: 0.5, currency: "USD" },
					},
				} as never);
				return { stopReason: "end_turn" };
			},
		});
		expect(message.usage.contextTokens).toBe(12000);
		expect(message.contextWindow).toBe(64000);
		expect(message.usage.cost.total).toBe(0.5);
		expect(message.usage.input + message.usage.output + message.usage.cacheRead + message.usage.cacheWrite).toBe(0);
		expect(message.usage.totalTokens).toBe(0);
	});

	test("a non-USD usage_update cost is not mislabelled as dollars and a tool update starts TTFT", async () => {
		const { message } = await runTurn({
			async prompt(emit) {
				await Bun.sleep(10);
				emit({
					sessionId: "fake-session",
					update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "bash", status: "pending" },
				} as never);
				emit({
					sessionId: "fake-session",
					update: {
						sessionUpdate: "usage_update",
						size: 1000,
						used: 100,
						cost: { amount: 5, currency: "EUR" },
					},
				} as never);
				return { stopReason: "end_turn" };
			},
		});
		expect(message.usage.cost.total).toBe(0);
		expect(message.usage.contextTokens).toBe(100);
		expect(message.contextWindow).toBe(1000);
		expect(typeof message.ttft).toBe("number");
		expect(message.ttft!).toBeGreaterThan(0);
	});

	test("driver-reported cost, context window and duration ride the prompt outcome", async () => {
		const { message } = await runTurn({
			prompt() {
				return {
					stopReason: "end_turn",
					durationMs: 432,
					usage: {
						input: 500,
						output: 180,
						cacheRead: 1200,
						cacheWrite: 100,
						totalTokens: 1980,
						costUsd: 0.0234,
						contextWindow: 200000,
					},
				};
			},
		});
		expect(message.duration).toBe(432);
		expect(message.usage.input).toBe(500);
		expect(message.usage.cacheRead).toBe(1200);
		expect(message.usage.cacheWrite).toBe(100);
		expect(message.usage.output).toBe(180);
		expect(message.usage.totalTokens).toBe(1980);
		expect(message.usage.cost.total).toBeCloseTo(0.0234, 6);
		expect(message.contextWindow).toBe(200000);
	});
});
