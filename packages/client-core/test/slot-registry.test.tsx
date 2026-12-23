/**
 * Registry prefetch + metadata-first rail projection (#W488).
 *
 * The store starts when the socket opens (`prefetchExtensionRegistry`), paints
 * the rail from `extensions.nav` before the compiled payload lands, reconciles
 * with the full `extensions.list`, and drops a contribution as soon as
 * `extensions.changed` reports it gone. Older daemons without `extensions.nav`
 * keep the full-components fallback.
 */
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const { prefetchExtensionRegistry, useExtensionRegistry, useSlotClaimed } = await import("../src/lib/slot-registry");
const { useExtensionDestinations } = await import("../src/lib/slot-host-engine");

afterAll(() => {
	void GlobalRegistrator.unregister();
});

type Handler = (method: string, params: unknown) => unknown;

function makeRpc(handler: Handler) {
	const listeners = new Set<(event: unknown) => void>();
	const calls: Array<{ method: string; params: unknown }> = [];
	const rpc = {
		request: (method: string, params?: unknown) => {
			calls.push({ method, params });
			return Promise.resolve().then(() => handler(method, params));
		},
		addEventListener: (listener: (event: unknown) => void) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	} as unknown as RpcClient;
	return {
		rpc,
		calls,
		emit: (event: unknown) => {
			for (const listener of [...listeners]) listener(event);
		},
		listenerCount: () => listeners.size,
	};
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>(r => {
		resolve = r;
	});
	return { promise, resolve };
}

const flush = async (): Promise<void> => {
	await act(async () => {
		await new Promise(resolve => setTimeout(resolve, 0));
	});
};

function Harness({ rpc }: { rpc: RpcClient }) {
	const destinations = useExtensionDestinations(rpc);
	const scheduled = useSlotClaimed(rpc, "main", "scheduled");
	const board = useSlotClaimed(rpc, "main", "board");
	const capability = useSlotClaimed(rpc, "main", "capability");
	const registry = useExtensionRegistry(rpc);
	return createElement("div", {
		"data-ids": destinations.map(d => d.id).join(","),
		"data-scheduled": String(scheduled),
		"data-board": String(board),
		"data-capability": String(capability),
		"data-full": registry ? "yes" : "no",
	});
}

const roots: Array<{ root: Root; host: HTMLElement }> = [];

afterEach(async () => {
	for (const { root, host } of roots.splice(0)) {
		await act(async () => root.unmount());
		host.remove();
	}
	document.body.innerHTML = "";
});

async function mount(rpc: RpcClient): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.push({ root, host });
	await act(async () => {
		root.render(createElement(Harness, { rpc }));
	});
	return host.firstElementChild as HTMLElement;
}

const fullPayload = (overrides: Record<string, unknown> = {}) => ({
	extensions: [],
	tabs: [],
	providers: [],
	components: [],
	toolViews: [],
	widgets: [],
	statusBarSegments: [],
	slots: { exact: [], prefixes: [] },
	version: "v1",
	...overrides,
});

