/**
 * `decideGroupRoute` is the fallback half of room routing: a configured
 * decision gateway answers first, and this is what runs when there is none.
 *
 * It has one contract worth pinning, and it was silently broken: the model
 * `pickDeciderModel` falls back to is the one the caller passes in, so a caller
 * that forgets it leaves every room without `groups.deciderModel` abstaining on
 * every message — no error, no log, just `null` forever. The first case here
 * fails if `currentModel` stops reaching `resolveModel`.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as ai from "@musepi/pi-ai";
import { decideGroupRoute } from "./model-decide";

type Model = { provider: string; id: string };

const ROOM_MODEL = { provider: "mock", id: "mock-model", api: "mock" } as never;
const OTHER_MODEL = { provider: "mock", id: "other-model", api: "mock" } as never;

let calls: Array<{ model: unknown; options: unknown }> = [];
let reply: string | null = "bot-a";

// A spy on the namespace, not `mock.module`: the module registry is global to
// the run, and replacing an entry leaks into every later file.
beforeEach(() => {
	calls = [];
	reply = "bot-a";
	spyOn(ai, "completeSimple").mockImplementation((async (model: unknown, _ctx: unknown, options: unknown) => {
		calls.push({ model, options });
		return {
			role: "assistant",
			content: [{ type: "text", text: reply ?? "" }],
			api: "mock",
			provider: "mock",
			model: "mock",
			usage: {},
			stopReason: reply === null ? "stop" : "stop",
		} as never;
	}) as never);
});

afterEach(() => {
	(ai.completeSimple as unknown as { mockRestore?: () => void }).mockRestore?.();
});

function registry(models: Model[]) {
	return {
		getAvailable: () => models,
		getApiKey: async () => "key",
		resolver: () => async () => "key",
	} as never;
}

function settings(deciderModel?: string) {
	return { get: (key: string) => (key === "groups.deciderModel" ? deciderModel : undefined) } as never;
}

describe("decideGroupRoute", () => {
	test("decides with the room's own model when no decider model is configured", async () => {
		const answer = await decideGroupRoute({
			prompt: "who answers?",
			registry: registry([ROOM_MODEL as never]),
			settings: settings(),
			currentModel: ROOM_MODEL as never,
		});
		expect(answer).toBe("bot-a");
		expect(calls).toHaveLength(1);
	});

	test("abstains when there is neither a configured nor a current model", async () => {
		// The shape the caller had before it passed the model through: no
		// configured decider, no fallback, so routing silently gives up.
		const answer = await decideGroupRoute({
			prompt: "who answers?",
			registry: registry([ROOM_MODEL as never]),
			settings: settings(),
		});
		expect(answer).toBeNull();
		expect(calls).toHaveLength(0);
	});

	test("a configured decider model wins over the room's current one", async () => {
		await decideGroupRoute({
			prompt: "who answers?",
			registry: registry([ROOM_MODEL as never, OTHER_MODEL as never]),
			settings: settings("mock/other-model"),
			currentModel: ROOM_MODEL as never,
		});
		expect(calls).toHaveLength(1);
		expect((calls[0]!.model as Model).id).toBe("other-model");
	});

	test("pins greedy decode, so routing does not sample an id outside the room", async () => {
		await decideGroupRoute({
			prompt: "who answers?",
			registry: registry([ROOM_MODEL as never]),
			settings: settings(),
			currentModel: ROOM_MODEL as never,
		});
		expect(calls).toHaveLength(1);
		expect((calls[0]!.options as { temperature?: number }).temperature).toBe(0);
	});

	test("an empty reply is no answer rather than an empty id", async () => {
		reply = "";
		const answer = await decideGroupRoute({
			prompt: "who answers?",
			registry: registry([ROOM_MODEL as never]),
			settings: settings(),
			currentModel: ROOM_MODEL as never,
		});
		expect(answer).toBeNull();
	});
});
