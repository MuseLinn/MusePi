/**
 * Anthropic prompt caching must anchor on the tool definitions.
 *
 * This is the one optimisation that fails silently. A breakpoint in the wrong
 * place costs nothing detectable: requests succeed, answers are identical, and
 * the only evidence is a `cache_read_input_tokens` of zero turn after turn —
 * which shows up as latency and bill, never as an error. So the placement is
 * asserted directly rather than inferred from a passing request.
 *
 * The failure this was written for: the implementation spent its breakpoints on
 * the last one or two messages only. Those change on every turn by construction,
 * so they can never be a hit — and because Anthropic's cache is prefix-based,
 * putting them there left the tool schemas (the largest stable part of a coding
 * request) BEFORE the breakpoint, outside the cache, paying full prefill on
 * every call.
 *
 * System blocks are deliberately NOT anchored: two alignment tests pin that
 * shape. See the note on `applyStablePrefixCaching`.
 */
import { describe, expect, test } from "bun:test";
import { applyPromptCachingForTests } from "../src/providers/anthropic";

type AnyBlock = {
	type?: string;
	text?: string;
	name?: string;
	description?: string;
	input_schema?: unknown;
	cache_control?: unknown;
};

const control = { type: "ephemeral" } as const;

function request(overrides: {
	system?: AnyBlock[];
	tools?: AnyBlock[];
	messages?: Array<{ role: string; content: unknown }>;
}): Parameters<typeof applyPromptCachingForTests>[0] {
	return {
		model: "claude-sonnet-4-5",
		max_tokens: 4096,
		system: overrides.system ?? [{ type: "text", text: "you are a coding agent" }],
		tools: overrides.tools ?? [{ name: "read", description: "Read a file", input_schema: { type: "object" } }],
		messages: overrides.messages ?? [{ role: "user", content: "hello" }],
	} as never;
}

describe("anthropic prompt caching", () => {
	test("anchors a breakpoint on the last tool definition", () => {
		const params = request({
			tools: [
				{ name: "a", description: "a", input_schema: { type: "object" } },
				{ name: "b", description: "b", input_schema: { type: "object" } },
			],
		});
		applyPromptCachingForTests(params, control);
		const tools = params.tools as AnyBlock[];
		// Only the LAST one: a breakpoint mid-list would cache a prefix that
		// changes whenever a tool is added.
		expect(tools.at(-1)?.cache_control).toEqual(control);
		expect(tools[0]?.cache_control).toBeUndefined();
	});

	test("leaves system blocks alone — the alignment contract pins that shape", () => {
		const params = request({});
		applyPromptCachingForTests(params, control);
		// This is the deliberate half. If it ever flips, `anthropic-alignment`
		// ("leaves system blocks uncached on API-key requests") breaks, and that
		// test is the record of the decision.
		expect((params.system as AnyBlock[]).every(block => block.cache_control == null)).toBe(true);
	});

	test("OAuth requests get no stable-prefix breakpoint at all", () => {
		// The OAuth payload is byte-aligned with the official client; an extra
		// field anywhere is a fingerprint difference.
		const params = request({});
		applyPromptCachingForTests(params, control, true);
		expect((params.tools as AnyBlock[]).at(-1)?.cache_control).toBeUndefined();
	});

	test("an existing breakpoint on the same tool is not doubled", () => {
		// A second cache_control on one block is a 400, so the guard has to be
		// per-block rather than per-request.
		const params = request({
			tools: [{ name: "read", description: "r", input_schema: {}, cache_control: control }],
		});
		applyPromptCachingForTests(params, control);
		expect((params.tools as AnyBlock[]).length).toBe(1);
	});

	test("no cacheControl configured means no breakpoints at all", () => {
		const params = request({});
		applyPromptCachingForTests(params, undefined);
		expect((params.tools as AnyBlock[]).at(-1)?.cache_control).toBeUndefined();
	});

	test("an empty tool list is left alone", () => {
		const params = request({ tools: [] });
		expect(() => applyPromptCachingForTests(params, control)).not.toThrow();
	});
});
