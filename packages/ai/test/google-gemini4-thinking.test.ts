import { describe, expect, it } from "bun:test";
import { Effort } from "@musepi/pi-ai";
import { buildGoogleGenerateContentParams } from "@musepi/pi-ai/providers/google-shared";
import { streamSimple } from "@musepi/pi-ai/stream";
import type { FetchImpl, GenerateContext, Model } from "@musepi/pi-ai/types";
import { buildModel } from "@musepi/pi-catalog/build";
import { getBundledModel } from "@musepi/pi-catalog/models";

const context: GenerateContext = {
	messages: [{ role: "user", content: "hello", timestamp: 1 }],
};

function sseStop(): Response {
	const chunk = {
		candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }],
		usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
	};
	return new Response(`data: ${JSON.stringify(chunk)}\n\n`, {
		status: 200,
		headers: { "content-type": "text/event-stream" },
	});
}

async function captureBody(model: Model, reasoning: Effort): Promise<Record<string, any>> {
	let body: Record<string, any> | undefined;
	const fetch: FetchImpl = async (_url, init) => {
		body = JSON.parse(String(init?.body)) as Record<string, any>;
		return sseStop();
	};
	await streamSimple(model, context, { apiKey: "test-key", reasoning, fetch }).result();
	if (!body) throw new Error("request body was not captured");
	return body;
}

describe("Gemini 4 wire thinking", () => {
	it.each([
		["google", "gemini-4-argon", Effort.Low, "LOW"],
		["google", "gemini-4-argon", Effort.Medium, "MEDIUM"],
		["google", "gemini-4-argon", Effort.High, "HIGH"],
		["google", "gemini-4-hydrogen", Effort.XHigh, "xhigh"],
		["google-vertex", "gemini-4-neon", Effort.Low, "LOW"],
		["google-vertex", "gemini-4-neon", Effort.Medium, "MEDIUM"],
		["google-vertex", "gemini-4-neon", Effort.High, "HIGH"],
		["google-vertex", "gemini-4-neon", Effort.XHigh, "xhigh"],
	] as const)("%s/%s at %s sends thinkingLevel=%s without thinkingBudget", async (provider, id, reasoning, level) => {
		const model = getBundledModel(provider, id)!;
		const body = await captureBody(model, reasoning);
		const cfg = body.generationConfig?.thinkingConfig;
		expect(cfg?.thinkingLevel).toBe(level);
		expect(cfg).not.toHaveProperty("thinkingBudget");
		expect(JSON.stringify(body)).not.toContain("MINIMAL");
	});

	it("rejects minimal on a Gemini 4 ladder that does not expose it", () => {
		const model = getBundledModel("google", "gemini-4-argon")!;
		let called = false;
		const fetch: FetchImpl = async () => {
			called = true;
			return sseStop();
		};
		expect(() =>
			streamSimple(model, context, {
				apiKey: "test-key",
				reasoning: Effort.Minimal,
				fetch,
			}),
		).toThrow(/not supported/);
		expect(called).toBe(false);
	});
});

describe("Google streamFunctionCallArguments gating", () => {
	const tool = {
		name: "search",
		description: "Search",
		parameters: { type: "object", properties: {}, additionalProperties: false } as never,
	};
	const withTool: GenerateContext = { ...context, tools: [tool] };

	function paramsFor(model: Model, options: Record<string, unknown>) {
		return buildGoogleGenerateContentParams(model as Model<"google-vertex">, withTool, {
			apiKey: "fake",
			...options,
		} as never);
	}

	it("keeps the request body unchanged when the option is absent or false", () => {
		for (const [provider, id] of [
			["google-vertex", "gemini-4-neon"],
			["google", "gemini-4-neon"],
		] as const) {
			const model = getBundledModel(provider, id)!;
			const baseline = JSON.stringify(paramsFor(model, { toolChoice: "any" }));
			const explicitFalse = JSON.stringify(
				paramsFor(model, { toolChoice: "any", streamFunctionCallArguments: false }),
			);
			expect(explicitFalse).toBe(baseline);
			expect(JSON.parse(baseline).config.toolConfig).toEqual({ functionCallingConfig: { mode: "ANY" } });
		}
	});

	it("opts in only on Vertex Gemini 3+ except 3.1 Flash-Lite", () => {
		const vertexNeon = getBundledModel("google-vertex", "gemini-4-neon")!;
		const vertexLite = getBundledModel("google-vertex", "gemini-3.1-flash-lite")!;
		const vertexOld = buildModel({
			id: "gemini-2.5-pro",
			name: "Gemini 2.5 Pro",
			api: "google-vertex",
			provider: "google-vertex",
			baseUrl: "https://example.com",
			reasoning: true,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 1_000_000,
			maxTokens: 32_000,
		});
		const geminiApiNeon = getBundledModel("google", "gemini-4-neon")!;

		const opts = { streamFunctionCallArguments: true };
		expect(paramsFor(vertexNeon, { ...opts, toolChoice: "any" }).config!.toolConfig).toEqual({
			functionCallingConfig: { mode: "ANY", streamFunctionCallArguments: true },
		});
		expect(paramsFor(vertexNeon, opts).config!.toolConfig).toEqual({
			functionCallingConfig: { streamFunctionCallArguments: true },
		});
		expect(paramsFor(vertexNeon, { ...opts, toolChoice: "none" }).config!.toolConfig).toEqual({
			functionCallingConfig: { mode: "NONE" },
		});
		expect(paramsFor(vertexLite, opts).config!.toolConfig).toBeUndefined();
		expect(paramsFor(vertexOld, opts).config!.toolConfig).toBeUndefined();
		expect(paramsFor(geminiApiNeon, opts).config!.toolConfig).toBeUndefined();
	});

	it("surfaces the opt-in through streamSimple without altering default bodies", async () => {
		const model = getBundledModel("google-vertex", "gemini-4-neon")!;
		const toolContext = { ...context, tools: [tool] };
		let baselineBody: Record<string, any> | undefined;
		let streamedBody: Record<string, any> | undefined;
		const fetch: FetchImpl = async (_url, init) => {
			const parsed = JSON.parse(String(init?.body)) as Record<string, any>;
			if (baselineBody === undefined) baselineBody = parsed;
			else streamedBody = parsed;
			return sseStop();
		};
		const options = { apiKey: "test-key", reasoning: Effort.High, fetch };
		await streamSimple(model, toolContext, options).result();
		await streamSimple(model, toolContext, { ...options, streamFunctionCallArguments: true }).result();
		expect(baselineBody?.toolConfig).toBeUndefined();
		expect(streamedBody?.toolConfig).toEqual({
			functionCallingConfig: { streamFunctionCallArguments: true },
		});
	});
});
