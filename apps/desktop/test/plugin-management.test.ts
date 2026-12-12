import { describe, expect, it } from "bun:test";
import {
	readPluginPackages,
	setPluginManagementEnabled,
} from "@musepi/client-ui-plugin-market/src/client/plugin-management";
import type { PluginPackageEntry } from "@musepi/client-ui-plugin-market/src/client/UnifiedPluginsView";

function row(management: "package" | "bundle"): PluginPackageEntry {
	return {
		name: "@demo/capability",
		version: "1.0.0",
		path: "/plugins/capability",
		scope: "user",
		enabled: false,
		description: null,
		icon: null,
		tools: 0,
		commands: 0,
		handlers: 0,
		management,
	};
}

describe("plugin management toggle", () => {
	it.each(["package", "bundle"] as const)("routes a %s through its owning composition", async management => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			async request(method: string, params: unknown) {
				calls.push({ method, params });
				return { ok: true, enabled: true };
			},
		};
		await setPluginManagementEnabled(rpc as never, row(management), true);
		expect(calls).toEqual([
			{
				method: management === "bundle" ? "bundles.setEnabled" : "plugins.setEnabled",
				params: { name: "@demo/capability", enabled: true },
			},
		]);
	});
});

describe("plugin package list read", () => {
	it("reads the plugins envelope the daemon actually answers", async () => {
		const calls: string[] = [];
		const rpc = {
			async request(method: string, params: unknown) {
				calls.push(method);
				expect(params).toEqual({});
				return { plugins: [row("package")] };
			},
		};
		const packages = await readPluginPackages(rpc as never);
		expect(calls).toEqual(["plugins.packages"]);
		expect(packages).toHaveLength(1);
	});

	it("returns an empty list rather than throwing when the daemon omits the field", async () => {
		const rpc = {
			async request() {
				return {};
			},
		};
		expect(await readPluginPackages(rpc as never)).toEqual([]);
	});
});
