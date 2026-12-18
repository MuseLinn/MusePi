import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { buildTransformedCodexRequestBody } from "@musepi/pi-ai/providers/openai-codex-responses";
import {
	createOpenAIEffortControlState,
	type OpenAIEffortControlState,
	planStableOpenAIEffort,
	releaseOpenAIEffortControlSession,
	resolveOpenAIEffortControlState,
} from "@musepi/pi-ai/providers/openai-configuration-update";
import { streamOpenAIResponses } from "@musepi/pi-ai/providers/openai-responses";
import type { FetchImpl, GenerateContext, Model, ModelSpec, ProviderSessionState } from "@musepi/pi-ai/types";
import { buildModel } from "@musepi/pi-catalog/build";
import { getBundledModel } from "@musepi/pi-catalog/models";
import * as piUtils from "@musepi/pi-utils";
import { createCodexModel } from "./helpers";

/** Loose wire item for planner tests: replayed items carry output-only `status`/`id`. */
interface TestItem {
	type?: string;
	role?: string;
	id?: string;
	status?: string;
	[key: string]: unknown;
}

const user = (text: string): TestItem => ({ role: "user", content: [{ type: "input_text", text }] });
const assistant = (id: string, text: string): TestItem => ({
	type: "message",
	id,
	role: "assistant",
	status: "completed",
	content: [{ type: "output_text", text }],
});
const update = (effort: string) => ({ type: "configuration_update", reasoning: { effort } });

