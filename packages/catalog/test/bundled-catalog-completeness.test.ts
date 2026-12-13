import { describe, expect, test } from "bun:test";
import { getBundledModels, getBundledProviders } from "../src/models";
import modelsJson from "../src/models.json";
import { PROVIDER_DESCRIPTORS } from "../src/provider-models/descriptors";

/**
 * The bundled catalog is what the provider cards and boot-time defaults read
 * before any credential exists. A registered provider with no bundled rows
 * therefore renders as an empty card even though it is perfectly discoverable
 * once logged in (Command Code was exactly that: dynamic-only at runtime, no
 * stencil mapping, no seed — so `models.json` never carried it).
 *
 * Exemptions are the generator's own policies, mirrored here:
 * - discovery-only local servers (ollama/vllm/lm-studio/litellm) never bundle;
 * - credential/namespace-scoped catalogs (devin, sambanova) cannot bundle an
 *   account-independent list;
 * - siliconflow* deliberately bundles nothing — its live endpoint decides
 *   which models exist (see SILICONFLOW_MODELS_DEV_DESCRIPTORS).
 */
const BUNDLE_EXEMPT = new Set([
	"ollama",
	"vllm",
	"lm-studio",
	"litellm",
	"devin",
	"sambanova",
	"siliconflow",
	"siliconflow-cn",
]);

const bundled = modelsJson as Record<string, Record<string, unknown>>;

describe("bundled catalog completeness", () => {
	test("every non-exempt registered provider ships at least one bundled model", () => {
		const missing: string[] = [];
		for (const descriptor of PROVIDER_DESCRIPTORS) {
			if (BUNDLE_EXEMPT.has(descriptor.providerId)) continue;
			if (Object.keys(bundled[descriptor.providerId] ?? {}).length === 0) missing.push(descriptor.providerId);
		}
		expect(missing).toEqual([]);
	});

	test("command-code bundles its stencil catalog, including the default model", () => {
		const rows = bundled["command-code"] ?? {};
		expect(Object.keys(rows).length).toBeGreaterThan(0);
		expect(rows["deepseek/deepseek-v4-flash"]).toBeDefined();
		// providers.list derives its api rows from exactly this pair, so the
		// unauthenticated card now lists models instead of an empty catalog.
		expect(getBundledProviders()).toContain("command-code");
		expect(getBundledModels("command-code").length).toBe(Object.keys(rows).length);
	});
});
