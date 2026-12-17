import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { railDestinationsFrom } from "../src/lib/rail-destinations";
import type { RpcClient } from "../src/lib/rpc";
import {
	MAIN_BOARD_KEY,
	MAIN_CAPABILITY_KEY,
	MAIN_SCHEDULED_KEY,
	MAIN_SLOT,
	prefetchExtensionRegistry,
	useExtensionDestinations,
	useSlotClaimed,
} from "../src/lib/slot-host";

/**
 * W488 — the rail's first frame must carry every destination whose
 * contribution is active, including the built-in rows gated on keyed `main`
 * seats and the plugin-contributed rows (`bot`, `prboard`). They arrive with
 * the light nav metadata; the full compiled payload reconciles without
 * reordering, and a disabled plugin still removes its row.
 */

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
	};
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>(r => {
		resolve = r;
	});
	return { promise, resolve };
}

const BOT = { id: "bot", label: "rail bots", icon: "robot", panelId: "bot", order: 5 };
const PRBOARD = { id: "prboard", label: "settings.prBoard", icon: "git-pull-request", order: 30 };
const ALL_KEYS = ["main#scheduled", "main#board", "main#capability"];

function RailHarness({ rpc }: { rpc: RpcClient }) {
	const scheduled = useSlotClaimed(rpc, MAIN_SLOT, MAIN_SCHEDULED_KEY);
	const board = useSlotClaimed(rpc, MAIN_SLOT, MAIN_BOARD_KEY);
	const capability = useSlotClaimed(rpc, MAIN_SLOT, MAIN_CAPABILITY_KEY);
	const contributed = useExtensionDestinations(rpc);
	const builtin = [
		{ id: "home", label: "rail sessions", icon: "chat-1", panelId: "home", order: 0 },
		...(scheduled
			? [
					{
						id: "scheduled",
						label: "settings.scheduledTasks",
						icon: "calendar-schedule",
						panelId: "scheduled",
						order: 10,
					},
				]
			: []),
		...(board ? [{ id: "board", label: "settings.board", icon: "layout-column", order: 20 }] : []),
		{ id: "artifacts", label: "tools.artifacts", icon: "stack", order: 35 },
		...(capability
			? [{ id: "capability", label: "tools.capabilityCenter", icon: "star", panelId: "capability", order: 40 }]
			: []),
		{ id: "notifications", label: "shell.notificationInbox", icon: "notification-3", order: 1000 },
	];
	const items = railDestinationsFrom(builtin, contributed, {}, null, () => {});
	return createElement("div", {
		"data-rail-ids": items.map(item => item.id).join(","),
		"data-rail-count": String(items.length),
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
		root.render(createElement(RailHarness, { rpc }));
	});
	return host.firstElementChild as HTMLElement;
}

const flush = async (): Promise<void> => {
	await act(async () => {
		await new Promise(resolve => setTimeout(resolve, 0));
	});
};

describe("rail first frame from light nav metadata", () => {
	it("paints all active destinations before the full compiled payload lands, then keeps the order", async () => {
		const full = deferred<unknown>();
		const fake = makeRpc((method, params) => {
			if (method === "extensions.nav") {
				return { destinations: [BOT, PRBOARD], slotKeys: ALL_KEYS };
			}
			if (method === "extensions.list" && (params as { delivery?: string } | undefined)?.delivery === "url") {
				return full.promise;
			}
			return null;
		});
		const dispose = prefetchExtensionRegistry(fake.rpc);
		await flush();
		const host = await mount(fake.rpc);
		const expected = "home,bot,scheduled,board,prboard,artifacts,capability,notifications";
		expect(host.getAttribute("data-rail-ids")).toBe(expected);
		expect(host.getAttribute("data-rail-count")).toBe("8");

		// Full compiled payload reconciles with the same destinations/seat keys:
		// the icon set and order must not change (no flicker / reorder).
		await act(async () => {
			full.resolve({
				extensions: [],
				tabs: [],
				providers: [],
				components: [
					{ slot: "main", key: "scheduled", extensionId: "x", code: "export default 1;" },
					{ slot: "main", key: "board", extensionId: "x", code: "export default 1;" },
					{ slot: "main", key: "capability", extensionId: "x", code: "export default 1;" },
				],
				toolViews: [],
				widgets: [],
				statusBarSegments: [],
				slots: { exact: [], prefixes: [] },
				version: "v1",
				destinations: [BOT, PRBOARD],
				slotKeys: ALL_KEYS,
			});
			await Promise.resolve();
		});
		expect(host.getAttribute("data-rail-ids")).toBe(expected);
		expect(host.getAttribute("data-rail-count")).toBe("8");
		dispose();
	});

	it("shows no dead gated rows when the contribution is absent", async () => {
		const full = deferred<unknown>();
		const fake = makeRpc((method, params) => {
			if (method === "extensions.nav") return { destinations: [], slotKeys: [] };
			if (method === "extensions.list" && (params as { delivery?: string } | undefined)?.delivery === "url") {
				return full.promise;
			}
			return null;
		});
		const dispose = prefetchExtensionRegistry(fake.rpc);
		const host = await mount(fake.rpc);
		await flush();
		expect(host.getAttribute("data-rail-ids")).toBe("home,artifacts,notifications");
		expect(host.getAttribute("data-rail-count")).toBe("3");
		dispose();
	});

	it("removes a disabled plugin's destination and its gated built-in row on extensions.changed", async () => {
		let navPayload: unknown = { destinations: [BOT, PRBOARD], slotKeys: ALL_KEYS };
		const fake = makeRpc((method, params) => {
			if (method === "extensions.nav") return navPayload;
			if (method === "extensions.list" && (params as { delivery?: string } | undefined)?.delivery === "url") {
				return {
					extensions: [],
					tabs: [],
					providers: [],
					components: [],
					toolViews: [],
					widgets: [],
					statusBarSegments: [],
					slots: { exact: [], prefixes: [] },
					version: "v1",
					destinations: (navPayload as { destinations: unknown[] }).destinations,
					slotKeys: (navPayload as { slotKeys: string[] }).slotKeys,
				};
			}
			return null;
		});
		const dispose = prefetchExtensionRegistry(fake.rpc);
		const host = await mount(fake.rpc);
		await flush();
		expect(host.getAttribute("data-rail-ids")).toBe(
			"home,bot,scheduled,board,prboard,artifacts,capability,notifications",
		);

		navPayload = { destinations: [PRBOARD], slotKeys: ["main#board", "main#capability"] };
		await act(async () => {
			fake.emit({ payload: { type: "extensions.changed" } });
			await new Promise(resolve => setTimeout(resolve, 0));
		});
		expect(host.getAttribute("data-rail-ids")).toBe("home,board,prboard,artifacts,capability,notifications");
		expect(host.getAttribute("data-rail-count")).toBe("6");
		dispose();
	});
});