describe("planStableOpenAIEffort", () => {
	it("pins the request-level effort to the baseline and carries changes as configuration_update items", () => {
		const state = createOpenAIEffortControlState<string>("session");

		const first = [user("one")];
		expect(planStableOpenAIEffort(state, first, "low")).toBe("low");
		expect(first).toEqual([user("one")]);

		// Same effort next turn: nothing is inserted.
		const second = [user("one"), assistant("msg_1", "a"), user("two")];
		expect(planStableOpenAIEffort(state, second, "low")).toBe("low");
		expect(second).toHaveLength(3);

		// Effort changes on a new user turn: request-level stays "low", the
		// update lands before the user message it applies to.
		const third = [user("one"), assistant("msg_1", "a"), user("two"), assistant("msg_2", "b"), user("three")];
		expect(planStableOpenAIEffort(state, third, "high")).toBe("low");
		expect(third.map(item => item.type ?? item.role)).toEqual([
			"user",
			"message",
			"user",
			"message",
			"configuration_update",
			"user",
		]);
		expect(third[4]).toEqual(update("high"));

		// Replayed in position on the next request; the live response item's
		// output-only `status` does not disturb the anchor.
		const fourth = [
			user("one"),
			assistant("msg_1", "a"),
			user("two"),
			{ ...assistant("msg_2", "b"), status: "in_progress" },
			user("three"),
			assistant("msg_3", "c"),
			user("four"),
		];
		expect(planStableOpenAIEffort(state, fourth, "high")).toBe("low");
		expect(fourth[4]).toEqual(update("high"));
		expect(fourth.filter(item => item.type === "configuration_update")).toHaveLength(1);
	});

	it("appends the update after the latest tool result when the level changes inside a tool loop", () => {
		const state = createOpenAIEffortControlState<string>("session");
		planStableOpenAIEffort(state, [user("one")], "medium");

		const loop: TestItem[] = [
			user("one"),
			{ type: "function_call", id: "fc_1", call_id: "call_1", name: "read", arguments: "{}" },
			{ type: "function_call_output", call_id: "call_1", output: "contents" },
		];
		expect(planStableOpenAIEffort(state, loop, "xhigh")).toBe("medium");
		expect(loop.at(-1)).toEqual(update("xhigh"));

		// A later change at a different position stays separate — never adjacent.
		const next: TestItem[] = [
			user("one"),
			{ type: "function_call", id: "fc_1", call_id: "call_1", name: "read", arguments: "{}" },
			{ type: "function_call_output", call_id: "call_1", output: "contents" },
			assistant("msg_1", "done"),
			user("two"),
		];
		expect(planStableOpenAIEffort(state, next, "low")).toBe("medium");
		expect(next.map(item => item.type ?? item.role)).toEqual([
			"user",
			"function_call",
			"function_call_output",
			"configuration_update",
			"message",
			"configuration_update",
			"user",
		]);
	});

	it("drops a change that returns to the effort already in force at that position", () => {
		const state = createOpenAIEffortControlState<string>("session");
		planStableOpenAIEffort(state, [user("one")], "low");
		const turn = [user("one"), assistant("msg_1", "a"), user("two")];
		planStableOpenAIEffort(state, turn, "high");
		expect(turn).toHaveLength(4);

		// Toggled back before the request went out: the redundant item is gone.
		const again = [user("one"), assistant("msg_1", "a"), user("two")];
		expect(planStableOpenAIEffort(state, again, "low")).toBe("low");
		expect(again).toHaveLength(3);
	});

	it("re-baselines from the requested effort when the history under a transition is rewritten", () => {
		const state = createOpenAIEffortControlState<string>("session");
		planStableOpenAIEffort(state, [user("one")], "low");
		planStableOpenAIEffort(state, [user("one"), assistant("msg_1", "a"), user("two")], "high");

		// Compaction replaced the transcript: no stale update is replayed and the
		// request-level effort becomes the live one.
		const compacted = [user("summary"), user("three")];
		expect(planStableOpenAIEffort(state, compacted, "high")).toBe("high");
		expect(compacted).toHaveLength(2);
		expect(state.baseEffort).toBe("high");
	});

	it("isolates sessions and plans side requests and forks against copies of the parent state", () => {
		const states = new Map<string, OpenAIEffortControlState<string>>();
		const keyOf = (sessionId: string) => `model\u0000${sessionId}`;
		const parent = resolveOpenAIEffortControlState(states, keyOf, "parent", undefined, false, states);
		planStableOpenAIEffort(parent, [user("one")], "low");
		planStableOpenAIEffort(parent, [user("one"), assistant("msg_1", "a"), user("two")], "high");
		const parentSnapshot = structuredClone(parent);

		// A separate session keeps its own baseline and transitions.
		const other = resolveOpenAIEffortControlState(states, keyOf, "other", undefined, false, states);
		planStableOpenAIEffort(other, [user("one")], "medium");
		expect(other.baseEffort).toBe("medium");
		expect(other.transitions).toHaveLength(0);

		// Side request: replays the parent's update, records its own change on a
		// throwaway copy, and leaves the parent untouched.
		const side = resolveOpenAIEffortControlState(states, keyOf, "parent:side:1", "parent", false, states);
		const sideInput: TestItem[] = [
			user("one"),
			assistant("msg_1", "a"),
			user("two"),
			assistant("msg_2", "b"),
			user("side"),
		];
		expect(planStableOpenAIEffort(side, sideInput, "medium")).toBe("low");
		expect(sideInput.map(item => item.type ?? item.role)).toEqual([
			"user",
			"message",
			"configuration_update",
			"user",
			"message",
			"configuration_update",
			"user",
		]);
		expect(sideInput[2]).toEqual(update("high"));
		expect(sideInput[5]).toEqual(update("medium"));
		expect(parent).toEqual(parentSnapshot);
		expect(states.has(keyOf("parent:side:1"))).toBe(false);

		// Fork of the session itself reads a copy of its current state and never
		// writes its own transitions back.
		const fork = resolveOpenAIEffortControlState(states, keyOf, "parent", undefined, true, states);
		expect(fork).not.toBe(parent);
		expect(fork.sessionId).toBe("parent");
		const forkInput: TestItem[] = [
			user("one"),
			assistant("msg_1", "a"),
			user("two"),
			assistant("msg_2", "b"),
			user("fork"),
		];
		expect(planStableOpenAIEffort(fork, forkInput, "max")).toBe("low");
		expect(forkInput[5]).toEqual(update("max"));
		expect(parent).toEqual(parentSnapshot);

		releaseOpenAIEffortControlSession(states, "parent");
		expect(states.has(keyOf("parent"))).toBe(false);
		expect(states.has(keyOf("other"))).toBe(true);
	});
});

