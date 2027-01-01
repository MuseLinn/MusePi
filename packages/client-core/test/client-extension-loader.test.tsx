import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { resolveClientUISlotContributions } from "../src/lib/client-cordis-host";
import {
	createClientExtensionLoader,
	useClientExtensionLoader,
	useClientPluginPage,
} from "../src/lib/client-extension-loader";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

afterAll(() => {
	void GlobalRegistrator.unregister();
});

const roots: Array<{ root: Root; host: HTMLElement }> = [];

afterEach(async () => {
	for (const { root, host } of roots.splice(0)) {
		await act(async () => root.unmount());
		host.remove();
	}
	document.body.innerHTML = "";
});

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

describe("client-extension-loader", () => {
	it("serializes full syncs and targeted retries through a single FIFO queue without racing", async () => {
		const loader = createClientExtensionLoader();
		const events: string[] = [];
		const gate1 = deferred<void>();
		let bAttempts = 0;

		const sync1 = loader.sync([
			{
				id: "plugin-a",
				load: async () => {
					events.push("a:load:start");
					await gate1.promise;
					events.push("a:load:end");
					return () => {
						events.push("a:apply");
					};
				},
			},
			{
				id: "plugin-b",
				load: async ({ attempt }) => {
					bAttempts += 1;
					events.push(`b:load:${attempt}`);
					if (attempt === 0) throw new Error("transient boom");
					return () => {
						events.push(`b:apply:${attempt}`);
					};
				},
			},
		]);

		// Enqueue a targeted retry while sync1 is still paused inside plugin-a.
		// Because both share one FIFO queue, retry waits until sync1 finishes and
		// then recovers plugin-b without ever re-running plugin-a.
		const retryTask = loader.retry("plugin-b");

		gate1.resolve();
		await sync1;
		const recovered = await retryTask;

		expect(recovered).toBe(true);
		expect(bAttempts).toBe(2);
		expect(events).toEqual(["a:load:start", "a:load:end", "a:apply", "b:load:0", "b:load:1", "b:apply:1"]);
		expect(loader.getSnapshot().plugins.find(p => p.id === "plugin-a")?.status).toBe("active");
		expect(loader.getSnapshot().plugins.find(p => p.id === "plugin-b")?.status).toBe("active");
		expect(loader.getSnapshot().plugins.find(p => p.id === "plugin-b")?.retryCount).toBe(1);
		loader.reset();
	});

	it("lazily activates page-scoped plugins on page enter and supports unloadOnLeave", async () => {
		const loader = createClientExtensionLoader();
		const slot = "sidebar.footer";
		let stickyLoads = 0;
		let transientLoads = 0;
		let transientDisposes = 0;

		await loader.sync([
			{
				id: "sticky-settings-plugin",
				pages: ["settings"],
				load: async () => {
					stickyLoads += 1;
					return scope => {
						const Badge = (): ReactNode => createElement("span", null, "sticky");
						scope.slots.register({ name: slot, id: "sticky-badge" }, Badge);
					};
				},
			},
			{
				id: "transient-settings-plugin",
				pages: ["settings"],
				unloadOnLeave: true,
				load: async () => {
					transientLoads += 1;
					return scope => {
						const Badge = (): ReactNode => createElement("span", null, "transient");
						scope.slots.register({ name: slot, id: "transient-badge" }, Badge);
						scope.effect(() => {
							transientDisposes += 1;
						});
					};
				},
			},
		]);

		// Neither plugin loads before "settings" is entered.
		expect(stickyLoads).toBe(0);
		expect(transientLoads).toBe(0);
		expect(resolveClientUISlotContributions(slot)).toHaveLength(0);
		expect(loader.getSnapshot().plugins.every(p => p.status === "idle")).toBe(true);

		// Reference-counted page entry: two callers enter "settings".
		const leave1 = loader.enterPage("settings");
		const leave2 = loader.enterPage("settings");
		await new Promise(resolve => setTimeout(resolve, 10));

		expect(stickyLoads).toBe(1);
		expect(transientLoads).toBe(1);
		expect(resolveClientUISlotContributions(slot)).toHaveLength(2);
		expect(loader.getSnapshot().plugins.every(p => p.status === "active")).toBe(true);

		// First leave keeps the page active (ref count 2 -> 1).
		leave1();
		expect(loader.activePages()).toEqual(["settings"]);
		expect(transientDisposes).toBe(0);

		// Second leave drops the page: sticky stays active, unloadOnLeave returns to idle and cleans up its Cordis slot.
		leave2();
		expect(loader.activePages()).toEqual([]);
		expect(transientDisposes).toBe(1);
		expect(loader.getSnapshot().plugins.find(p => p.id === "sticky-settings-plugin")?.status).toBe("active");
		expect(loader.getSnapshot().plugins.find(p => p.id === "transient-settings-plugin")?.status).toBe("idle");
		expect(resolveClientUISlotContributions(slot).map(c => c.id)).toEqual(["sticky-badge"]);

		loader.reset();
		expect(resolveClientUISlotContributions(slot)).toHaveLength(0);
	});

	it("isolates per-plugin apply/load errors, rolls back partial Cordis slots, and retries only the failed plugin with cache busting", async () => {
		const errorEvents: string[] = [];
		const activeEvents: string[] = [];
		const loader = createClientExtensionLoader({
			onPluginError: snap => errorEvents.push(`${snap.id}:${snap.error}`),
			onPluginActive: snap => activeEvents.push(snap.id),
		});

		const slot = "sidebar.footer";
		const artifactPath = "/extensions/artifacts/flaky.js";
		let healthyApplies = 0;
		const bustedUrls: string[] = [];
		let failBroken = true;

		await loader.sync([
			{
				id: "healthy-plugin",
				apply: scope => {
					healthyApplies += 1;
					const Good = (): ReactNode => createElement("span", null, "good");
					scope.slots.register({ name: slot, id: "good-slot" }, Good);
				},
			},
			{
				id: "flaky-plugin",
				url: artifactPath,
				load: async ({ bust }) => {
					bustedUrls.push(bust(artifactPath));
					return scope => {
						// Register a slot BEFORE throwing to verify rollback on apply failure.
						const Partial = (): ReactNode => createElement("span", null, "partial");
						scope.slots.register({ name: slot, id: "flaky-slot" }, Partial);
						if (failBroken) {
							throw new Error("apply crashed");
						}
					};
				},
			},
		]);

		// Healthy sibling stayed active; flaky plugin rolled back its partial slot and entered error.
		expect(healthyApplies).toBe(1);
		expect(resolveClientUISlotContributions(slot).map(c => c.id)).toEqual(["good-slot"]);
		const flakyBefore = loader.getSnapshot().plugins.find(p => p.id === "flaky-plugin");
		expect(flakyBefore?.status).toBe("error");
		expect(flakyBefore?.error).toContain("apply crashed");
		expect(errorEvents).toEqual(["flaky-plugin:apply crashed"]);

		// Fix the flaky plugin and retry ONLY flaky-plugin.
		failBroken = false;
		const ok = await loader.retry("flaky-plugin");
		expect(ok).toBe(true);
		expect(healthyApplies).toBe(1); // Healthy sibling untouched!
		expect(bustedUrls).toEqual([artifactPath, `${artifactPath}?v=1&retry=1`]);
		expect(resolveClientUISlotContributions(slot).map(c => c.id)).toEqual(["good-slot", "flaky-slot"]);
		expect(activeEvents).toEqual(["healthy-plugin", "flaky-plugin"]);

		loader.reset();
	});

	it("keeps distinct scopes independent and exposes live React hooks for page activation and status", async () => {
		const loader = createClientExtensionLoader();
		await loader.sync([{ id: "tv:1", kind: "toolview", apply: () => {} }], { scope: "toolviews" });
		await loader.sync([{ id: "ext:settings", pages: ["settings"], apply: () => {} }], { scope: "external" });

		// Updating "toolviews" scope never removes "external" plugins.
		await loader.sync([], { scope: "toolviews" });
		expect(loader.getSnapshot().plugins.map(p => p.id)).toEqual(["ext:settings"]);
		expect(loader.getSnapshot().plugins[0]?.status).toBe("idle");

		function PageHarness({ open }: { open: boolean }) {
			useClientPluginPage("settings", open, loader);
			const snap = useClientExtensionLoader(loader);
			const status = snap.plugins.find(p => p.id === "ext:settings")?.status ?? "missing";
			return createElement("div", { "data-status": status, "data-pages": snap.activePages.join(",") });
		}

		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.push({ root, host });

		await act(async () => {
			root.render(createElement(PageHarness, { open: false }));
		});
		expect(host.firstElementChild?.getAttribute("data-status")).toBe("idle");

		await act(async () => {
			root.render(createElement(PageHarness, { open: true }));
		});
		expect(host.firstElementChild?.getAttribute("data-status")).toBe("active");
		expect(host.firstElementChild?.getAttribute("data-pages")).toBe("settings");

		await act(async () => {
			loader.reset();
		});
	});
});
