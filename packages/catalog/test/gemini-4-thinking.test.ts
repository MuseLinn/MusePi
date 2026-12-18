import { describe, expect, it } from "bun:test";
import { buildModel } from "@musepi/pi-catalog/build";
import { Effort } from "@musepi/pi-catalog/effort";
import { getSupportedEfforts, mapEffortToGoogleThinkingLevel } from "@musepi/pi-catalog/model-thinking";
import { getBundledModel } from "@musepi/pi-catalog/models";
import type { Api, ModelSpec } from "@musepi/pi-catalog/types";
import { applyGeneratedModelPolicies } from "../scripts/generated-policies";

function staleGemini4Model(
	provider: "google" | "google-vertex" | "openrouter",
	api: "google-generative-ai" | "google-vertex" | "openrouter",
	id: string,
) {
	return buildModel({
		id,
		name: id,
		provider,
		api,
		baseUrl: "https://example.com",
		reasoning: true,
		thinking: {
			mode: "budget",
			efforts: [Effort.Minimal, Effort.Low, Effort.Medium, Effort.High],
		},
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1_000_000,
		maxTokens: 32_000,
	} as never);
}

describe("Gemini 4 thinking metadata", () => {
	it("uses the native google-level ladder on Google and Vertex", () => {
		for (const provider of ["google", "google-vertex"] as const) {
			for (const id of ["gemini-4-argon", "gemini-4-carbon"]) {
				const model = getBundledModel(provider, id)!;
				expect(model.thinking).toEqual({
					mode: "google-level",
					efforts: [Effort.Low, Effort.Medium, Effort.High],
					requiresEffort: true,
				});
				expect(getSupportedEfforts(model)).toEqual([Effort.Low, Effort.Medium, Effort.High]);
				expect(getSupportedEfforts(model)).not.toContain(Effort.Minimal);
			}
			for (const id of ["gemini-4-hydrogen", "gemini-4-neon"]) {
				const model = getBundledModel(provider, id)!;
				expect(model.thinking).toEqual({
					mode: "google-level",
					efforts: [Effort.Low, Effort.Medium, Effort.High, Effort.XHigh],
					requiresEffort: true,
				});
				expect(mapEffortToGoogleThinkingLevel(Effort.XHigh, model)).toBe("xhigh");
			}
		}
	});

	it("keeps reseller ladders and modes untouched", () => {
		const openrouter = getBundledModel("openrouter", "google/gemini-4-argon")!;
		expect(openrouter.thinking?.mode).toBe("effort");
		expect(openrouter.thinking?.efforts).toEqual([Effort.Minimal, Effort.Low, Effort.Medium, Effort.High]);

		const cloudflare = getBundledModel("cloudflare-ai-gateway", "google/gemini-4-argon")!;
		expect(cloudflare.thinking?.mode).toBe("budget");
		expect(cloudflare.thinking?.efforts).toEqual([
			Effort.Minimal,
			Effort.Low,
			Effort.Medium,
			Effort.High,
			Effort.XHigh,
		]);

		const copilot = getBundledModel("github-copilot", "gemini-4-neon")!;
		expect(copilot.thinking?.mode).toBe("effort");
		expect(copilot.thinking?.efforts).toEqual([Effort.Minimal, Effort.Low, Effort.Medium, Effort.High]);
	});

	it("generator rebake replaces stale Gemini 4 budget metadata on Google and Vertex", () => {
		const specs: ModelSpec<Api>[] = [
			{
				id: "gemini-4-carbon",
				name: "Gemini 4 Carbon",
				provider: "google",
				api: "google-generative-ai",
				baseUrl: "https://example.com",
				reasoning: true,
				thinking: { mode: "budget", efforts: [Effort.Minimal, Effort.Low, Effort.Medium, Effort.High] },
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 1_000_000,
				maxTokens: 32_000,
			},
			{
				id: "gemini-4-neon",
				name: "Gemini 4 Neon",
				provider: "google-vertex",
				api: "google-vertex",
				baseUrl: "https://example.com",
				reasoning: true,
				thinking: { mode: "budget", efforts: [Effort.Minimal, Effort.Low, Effort.Medium, Effort.High] },
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 1_000_000,
				maxTokens: 32_000,
			},
		];
		applyGeneratedModelPolicies(specs);
		expect(specs[0]?.thinking).toEqual({
			mode: "google-level",
			efforts: [Effort.Low, Effort.Medium, Effort.High],
			requiresEffort: true,
		});
		expect(specs[1]?.thinking).toEqual({
			mode: "google-level",
			efforts: [Effort.Low, Effort.Medium, Effort.High, Effort.XHigh],
			requiresEffort: true,
		});
	});

	it("normalizes stale explicit Gemini 4 metadata only on direct Google transports", () => {
		const direct = staleGemini4Model("google", "google-generative-ai", "gemini-4-neon");
		expect(direct.thinking).toEqual({
			mode: "google-level",
			efforts: [Effort.Low, Effort.Medium, Effort.High, Effort.XHigh],
			requiresEffort: true,
		});

		const reseller = staleGemini4Model("openrouter", "openrouter", "google/gemini-4-argon");
		expect(reseller.thinking).toEqual({
			mode: "budget",
			efforts: [Effort.Minimal, Effort.Low, Effort.Medium, Effort.High],
		});
	});

	it("keeps a future gemini-4-pro on the Pro low/high ladder", () => {
		const pro = buildModel({
			id: "gemini-4-pro",
			name: "Gemini 4 Pro",
			provider: "google-vertex",
			api: "google-vertex",
			baseUrl: "https://example.com",
			reasoning: true,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 1_000_000,
			maxTokens: 32_000,
		} as never);
		expect(pro.thinking).toEqual({
			mode: "google-level",
			efforts: [Effort.Low, Effort.High],
			requiresEffort: true,
		});
	});

	it("maps collapsed minimal+low routing to LOW instead of MINIMAL", () => {
		const collapsed = buildModel({
			id: "gemini-3.7-flash",
			name: "Gemini 3.7 Flash",
			provider: "google",
			api: "google-generative-ai",
			baseUrl: "https://example.com",
			reasoning: true,
			thinking: {
				mode: "google-level",
				efforts: [Effort.Minimal, Effort.Low, Effort.Medium, Effort.High],
				effortRouting: { minimal: "gemini-3.7-flash-low", low: "gemini-3.7-flash-low" },
			},
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 1_000_000,
			maxTokens: 32_000,
		} as never);
		expect(mapEffortToGoogleThinkingLevel(Effort.Minimal, collapsed)).toBe("LOW");
		expect(mapEffortToGoogleThinkingLevel(Effort.Minimal)).toBe("MINIMAL");
	});
});