describe("openai-codex configuration_update", () => {
	const TEST_INSTALLATION_ID = "00000000-0000-4000-8000-000000000001";

	beforeEach(() => {
		vi.spyOn(piUtils, "getInstallId").mockReturnValue(TEST_INSTALLATION_ID);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	function turnContext(messages: GenerateContext["messages"]): GenerateContext {
		return { systemPrompt: ["You are a helpful assistant."], messages };
	}

	const firstUser = { role: "user" as const, content: "one", timestamp: 1 };
	const firstAssistant = {
		role: "assistant" as const,
		content: [{ type: "text" as const, text: "a" }],
		api: "openai-codex-responses" as const,
		provider: "openai-codex",
		model: "gpt-6-astra",
		usage: {
			input: 1,
			output: 1,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 2,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop" as const,
		timestamp: 2,
	};
	const secondUser = { role: "user" as const, content: "two", timestamp: 3 };
	const secondAssistant = { ...firstAssistant, content: [{ type: "text" as const, text: "b" }], timestamp: 4 };
	const shape = (input: readonly { type?: string | null; role?: string | null }[] | undefined) =>
		(input ?? []).flatMap<unknown>(item =>
			item.type === "configuration_update" ? [item] : item.role === "user" ? ["user"] : [],
		);

	it("keeps reasoning.effort stable for gpt-6-astra and inserts the update before the new user turn", async () => {
		const model = createCodexModel("gpt-6-astra");
		const providerSessionState = new Map<string, ProviderSessionState>();
		const options = { apiKey: "token", sessionId: "astra-session", providerSessionState };

		const first = await buildTransformedCodexRequestBody(model, turnContext([firstUser]), {
			...options,
			reasoning: "low",
		});
		expect(first.reasoning?.effort).toBe("low");

		const second = await buildTransformedCodexRequestBody(
			model,
			turnContext([firstUser, firstAssistant, secondUser]),
			{ ...options, reasoning: "high" },
		);
		expect(second.reasoning?.effort).toBe("low");
		const input = second.input ?? [];
		const updateIndex = input.findIndex(item => item.type === "configuration_update");
		expect(updateIndex).toBeGreaterThan(0);
		expect(input[updateIndex]).toEqual(update("high"));
		expect(input[updateIndex + 1]?.role).toBe("user");
	});

	it("sends the changed effort at the request level for models without configuration_update", async () => {
		const model = createCodexModel("gpt-5.6-sol");
		const providerSessionState = new Map<string, ProviderSessionState>();
		const options = { apiKey: "token", sessionId: "sol-session", providerSessionState };

		await buildTransformedCodexRequestBody(model, turnContext([firstUser]), { ...options, reasoning: "low" });
		const second = await buildTransformedCodexRequestBody(
			model,
			turnContext([firstUser, firstAssistant, secondUser]),
			{ ...options, reasoning: "high" },
		);
		expect(second.reasoning?.effort).toBe("high");
		expect(second.input?.some(item => item.type === "configuration_update")).toBe(false);
	});

	it.each(["gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.3-astra"])(
		"enables configuration_update for %s through the GPT-6 compat family",
		async id => {
			const model = createCodexModel(id);
			expect(model.compat.supportsConfigurationUpdate).toBe(true);
			const options = {
				apiKey: "token",
				sessionId: `${id}-session`,
				providerSessionState: new Map<string, ProviderSessionState>(),
			};
			await buildTransformedCodexRequestBody(model, turnContext([firstUser]), { ...options, reasoning: "low" });
			const next = await buildTransformedCodexRequestBody(
				model,
				turnContext([firstUser, firstAssistant, secondUser]),
				{ ...options, reasoning: "high" },
			);
			expect(next.reasoning?.effort).toBe("low");
			expect(shape(next.input)).toEqual(["user", update("high"), "user"]);
		},
	);

	it("keeps the Codex request-level effort stable across low→high→low", async () => {
		const model = createCodexModel("gpt-6.3-astra");
		const options = {
			apiKey: "token",
			sessionId: "codex-tone",
			providerSessionState: new Map<string, ProviderSessionState>(),
		};
		const first = await buildTransformedCodexRequestBody(model, turnContext([firstUser]), {
			...options,
			reasoning: "low",
		});
		const second = await buildTransformedCodexRequestBody(
			model,
			turnContext([firstUser, firstAssistant, secondUser]),
			{ ...options, reasoning: "high" },
		);
		const third = await buildTransformedCodexRequestBody(
			model,
			turnContext([
				firstUser,
				firstAssistant,
				secondUser,
				secondAssistant,
				{ role: "user", content: "three", timestamp: 5 },
			]),
			{ ...options, reasoning: "low" },
		);

		expect(first.reasoning?.effort).toBe("low");
		expect(second.reasoning?.effort).toBe("low");
		expect(third.reasoning?.effort).toBe("low");
		expect(JSON.stringify(third.reasoning)).toBe(JSON.stringify(first.reasoning));
		expect(shape(third.input)).toEqual(["user", update("high"), "user", update("low"), "user"]);
	});

	it("replays the parent's updates for a side request without writing its own effort to the parent", async () => {
		const model = createCodexModel("gpt-6.3-astra");
		const providerSessionState = new Map<string, ProviderSessionState>();
		const parent = { apiKey: "token", sessionId: "parent", providerSessionState };
		const side = { ...parent, sessionId: "parent:side:1", parentSessionId: "parent" };
		const sidePrompt = { role: "user" as const, content: "side", timestamp: 5 };

		await buildTransformedCodexRequestBody(model, turnContext([firstUser]), {
			...parent,
			reasoning: "high",
		});
		const parentFollowUp = await buildTransformedCodexRequestBody(
			model,
			turnContext([firstUser, firstAssistant, secondUser]),
			{ ...parent, reasoning: "medium" },
		);
		const sideBody = await buildTransformedCodexRequestBody(
			model,
			turnContext([firstUser, firstAssistant, secondUser, secondAssistant, sidePrompt]),
			{ ...side, reasoning: "xhigh" },
		);
		const parentNext = await buildTransformedCodexRequestBody(
			model,
			turnContext([
				firstUser,
				firstAssistant,
				secondUser,
				secondAssistant,
				{ role: "user", content: "three", timestamp: 6 },
			]),
			{ ...parent, reasoning: "medium" },
		);

		expect(parentFollowUp.reasoning?.effort).toBe("high");
		expect(shape(parentFollowUp.input)).toEqual(["user", update("medium"), "user"]);
		expect(sideBody.reasoning?.effort).toBe("high");
		expect(shape(sideBody.input)).toEqual(["user", update("medium"), "user", update("xhigh"), "user"]);
		expect(parentNext.reasoning?.effort).toBe("high");
		expect(shape(parentNext.input)).toEqual(["user", update("medium"), "user", "user"]);
	});

	it("plans a fork against a copy of the session's updates and leaves the parent state untouched", async () => {
		const model = createCodexModel("gpt-6.3-astra");
		const providerSessionState = new Map<string, ProviderSessionState>();
		const parent = { apiKey: "token", sessionId: "parent", providerSessionState };
		await buildTransformedCodexRequestBody(model, turnContext([firstUser]), {
			...parent,
			reasoning: "high",
		});
		await buildTransformedCodexRequestBody(model, turnContext([firstUser, firstAssistant, secondUser]), {
			...parent,
			reasoning: "medium",
		});

		const forkBody = await buildTransformedCodexRequestBody(
			model,
			turnContext([
				firstUser,
				firstAssistant,
				secondUser,
				secondAssistant,
				{ role: "user", content: "fork", timestamp: 5 },
			]),
			{ ...parent, reasoning: "max", forkEffortControls: true },
		);
		expect(forkBody.reasoning?.effort).toBe("high");
		expect(shape(forkBody.input)).toEqual(["user", update("medium"), "user", update("max"), "user"]);

		const parentNext = await buildTransformedCodexRequestBody(
			model,
			turnContext([
				firstUser,
				firstAssistant,
				secondUser,
				secondAssistant,
				{ role: "user", content: "next", timestamp: 6 },
			]),
			{ ...parent, reasoning: "medium" },
		);
		expect(parentNext.reasoning?.effort).toBe("high");
		expect(shape(parentNext.input)).toEqual(["user", update("medium"), "user", "user"]);
	});

	it("reads the parent's updates from its own provider state when the side request has a separate map", async () => {
		const model = createCodexModel("gpt-6.3-astra");
		const parentState = new Map<string, ProviderSessionState>();
		const parent = { apiKey: "token", sessionId: "parent", providerSessionState: parentState };
		await buildTransformedCodexRequestBody(model, turnContext([firstUser]), {
			...parent,
			reasoning: "high",
		});
		await buildTransformedCodexRequestBody(model, turnContext([firstUser, firstAssistant, secondUser]), {
			...parent,
			reasoning: "medium",
		});

		const history = [firstUser, firstAssistant, secondUser, secondAssistant];
		const side = {
			apiKey: "token",
			sessionId: "capture",
			parentSessionId: "parent",
			providerSessionState: new Map<string, ProviderSessionState>(),
			reasoning: "medium" as const,
		};
		const detached = await buildTransformedCodexRequestBody(
			model,
			turnContext([...history, { role: "user", content: "side", timestamp: 5 }]),
			side,
		);
		const linked = await buildTransformedCodexRequestBody(
			model,
			turnContext([...history, { role: "user", content: "side", timestamp: 5 }]),
			{ ...side, parentProviderSessionState: parentState },
		);

		expect(detached.reasoning?.effort).toBe("medium");
		expect(shape(detached.input)).toEqual(["user", "user", "user"]);
		expect(linked.reasoning?.effort).toBe("high");
		expect(shape(linked.input)).toEqual(["user", update("medium"), "user", "user"]);
	});

	it.each([
		["default custom proxy", { provider: "cc-switch", baseUrl: "http://127.0.0.1:8080/v1" }, false],
		["official opt-out", { compat: { supportsConfigurationUpdate: false } }, false],
		[
			"explicit proxy opt-in",
			{
				provider: "cc-switch",
				baseUrl: "http://127.0.0.1:8080/v1",
				compat: { supportsConfigurationUpdate: true },
			},
			true,
		],
	] as const)("honors compat overrides on Codex for %s", async (_name, spec, emitsUpdate) => {
		const model = createCodexModel("gpt-6.3-astra", spec);
		const options = {
			apiKey: "token",
			sessionId: "codex",
			providerSessionState: new Map<string, ProviderSessionState>(),
		};
		await buildTransformedCodexRequestBody(model, turnContext([firstUser]), {
			...options,
			reasoning: "low",
		});
		const next = await buildTransformedCodexRequestBody(model, turnContext([firstUser, firstAssistant, secondUser]), {
			...options,
			reasoning: "high",
		});
		expect(next.reasoning?.effort).toBe(emitsUpdate ? "low" : "high");
		expect(shape(next.input)).toEqual(emitsUpdate ? ["user", update("high"), "user"] : ["user", "user"]);
	});
});

describe("openai-responses configuration_update", () => {
	const model: Model<"openai-responses"> = buildModel({
		id: "gpt-6-astra",
		name: "GPT-6 Astra",
		api: "openai-responses",
		provider: "openai",
		baseUrl: "https://api.openai.com/v1",
		reasoning: true,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 272_000,
		maxTokens: 128_000,
	});

	function sse(id: string): Response {
		const events = [
			{ type: "response.created", response: { id, status: "in_progress" } },
			{
				type: "response.output_item.done",
				item: {
					type: "message",
					id: `msg_${id}`,
					role: "assistant",
					status: "completed",
					content: [{ type: "output_text", text: "Hello" }],
				},
			},
			{
				type: "response.completed",
				response: {
					id,
					status: "completed",
					usage: {
						input_tokens: 5,
						output_tokens: 3,
						total_tokens: 8,
						input_tokens_details: { cached_tokens: 0 },
					},
				},
			},
		];
		return new Response(`${events.map(event => `data: ${JSON.stringify(event)}`).join("\n\n")}\n\n`, {
			status: 200,
			headers: { "content-type": "text/event-stream" },
		});
	}

	it("pins the request-level effort and replays the update on the platform Responses endpoint", async () => {
		const providerSessionState = new Map<string, ProviderSessionState>();
		const bodies: Array<Record<string, unknown>> = [];
		const fetchMock: FetchImpl = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
			bodies.push(typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {});
			return sse(`resp_${bodies.length}`);
		});
		const run = (context: GenerateContext, reasoning: "low" | "high") =>
			streamOpenAIResponses(model, context, {
				apiKey: "test-key",
				fetch: fetchMock,
				providerSessionState,
				sessionId: "astra-responses-session",
				reasoning,
			}).result();

		const firstUser = { role: "user" as const, content: "first", timestamp: 1 };
		const firstResponse = await run({ systemPrompt: ["stable system"], messages: [firstUser] }, "low");
		await run(
			{
				systemPrompt: ["stable system"],
				messages: [firstUser, firstResponse, { role: "user", content: "second", timestamp: 2 }],
			},
			"high",
		);

		expect(bodies).toHaveLength(2);
		expect(bodies[0]?.reasoning).toEqual({ effort: "low", summary: "auto" });
		expect(bodies[1]?.reasoning).toEqual({ effort: "low", summary: "auto" });
		const input = bodies[1]?.input;
		if (!Array.isArray(input)) throw new Error("expected input array");
		const updateIndex = input.findIndex(item => item.type === "configuration_update");
		expect(input[updateIndex]).toEqual(update("high"));
		expect(input[updateIndex + 1]?.role).toBe("user");
	});

	it("keeps the top-level effort byte-stable across a GPT-6.3 low→high→low session", async () => {
		const astra = getBundledModel<"openai-responses">("openai", "gpt-6.3-astra");
		expect(astra.compat.supportsConfigurationUpdate).toBe(true);
		const providerSessionState = new Map<string, ProviderSessionState>();
		const bodies: Array<Record<string, unknown>> = [];
		const fetchMock: FetchImpl = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
			bodies.push(typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {});
			return sse(`resp_${bodies.length}`);
		});
		const run = (messages: GenerateContext["messages"], reasoning: "low" | "high") =>
			streamOpenAIResponses(
				astra,
				{ systemPrompt: ["stable system"], messages },
				{
					apiKey: "test-key",
					fetch: fetchMock,
					providerSessionState,
					sessionId: "gpt63-session",
					reasoning,
					statefulResponses: false,
				},
			).result();

		const user = (content: string, timestamp: number) => ({ role: "user" as const, content, timestamp });
		const first = await run([user("first", 1)], "low");
		const second = await run([user("first", 1), first, user("second", 2)], "high");
		await run([user("first", 1), first, user("second", 2), second, user("third", 3)], "low");

		expect(bodies).toHaveLength(3);
		const reasoningBytes = bodies.map(body => JSON.stringify(body.reasoning));
		expect(reasoningBytes).toEqual([
			JSON.stringify({ effort: "low", summary: "auto" }),
			reasoningBytes[0],
			reasoningBytes[0],
		]);
		const secondInput = bodies[1]?.input;
		if (!Array.isArray(secondInput)) throw new Error("expected input array");
		expect(secondInput.filter(item => item.type === "configuration_update")).toEqual([update("high")]);
		expect(secondInput[secondInput.length - 1]?.role).toBe("user");
		const thirdInput = bodies[2]?.input;
		if (!Array.isArray(thirdInput)) throw new Error("expected input array");
		expect(thirdInput.filter(item => item.type === "configuration_update")).toEqual([update("high"), update("low")]);
	});

	it("plans a fork of a Responses session against a copy and leaves the parent baseline intact", async () => {
		const providerSessionState = new Map<string, ProviderSessionState>();
		const bodies: Array<Record<string, unknown>> = [];
		const fetchMock: FetchImpl = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
			bodies.push(typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {});
			return sse(`resp_${bodies.length}`);
		});
		const baseOptions = {
			apiKey: "test-key",
			fetch: fetchMock,
			providerSessionState,
			sessionId: "fork-session",
			statefulResponses: false,
		};
		const user = (content: string, timestamp: number) => ({ role: "user" as const, content, timestamp });
		const run = (
			messages: GenerateContext["messages"],
			reasoning: "high" | "medium" | "max",
			forkEffortControls?: boolean,
		) =>
			streamOpenAIResponses(
				model,
				{ systemPrompt: ["stable system"], messages },
				{ ...baseOptions, reasoning, ...(forkEffortControls ? { forkEffortControls: true } : {}) },
			).result();

		const first = await run([user("first", 1)], "high");
		const second = await run([user("first", 1), first, user("second", 2)], "medium");
		await run([user("first", 1), first, user("second", 2), second, user("fork", 3)], "max", true);
		await run([user("first", 1), first, user("second", 2), second, user("next", 4)], "medium");

		const forkInput = bodies[2]?.input;
		if (!Array.isArray(forkInput)) throw new Error("expected input array");
		expect(bodies[2]?.reasoning).toEqual({ effort: "high", summary: "auto" });
		expect(forkInput.filter(item => item.type === "configuration_update")).toEqual([update("medium"), update("max")]);
		const parentNextInput = bodies[3]?.input;
		if (!Array.isArray(parentNextInput)) throw new Error("expected input array");
		expect(bodies[3]?.reasoning).toEqual({ effort: "high", summary: "auto" });
		expect(parentNextInput.filter(item => item.type === "configuration_update")).toEqual([update("medium")]);
	});

	it("honors proxy compat overrides and skips configuration_update in pro mode", async () => {
		const makeModel = (
			compat: ModelSpec<"openai-responses">["compat"] | undefined,
			options?: { reasoningMode?: "pro" },
		): Model<"openai-responses"> =>
			buildModel({
				id: "gpt-6.3-astra",
				name: "GPT-6.3 Astra",
				api: "openai-responses",
				provider: "astra-proxy",
				baseUrl: "https://proxy.example.com/v1",
				reasoning: true,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 272_000,
				maxTokens: 128_000,
				compat,
				...options,
			} as ModelSpec<"openai-responses">);
		const cases: Array<{
			name: string;
			proxyModel: Model<"openai-responses">;
			second: "low" | "high";
			emitsUpdate: boolean;
		}> = [
			{ name: "default proxy", proxyModel: makeModel(undefined), second: "high", emitsUpdate: false },
			{
				name: "disabled",
				proxyModel: makeModel({ supportsConfigurationUpdate: false }),
				second: "high",
				emitsUpdate: false,
			},
			{
				name: "explicitly enabled",
				proxyModel: makeModel({ supportsConfigurationUpdate: true }),
				second: "low",
				emitsUpdate: true,
			},
			{
				name: "pro mode",
				proxyModel: makeModel({ supportsConfigurationUpdate: true }, { reasoningMode: "pro" }),
				second: "high",
				emitsUpdate: false,
			},
		];
		for (const testCase of cases) {
			const providerSessionState = new Map<string, ProviderSessionState>();
			const bodies: Array<Record<string, unknown>> = [];
			const fetchMock: FetchImpl = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
				bodies.push(typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {});
				return sse(`proxy_${bodies.length}`);
			});
			const run = (messages: GenerateContext["messages"], reasoning: "medium" | "low" | "high") =>
				streamOpenAIResponses(
					testCase.proxyModel,
					{ systemPrompt: ["stable system"], messages },
					{
						apiKey: "test-key",
						fetch: fetchMock,
						providerSessionState,
						sessionId: "proxy-session",
						reasoning,
					},
				).result();
			const firstUser = { role: "user" as const, content: "first", timestamp: 1 };
			const firstResponse = await run([firstUser], "medium");
			await run([firstUser, firstResponse, { role: "user", content: "second", timestamp: 2 }], testCase.second);
			expect(bodies, testCase.name).toHaveLength(2);
			expect((bodies[0]?.reasoning as { effort?: string } | undefined)?.effort, testCase.name).toBe("medium");
			expect((bodies[1]?.reasoning as { effort?: string } | undefined)?.effort, testCase.name).toBe(
				testCase.emitsUpdate ? "medium" : testCase.second,
			);
			const input = bodies[1]?.input;
			if (!Array.isArray(input)) throw new Error("expected input array");
			const updates = input.filter(item => item.type === "configuration_update");
			expect(updates, testCase.name).toEqual(testCase.emitsUpdate ? [update("low")] : []);
		}
	});
});
