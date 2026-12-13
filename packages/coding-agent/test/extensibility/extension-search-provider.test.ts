import { afterEach, describe, expect, it } from "bun:test";
import { loadExtensionFromFactory } from "@musepi/pi-coding-agent/extensibility/extensions/loader";
import type { ExtensionRuntime, PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import { hostScope } from "@musepi/pi-coding-agent/extensibility/plugins/runtime/host-root";
import { resolveProviderCandidates } from "@musepi/pi-coding-agent/web/search/provider";
import type { SearchProvider } from "@musepi/pi-coding-agent/web/search/providers/base";
import { getRegisteredSearchProvider, releaseSearchProviders } from "@musepi/pi-coding-agent/web/search/registry";
import { asDynamicSearchProviderId, type SearchResponse } from "@musepi/pi-coding-agent/web/search/types";

const EXTENSION = "search-provider-test-extension";
const OTHER_EXTENSION = "search-provider-test-other";
const PROVIDER_ID = "plugin-search";

function stubProvider(): SearchProvider {
	return {
		id: asDynamicSearchProviderId(PROVIDER_ID),
		label: "Plugin Search",
		isAvailable: () => true,
		isExplicitlyAvailable: () => true,
		search: async (): Promise<SearchResponse> => ({
			provider: asDynamicSearchProviderId(PROVIDER_ID),
			sources: [],
		}),
	};
}

async function loadPlugin(factory: (pi: PluginAPI) => void, name = EXTENSION) {
	// The bus must hang under the process root (hostScope), like the real
	// runtime's default: root services are installed there, so a bare
	// `new Context()` tree cannot inject any of them.
	const eventBus = hostScope() as never;
	const runtime = {
		eventBus,
		pendingProviderRegistrations: [],
		pendingMediaProviderRegistrations: [],
		pendingDesignSystemRegistrations: [],
	} as unknown as ExtensionRuntime;
	return loadExtensionFromFactory(factory, process.cwd(), eventBus, runtime, name);
}

afterEach(() => {
	releaseSearchProviders(EXTENSION);
	releaseSearchProviders(OTHER_EXTENSION);
});

describe("ExtensionAPI.registerSearchProvider", () => {
	it("registers a plugin provider that joins the search chain and releases with its extension", async () => {
		const extension = await loadPlugin(pi => {
			expect(pi.search.register({ id: PROVIDER_ID, label: "Plugin Search", factory: stubProvider })).toEqual({
				id: PROVIDER_ID,
			});
			// Built-ins are shipped providers, not extension-owned registrations.
			expect(pi.search.unregister("deepseek")).toBe(false);
		});

		expect(getRegisteredSearchProvider(PROVIDER_ID)).toMatchObject({ label: "Plugin Search", builtin: false });
		expect(resolveProviderCandidates().at(-1)?.id).toBe(asDynamicSearchProviderId(PROVIDER_ID));

		expect(releaseSearchProviders(EXTENSION, extension)).toEqual([PROVIDER_ID]);
		expect(getRegisteredSearchProvider(PROVIDER_ID)).toBeUndefined();
		expect(resolveProviderCandidates().map(candidate => candidate.id)).not.toContain(PROVIDER_ID);
	});

	it("rejects another extension's id and only removes what it owns", async () => {
		let ownerApi: PluginAPI | undefined;
		let otherApi: PluginAPI | undefined;
		await loadPlugin(pi => {
			ownerApi = pi;
			pi.search.register({ id: PROVIDER_ID, label: "Plugin Search", factory: stubProvider });
		});
		await loadPlugin(pi => {
			otherApi = pi;
		}, OTHER_EXTENSION);

		expect(() => otherApi?.search.register({ id: PROVIDER_ID, label: "Hijack", factory: stubProvider })).toThrow(
			/already registered by another owner/,
		);
		expect(otherApi?.search.unregister(PROVIDER_ID)).toBe(false);
		expect(getRegisteredSearchProvider(PROVIDER_ID)?.label).toBe("Plugin Search");

		expect(ownerApi?.search.unregister(PROVIDER_ID)).toBe(true);
		expect(getRegisteredSearchProvider(PROVIDER_ID)).toBeUndefined();
	});
});
