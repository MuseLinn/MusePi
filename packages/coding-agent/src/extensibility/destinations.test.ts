import { describe, expect, it } from "bun:test";
import { mergeDestinations } from "./destinations";
import type { ExtensionAPI, ExtensionRuntime } from "./extensions/types";
import { createPluginAPI, createPluginRecord, runPluginInFiber } from "./plugin-runtime/plugin-api";

const builtin = [{ id: "home", label: "rail sessions", icon: "chat-1", order: 0 }];

describe("mergeDestinations", () => {
	it("appends a plugin destination after the built-ins", () => {
		const merged = mergeDestinations(builtin, [{ id: "bot", label: "rail bot", icon: "robot-2" }]);
		expect(merged.map(d => d.id)).toEqual(["home", "bot"]);
	});

	it("lets a plugin take over a built-in id", () => {
		const merged = mergeDestinations(builtin, [{ id: "home", label: "rail home", icon: "house" }]);
		expect(merged).toHaveLength(1);
		expect(merged[0]?.label).toBe("rail home");
	});

	it("drops a destination whose id is empty", () => {
		expect(mergeDestinations(builtin, [{ id: "", label: "x", icon: "y" }])).toHaveLength(1);
	});

	it("orders by the declared order, then by insertion", () => {
		const merged = mergeDestinations(builtin, [
			{ id: "b", label: "b", icon: "i", order: 5 },
			{ id: "a", label: "a", icon: "i", order: 1 },
			{ id: "z", label: "z", icon: "i" },
		]);
		// `home` declares 0, so the built-in leads; `a` outranks `b` by order
		// though `b` was contributed first; an undeclared order sorts last.
		expect(merged.map(d => d.id)).toEqual(["home", "a", "b", "z"]);
	});
});

/** The registration half, through the real `ExtensionAPI` the daemon hands a
 *  plugin. The merge above is only useful if `ctx.destinations.register` puts a
 *  record where `collectDestinations` reads it. */
describe("ctx.destinations.register", () => {
	/**
	 * The adapter's namespaces ARE the Cordis services read from the plugin's own fiber, so the
	 * probe mounts the way production does instead of constructing the adapter around a record
	 * with no context: a service attributes `register` by the fiber that called it.
	 */
	async function api() {
		const extension = createPluginRecord("probe-plugin", "probe-plugin/index.ts");
		const runtime = {
			flagValues: new Map<string, boolean | string>(),
			pendingProviderRegistrations: [],
			pendingMediaProviderRegistrations: [],
			pendingDesignSystemRegistrations: [],
		} as unknown as ExtensionRuntime;
		const eventBus = {} as never;
		let api!: ExtensionAPI;
		await runPluginInFiber(
			extension,
			runtime,
			process.cwd(),
			eventBus,
			entry => {
				api = entry as unknown as ExtensionAPI;
			},
			ownContext => createPluginAPI(extension, runtime, process.cwd(), eventBus, ownContext),
		);
		return { extension, api };
	}

	it("records a destination with an identity the wire projection can attach to", async () => {
		const { extension, api: ctx } = await api();
		ctx.destinations.register({
			id: "bot",
			label: "rail bot",
			icon: "robot-2",
			morphIcon: { idle: "RobotIdle", current: "RobotActive" },
			panelId: "bot",
			order: 10,
		});
		expect(extension.destinations).toEqual([
			{
				id: "bot",
				label: "rail bot",
				icon: "robot-2",
				morphIcon: { idle: "RobotIdle", current: "RobotActive" },
				panelId: "bot",
				order: 10,
			},
		]);
	});

	it("replaces instead of duplicating when the same id registers twice", async () => {
		const { extension, api: ctx } = await api();
		ctx.destinations.register({ id: "bot", label: "rail bot", icon: "robot-2" });
		ctx.destinations.register({ id: "bot", label: "rail bot 2", icon: "robot-3" });
		expect(extension.destinations).toHaveLength(1);
		expect(extension.destinations[0]?.label).toBe("rail bot 2");
	});

	it("omits an absent optional field rather than writing it as undefined", async () => {
		const { extension, api: ctx } = await api();
		ctx.destinations.register({ id: "bot", label: "rail bot", icon: "robot-2" });
		expect(Object.keys(extension.destinations[0] ?? {})).toEqual(["id", "label", "icon"]);
	});

	it("refuses a destination the rail could not draw", async () => {
		const { api: ctx } = await api();
		expect(() => ctx.destinations.register({ id: "", label: "x", icon: "y" })).toThrow(/id is required/);
		expect(() => ctx.destinations.register({ id: "bot", label: "", icon: "y" })).toThrow(/label required/);
		expect(() => ctx.destinations.register({ id: "bot", label: "x", icon: "" })).toThrow(/icon required/);
		expect(() =>
			ctx.destinations.register({ id: "bot", label: "x", icon: "y", morphIcon: { idle: "A", current: "" } }),
		).toThrow(/morphIcon/);
	});
});
