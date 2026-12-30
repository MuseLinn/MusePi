import { describe, expect, it } from "bun:test";
import type { Api, Model } from "@musepi/pi-ai";
import { buildGithubSummarySystemPrompt } from "../../src/daemon/services/github-service";
import { isRetryableSummaryError, resolveSessionSummaryModelChain } from "../../src/session/summary-model";

const mkModel = (provider: string, id: string): Model<Api> =>
	({
		provider,
		id,
		name: id,
		api: "openai-completions",
		baseUrl: "",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128000,
		maxTokens: 4096,
	}) as Model<Api>;

describe("resolveSessionSummaryModelChain", () => {
	it("deduplicates override → smol → tiny → default → fallback in priority order", () => {
		const mFree = mkModel("opencode", "deepseek-v4.1-flash-free");
		const mTiny = mkModel("openai", "gpt-5-mini");
		const mDefault = mkModel("anthropic", "claude-sonnet");
		const chain = resolveSessionSummaryModelChain({
			override: "@smol",
			roleCandidates: {
				smol: [mFree, mTiny],
				tiny: [mTiny],
				default: [mDefault],
			},
			fallback: mFree,
			available: [mFree, mTiny, mDefault],
			resolvePatternList: v => (v === "@smol" ? [mFree, mTiny] : []),
		});
		expect(chain.map(m => `${m.provider}/${m.id}`)).toEqual([
			"opencode/deepseek-v4.1-flash-free",
			"openai/gpt-5-mini",
			"anthropic/claude-sonnet",
		]);
	});

	it("classifies 429 / free usage limit / timeout errors as retryable", () => {
		expect(isRetryableSummaryError("429 Free usage limit reached (type=FreeUsageLimitError)")).toBe(true);
		expect(isRetryableSummaryError("503 Service Unavailable")).toBe(true);
		expect(isRetryableSummaryError("Request timed out")).toBe(true);
		expect(isRetryableSummaryError("invalid prompt schema")).toBe(false);
	});
});

describe("buildGithubSummarySystemPrompt", () => {
	it("adds a Simplified Chinese directive for zh-CN while keeping identifiers original", () => {
		const prompt = buildGithubSummarySystemPrompt("zh-CN");
		expect(prompt).toContain("Simplified Chinese (zh-CN)");
		expect(prompt).toContain("Keep code identifiers");
	});

	it("supports Traditional Chinese and ignores invalid locale tags", () => {
		expect(buildGithubSummarySystemPrompt("zh-TW")).toContain("Traditional Chinese (zh-TW)");
		expect(buildGithubSummarySystemPrompt("ja")).toContain('BCP-47 tag "ja"');
		expect(buildGithubSummarySystemPrompt("not valid!")).not.toContain("BCP-47 tag");
	});
});
