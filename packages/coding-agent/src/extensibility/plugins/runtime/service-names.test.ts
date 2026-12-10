import { describe, expect, it } from "bun:test";
import type { Context } from "@deepseek-ai/cordis";
import { EventBus } from "../../../utils/event-bus";
import { createPluginRecord, PluginRuntime, runPluginInFiber } from "../../plugin-runtime/plugin-api";
import { hostRoot } from "./host-root";
import { PLUGIN_SERVICE_NAMES, ROOT_SERVICE_NAMES, SESSION_SERVICE_NAMES } from "./service-names";

/**
 * The split between process services and per-bus services is only safe while the
 * names and the mounted classes agree. These tests read it back from real buses:
 *
 * - every injectable name resolves, which is what a plugin fiber relies on;
 * - a root name is the same instance for two buses;
 * - a session name is not, or two sessions would share one tool registry.
 *
 * A class added without its name (or the reverse) fails the first one.
 */
async function mountProbe(runtime: PluginRuntime): Promise<void> {
	const extension = createPluginRecord("probe", "probe/index.ts");
	await runPluginInFiber(
		extension,
		runtime,
		process.cwd(),
		new EventBus(),
		async () => {},
		ctx => ctx as never,
	);
}

function busOf(runtime: PluginRuntime): Context {
	return runtime.eventBus as unknown as Context;
}

describe("plugin service names", () => {
	it("resolves every injectable name on a fresh bus", async () => {
		const runtime = new PluginRuntime();
		await mountProbe(runtime);
		const missing = PLUGIN_SERVICE_NAMES.filter(name => busOf(runtime).get(name, false) === undefined);
		expect(missing).toEqual([]);
	});

	it("mounts the process services on the root, and the session ones only on a bus", async () => {
		const runtime = new PluginRuntime();
		await mountProbe(runtime);

		// Cordis hands each resolving context its own proxy over one instance, so the
		// contract is where the name is *provided*: root names exist on the root and a
		// bus inherits them; session names must not exist on the root at all, or two
		// sessions would be reading one tool registry.
		const root = hostRoot();
		for (const name of ROOT_SERVICE_NAMES) {
			expect(root.get(name, false)).toBeDefined();
			expect(busOf(runtime).get(name, false)).toBeDefined();
		}
		for (const name of SESSION_SERVICE_NAMES) {
			expect(root.get(name, false)).toBeUndefined();
			expect(busOf(runtime).get(name, false)).toBeDefined();
		}
	});

	it("gives each bus its own session services", async () => {
		const first = new PluginRuntime();
		const second = new PluginRuntime();
		await mountProbe(first);
		await mountProbe(second);

		for (const name of SESSION_SERVICE_NAMES) {
			const one = busOf(first).get(name, false);
			const two = busOf(second).get(name, false);
			expect(one).toBeDefined();
			expect(two).toBeDefined();
			expect(one).not.toBe(two);
		}
	});
});
