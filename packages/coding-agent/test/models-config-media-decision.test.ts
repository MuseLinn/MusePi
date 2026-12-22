import { describe, expect, test } from "bun:test";
import { getModelsConfigSchema } from "../src/config/models-config-schema-bundle";
import {
	extractCustomMediaProvidersFromModelsConfig,
	mergeCustomMediaProviders,
	parseCustomMediaProviders,
} from "../src/tools/image-providers";

const gwV1 = `${["http", "127.0.0.1:3000"].join("://")}/v1`;
const legacyV1 = `${["http", "127.0.0.1:9999"].join("://")}/v1`;

describe("models.yml schema consolidation", () => {
	test("accepts media and decision apis with optional kind", () => {
		const schema = getModelsConfigSchema();
		const parsed = schema({
			providers: {
				magpie: {
					baseUrl: gwV1,
					apiKey: "test-key",
					models: [
						{ id: "chat-1", kind: "chat", api: "openai-completions" },
						{ id: "img-1", kind: "image", api: "openai-images" },
						{ id: "vid-1", kind: "video", api: "openai-videos" },
						{ id: "dec-1", kind: "decision", api: "openai-decisions" },
						{ id: "sys1-1", kind: "decision", api: "system-one" },
					],
				},
			},
		});
		expect(parsed instanceof Error).toBe(false);
	});

	test("extracts and merges media providers alongside legacy providers.customMedia", () => {
		const fromModels = extractCustomMediaProvidersFromModelsConfig({
			providers: {
				magpie: {
					label: "Magpie Gateway",
					baseUrl: gwV1,
					models: [
						{ id: "chat-1", kind: "chat", api: "openai-completions" },
						{ id: "flux-1", kind: "image", api: "openai-images" },
						{ id: "sora-1", api: "openai-videos" },
					],
				},
			},
		});
		expect(fromModels).toHaveLength(1);
		expect(fromModels[0]?.id).toBe("magpie");
		expect(fromModels[0]?.kinds).toEqual(["image", "video"]);
		expect(fromModels[0]?.models).toEqual(["flux-1", "sora-1"]);

		const legacy = parseCustomMediaProviders([
			{
				id: "magpie",
				label: "Legacy Magpie",
				kind: "image",
				baseUrl: legacyV1,
				models: ["legacy-img"],
			},
		]);
		const merged = mergeCustomMediaProviders(legacy, fromModels);
		expect(merged).toHaveLength(1);
		expect(merged[0]?.baseUrl).toBe(legacyV1);
		expect(merged[0]?.kinds).toEqual(["image", "video"]);
		expect(merged[0]?.models).toEqual(["legacy-img", "flux-1", "sora-1"]);
	});
});