describe("extension registry prefetch and light navigation metadata", () => {
	it("starts on prefetch before any consumer mounts and paints from nav metadata", async () => {
		const full = deferred<unknown>();
		const fake = makeRpc((method, params) => {
			if (method === "extensions.nav") {
				return {
					destinations: [
						{ id: "bot", label: "rail bots", icon: "robot", panelId: "bot", order: 5 },
						{ id: "prboard", label: "settings.prBoard", icon: "git-pull-request", order: 30 },
					],
					slotKeys: ["main#scheduled", "main#board"],
				};
			}
			if (method === "extensions.list" && (params as { delivery?: string } | undefined)?.delivery === "url") {
				return full.promise;
			}
			return null;
		});

		const dispose = prefetchExtensionRegistry(fake.rpc);
		await flush();
		// Prefetch owns the first requests — no React consumer has mounted yet.
		expect(fake.calls.some(call => call.method === "extensions.nav")).toBe(true);
		expect(
			fake.calls.some(
				call => call.method === "extensions.list" && (call.params as { delivery?: string })?.delivery === "url",
			),
		).toBe(true);

		const host = await mount(fake.rpc);
		// First frame already carries destinations + built-in gate decisions.
		expect(host.getAttribute("data-ids")).toBe("bot,prboard");
		expect(host.getAttribute("data-scheduled")).toBe("true");
		expect(host.getAttribute("data-board")).toBe("true");
		expect(host.getAttribute("data-capability")).toBe("false");
		// The compiled registry datum is still pending — no dead/fake row.
		expect(host.getAttribute("data-full")).toBe("no");

		// Full payload reconciles meta (adds a third-party seat) without losing
		// what nav already showed.
		await act(async () => {
			full.resolve(
				fullPayload({
					destinations: [
						{ id: "bot", label: "rail bots", icon: "robot", panelId: "bot", order: 5 },
						{ id: "prboard", label: "settings.prBoard", icon: "git-pull-request", order: 30 },
					],
					slotKeys: ["main#scheduled", "main#board", "main#capability"],
					components: [{ slot: "main", key: "scheduled", extensionId: "x", code: "export default 1;" }],
				}),
			);
			await Promise.resolve();
		});
		expect(host.getAttribute("data-ids")).toBe("bot,prboard");
		expect(host.getAttribute("data-capability")).toBe("true");
		expect(host.getAttribute("data-full")).toBe("yes");

		// Unmount stops the store: the rpc listener is released.
		const { root, host: el } = roots.pop()!;
		await act(async () => root.unmount());
		el.remove();
		expect(fake.listenerCount()).toBe(0);
		dispose();
	});

	it("drops a disabled plugin's destination and seat when extensions.changed reports it", async () => {
		let navPayload: unknown = {
			destinations: [
				{ id: "bot", label: "rail bots", icon: "robot", panelId: "bot", order: 5 },
				{ id: "prboard", label: "settings.prBoard", icon: "git-pull-request", order: 30 },
			],
			slotKeys: ["main#scheduled", "main#board"],
		};
		let fullVersion = "v1";
		const fake = makeRpc((method, params) => {
			if (method === "extensions.nav") return navPayload;
			if (method === "extensions.list" && (params as { delivery?: string } | undefined)?.delivery === "url") {
				return fullPayload({
					version: fullVersion,
					destinations: (navPayload as { destinations: unknown[] }).destinations,
					slotKeys: (navPayload as { slotKeys: string[] }).slotKeys,
					components: [
						{ slot: "main", key: "scheduled", extensionId: "x", code: "export default 1;" },
						{ slot: "main", key: "board", extensionId: "x", code: "export default 1;" },
					],
				});
			}
			return null;
		});
		const dispose = prefetchExtensionRegistry(fake.rpc);
		const host = await mount(fake.rpc);
		await flush();
		expect(host.getAttribute("data-ids")).toBe("bot,prboard");
		expect(host.getAttribute("data-scheduled")).toBe("true");

		// The plugin is disabled: both projections lose its contribution.
		navPayload = {
			destinations: [{ id: "prboard", label: "settings.prBoard", icon: "git-pull-request", order: 30 }],
			slotKeys: ["main#board"],
		};
		fullVersion = "v2";
		const navBefore = fake.calls.filter(call => call.method === "extensions.nav").length;
		await act(async () => {
			fake.emit({ payload: { type: "extensions.changed" } });
			await new Promise(resolve => setTimeout(resolve, 0));
		});
		expect(fake.calls.filter(call => call.method === "extensions.nav").length).toBeGreaterThan(navBefore);
		expect(host.getAttribute("data-ids")).toBe("prboard");
		expect(host.getAttribute("data-scheduled")).toBe("false");
		expect(host.getAttribute("data-board")).toBe("true");
		dispose();
	});

	it("falls back to the full payload on a daemon without extensions.nav", async () => {
		const fake = makeRpc((method, params) => {
			if (method === "extensions.nav") throw new Error("Unknown method: extensions.nav");
			if (method === "extensions.list" && (params as { delivery?: string } | undefined)?.delivery === "url") {
				return fullPayload({
					destinations: [{ id: "bot", label: "rail bots", icon: "robot", panelId: "bot", order: 5 }],
					components: [{ slot: "main", key: "scheduled", extensionId: "x", code: "export default 1;" }],
				});
			}
			return null;
		});
		const dispose = prefetchExtensionRegistry(fake.rpc);
		const host = await mount(fake.rpc);
		await flush();
		expect(host.getAttribute("data-ids")).toBe("bot");
		expect(host.getAttribute("data-scheduled")).toBe("true");
		expect(host.getAttribute("data-board")).toBe("false");
		dispose();
	});

	it("keeps authoritative destinations and slotKeys when a same-version light poll returns empty or omitted nav", async () => {
		const fake = makeRpc((method, params) => {
			if (method === "extensions.nav") {
				return { destinations: [], slotKeys: [] };
			}
			if (method === "extensions.list" && (params as { delivery?: string } | undefined)?.delivery === "url") {
				return fullPayload({
					version: "v1",
					destinations: [{ id: "prboard", label: "settings.prBoard", icon: "git-pull-request", order: 30 }],
					slotKeys: ["main#scheduled", "main#board"],
					components: [{ slot: "main", key: "scheduled", extensionId: "x", code: "export default 1;" }],
				});
			}
			if (method === "extensions.list" && (params as { components?: boolean } | undefined)?.components === false) {
				return {
					extensions: [],
					tabs: [],
					providers: [],
					version: "v1",
					destinations: [],
					slotKeys: [],
				};
			}
			return null;
		});
		const dispose = prefetchExtensionRegistry(fake.rpc);
		const host = await mount(fake.rpc);
		await flush();
		expect(host.getAttribute("data-ids")).toBe("prboard");
		expect(host.getAttribute("data-scheduled")).toBe("true");
		expect(host.getAttribute("data-board")).toBe("true");
		dispose();
	});
});
