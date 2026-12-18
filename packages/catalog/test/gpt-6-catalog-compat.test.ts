import { describe, expect, it } from "bun:test";
import { buildModel } from "@musepi/pi-catalog/build";
import { buildOpenAIResponsesCompat } from "@musepi/pi-catalog/compat/openai";
import { getBundledModel } from "@musepi/pi-catalog/models";
import type { ModelSpec } from "@musepi/pi-catalog/types";

describe("GPT-6 catalog and compat", () => {
	it("bundles GPT-6.3 Astra for OpenAI and Codex with the documented windows and pricing", () => {
		const api = getBundledModel<"openai-responses">("openai", "gpt-6.3-astra");
		expect(api).toMatchObject({
			contextWindow: 272_000,
			maxContextWindow: 922_000,
			maxTokens: 128_000,
			input: ["text", "image"],
			cost: {
				input: 8,
				output: 40,
				cacheRead: 0.4,
				cacheWrite: 10,
				longContext: {
					inputThreshold: 272_000,
					input: 16,
					output: 60,
					cacheRead: 0.8,
					cacheWrite: 20,
				},
			},
			compat: { supportsConfigurationUpdate: true, uncachedInstructions: true },
		});
		expect(api.compat.supportsConfigurationUpdate).toBe(true);
		expect(api.compat.uncachedInstructions).toBe(true);

		const codex = getBundledModel<"openai-codex-responses">("openai-codex", "gpt-6.3-astra");
		expect(codex).toBeDefined();
		expect(codex.compat.supportsConfigurationUpdate).toBe(true);
		expect(codex.compat.uncachedInstructions).toBe(true);
		expect(codex).toMatchObject({
			api: "openai-codex-responses",
			baseUrl: "https://chatgpt.com/backend-api",
			contextWindow: 272_000,
			maxContextWindow: 922_000,
			maxTokens: 128_000,
			input: ["text", "image"],
			cost: { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 0 },
		});
		expect(codex.cost.longContext).toBeUndefined();
	});

	it("pins the GPT-6 family windows and keeps newer instruction caching scoped to 6.2+", () => {
		const flagsOf = (model: { compat?: unknown } | undefined) =>
			model?.compat as { supportsConfigurationUpdate?: boolean; uncachedInstructions?: boolean } | undefined;
		for (const [provider, id] of [
			["openai", "gpt-6-astra"],
			["openai", "gpt-6.2-astra"],
			["openai", "gpt-6.2-sol"],
			["openai-codex", "gpt-6-astra"],
		] as const) {
			const model = getBundledModel(provider, id);
			expect(model).toBeDefined();
			expect(model.contextWindow).toBe(272_000);
			expect(model.maxContextWindow).toBe(922_000);
			expect(flagsOf(model)?.supportsConfigurationUpdate).toBe(true);
			expect(model.input).toEqual(["text", "image"]);
		}

		expect(flagsOf(getBundledModel("openai", "gpt-6.2-astra"))?.uncachedInstructions).toBe(true);
		expect(flagsOf(getBundledModel("openai", "gpt-6.1-sol"))?.uncachedInstructions).toBe(false);
		expect(flagsOf(getBundledModel("openai", "gpt-6.1-sol"))?.supportsConfigurationUpdate).toBe(true);
		expect(getBundledModel("openai", "gpt-6.1-sol").maxContextWindow).toBe(922_000);
		expect(flagsOf(getBundledModel("openai", "gpt-5.6-sol"))?.supportsConfigurationUpdate).toBe(false);
		expect(flagsOf(getBundledModel("openai", "gpt-5.6-sol"))?.uncachedInstructions).toBe(false);
	});

	it("derives configuration_update and uncached instructions per host, model and explicit compat", () => {
		const compat = (spec: Partial<Parameters<typeof buildOpenAIResponsesCompat>[0]>) =>
			buildOpenAIResponsesCompat({
				id: "gpt-6.3-astra",
				provider: "openai",
				name: "GPT-6.3 Astra",
				baseUrl: "https://api.openai.com/v1",
				...spec,
			});

		expect(compat({})).toMatchObject({ supportsConfigurationUpdate: true, uncachedInstructions: true });
		expect(compat({ provider: "openai-codex", baseUrl: "https://chatgpt.com/backend-api" })).toMatchObject({
			supportsConfigurationUpdate: true,
			uncachedInstructions: true,
		});
		expect(
			compat({
				provider: "openrouter",
				baseUrl: "https://openrouter.ai/api/v1",
				id: "openai/gpt-6.3-astra",
			}),
		).toMatchObject({ supportsConfigurationUpdate: false, uncachedInstructions: true });
		expect(
			compat({
				provider: "factory-droid",
				baseUrl: "https://api.factory.ai/v1",
				id: "openai/gpt-6.3-astra",
			}).supportsConfigurationUpdate,
		).toBe(false);
		expect(
			compat({
				provider: "custom-proxy",
				baseUrl: "https://proxy.example.com/v1",
			}),
		).toMatchObject({ supportsConfigurationUpdate: false, uncachedInstructions: true });
		expect(
			compat({
				provider: "custom-proxy",
				baseUrl: "https://proxy.example.com/v1",
				compat: { supportsConfigurationUpdate: true, uncachedInstructions: false },
			}),
		).toMatchObject({ supportsConfigurationUpdate: true, uncachedInstructions: false });
		expect(compat({ compat: { supportsConfigurationUpdate: false, uncachedInstructions: false } })).toMatchObject({
			supportsConfigurationUpdate: false,
			uncachedInstructions: false,
		});
		expect(compat({ id: "gpt-6.1-sol" })).toMatchObject({
			supportsConfigurationUpdate: true,
			uncachedInstructions: false,
		});
		expect(compat({ id: "gpt-5.6-sol" })).toMatchObject({
			supportsConfigurationUpdate: false,
			uncachedInstructions: false,
		});
	});

	it("applies models.yml-style compat opt-outs through buildModel and keeps them on OpenRouter pseudo-models", () => {
		const baseSpec: ModelSpec<"openai-responses"> = {
			id: "gpt-6.3-astra",
			name: "GPT-6.3 Astra",
			api: "openai-responses",
			provider: "openai",
			baseUrl: "https://api.openai.com/v1",
			reasoning: true,
			input: ["text", "image"],
			cost: { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
			contextWindow: 272_000,
			maxContextWindow: 922_000,
			maxTokens: 128_000,
		};
		const optedOut = buildModel({ ...baseSpec, compat: { supportsConfigurationUpdate: false } });
		expect(optedOut.compat.supportsConfigurationUpdate).toBe(false);
		expect(optedOut.compat.uncachedInstructions).toBe(true);

		const openRouter = buildModel({
			id: "openai/gpt-6.3-astra",
			name: "OpenAI: GPT-6.3 Astra",
			api: "openrouter",
			provider: "openrouter",
			baseUrl: "https://openrouter.ai/api/v1",
			reasoning: true,
			input: ["text", "image"],
			cost: { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
			contextWindow: 1_050_000,
			maxTokens: 128_000,
		});
		expect(openRouter.compat.supportsConfigurationUpdate).toBe(false);
		expect(openRouter.compat.uncachedInstructions).toBe(true);
	});
});
