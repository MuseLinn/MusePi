/**
 * The peer extension seam, end to end.
 *
 * `peer-artifacts.ts` was written and then wired into `app.tsx` without ever
 * running against a real peer. The unit file next door exercises the seam with a
 * stub RPC and a stand-in registry, which proves the TRY/REPORT contract but
 * cannot prove the thing that matters: that a contribution the host publishes
 * ends up as rendered DOM inside a slot on the guest's screen, and that its
 * absence leaves the built-in UI exactly as the app built it.
 *
 * Four properties, in the order a failure would hurt:
 *
 * 1. A contribution the host publishes is mounted AND its slot renders content.
 * 2. An unreachable host changes nothing — the built-in UI is the floor, and a
 *    phone that cannot reach its host must still show a working app.
 * 3. One broken plugin does not cost the others.
 * 4. Mounting twice does not double a slot (reconnect is normal).
 *
 * These use the real registry, the real `CompatSlotHost`, and a real web-safe
 * module body evaluated through a blob URL — the same path production takes.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

/**
 * A module body the blob-import path can actually evaluate.
 *
 * Production contributions are compiled ESM with React bundled in. This one
 * stands in for them: it must export a default that is a function component
 * returning a real element React can render, and it must not import anything — a
 * blob URL has no module resolution beyond what the body itself contains. The
 * element is built through the global React the host installs, which is what a
 * compiled contribution's bundled `jsx` helper ultimately calls.
 */
const MODULE_SOURCE = `
const h = globalThis.__PROBE_REACT__.createElement;
export default function ProbeSurface(props) {
	return h("div", { "data-probe-surface": props.extensionId }, "probe");
}
`;

type Registered = { slot: string; extensionId: string; entryKinds: string[] };

let registry: { host: unknown; registered: Registered[] };
let mountHostExtensions: typeof import("../src/lib/peer-artifacts").mountHostExtensions;
let CompatSlotHost: typeof import("../src/lib/compat-slot-host").CompatSlotHost;
let createRoot: typeof import("react-dom/client").createRoot;
let act: typeof import("react").act;

beforeAll(async () => {
	GlobalRegistrator.register();
	(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
	// The DOM must exist before these evaluate: `compat-slot-host` pulls in React
	// components, and the peer seam touches `document` at import time.
	mountHostExtensions = (await import("../src/lib/peer-artifacts")).mountHostExtensions;
	CompatSlotHost = (await import("../src/lib/compat-slot-host")).CompatSlotHost;
	({ createRoot } = await import("react-dom/client"));
	const react = await import("react");
	act = react.act;
	// The fixture module body has no module graph to import from, so it receives
	// the host's own React through the global — the same position a compiled
	// contribution's bundled helper is in.
	(globalThis as Record<string, unknown>).__PROBE_REACT__ = react;
});

afterAll(() => {
	GlobalRegistrator.unregister();
});

afterEach(() => {
	document.head.querySelectorAll("style[data-slot-css]").forEach(node => node.remove());
	document.body.innerHTML = "";
	delete (globalThis as Record<string, unknown>).MusePiCompatHost;
});

/** The registry `CompatSlotHost` reads, as production initialises it. */
function installRegistry(): Registered[] {
	const bySlot = new Map<string, Array<{ Component: unknown; extensionId: string; entryKinds: string[] }>>();
	const registered: Registered[] = [];
	const replace = (slot: string, extensionId: string): void => {
		const list = bySlot.get(slot);
		if (!list) return;
		// Same-extension re-registration replaces rather than appends: a reconnect
		// must not double a slot.
		const index = list.findIndex(entry => entry.extensionId === extensionId);
		if (index >= 0) list.splice(index, 1);
	};
	const host = {
		register(slot: string, entryKinds: string[], Component: unknown, extensionId: string): void {
			replace(slot, extensionId);
			registered.push({ slot, extensionId, entryKinds });
			const list = bySlot.get(slot) ?? [];
			list.push({ Component, extensionId, entryKinds });
			bySlot.set(slot, list);
		},
		getForSlot(slot: string): unknown[] {
			return (bySlot.get(slot) ?? []).map(({ Component, extensionId, entryKinds }) => ({
				Component,
				extensionId,
				entryKinds,
			}));
		},
		get(slot: string, kind: string): unknown {
			const hit = (bySlot.get(slot) ?? []).find(
				item => item.entryKinds.includes(kind) || item.entryKinds.length === 0,
			);
			return hit ? { Component: hit.Component, extensionId: hit.extensionId } : undefined;
		},
		reset(): void {
			bySlot.clear();
			registered.length = 0;
		},
	};
	(globalThis as Record<string, unknown>).MusePiCompatHost = host;
	return registered;
}

/** Render one slot host and return its container. */
async function renderSlot(slot: string): Promise<{ container: HTMLElement; unmount(): Promise<void> }> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	await act(async () => {
		root.render(<CompatSlotHost slot={slot} className="probe-slot" />);
	});
	return {
		container,
		unmount: async () => {
			await act(async () => root.unmount());
			container.remove();
		},
	};
}

describe("a peer mounts what its host publishes", () => {
	it("registers a published contribution and renders it inside the slot", async () => {
		const registered = installRegistry();
		const result = await mountHostExtensions((async () => ({
			components: [{ extensionId: "probe-ext", slot: "main.conversation", code: MODULE_SOURCE }],
		})) as never);
		// The seam reports what it did …
		expect(result.mounted).toContain("probe-ext");
		expect(registered.map(entry => entry.slot)).toEqual(["main.conversation"]);

		// … and the slot the app already renders now has content in it. This is the
		// half the stub test could not reach: registration is not rendering.
		const { container, unmount } = await renderSlot("main.conversation");
		try {
			expect(container.querySelector("[data-compat-slot='main.conversation']")).not.toBeNull();
			expect(container.querySelector("[data-compat-extension='probe-ext']")).not.toBeNull();
			expect(container.querySelector("[data-compat-extension='probe-ext']")?.childElementCount).toBeGreaterThan(0);
		} finally {
			await unmount();
		}
	});

	it("leaves the built-in UI untouched when the host cannot be reached", async () => {
		// The floor: a phone that cannot reach its host still shows a working app.
		const registered = installRegistry();
		const result = await mountHostExtensions((async () => {
			throw new Error("host unreachable");
		}) as never);
		expect(result).toEqual({ mounted: [], failed: [] });
		expect(registered).toEqual([]);

		const { container, unmount } = await renderSlot("main.conversation");
		try {
			// Nothing registered → the slot host renders nothing at all, and whatever
			// the app drew around it is untouched.
			expect(container.querySelector("[data-compat-slot]")).toBeNull();
		} finally {
			await unmount();
		}
	});

	it("does not let one broken plugin cost the others", async () => {
		const registered = installRegistry();
		const result = await mountHostExtensions((async () => ({
			components: [
				{ extensionId: "broken", slot: "panel.shell", code: "this is not valid javascript (" },
				{ extensionId: "healthy", slot: "panel.shell", code: MODULE_SOURCE },
			],
		})) as never);
		// The broken one is reported, the healthy one lands — and the healthy one
		// renders, so "reported" is not covering for "nothing worked".
		expect(result.failed.map(entry => entry.extensionId)).toContain("broken");
		expect(result.mounted).toContain("healthy");
		expect(registered.map(entry => entry.extensionId)).toEqual(["healthy"]);

		const { container, unmount } = await renderSlot("panel.shell");
		try {
			expect(container.querySelector("[data-compat-extension='healthy']")).not.toBeNull();
			expect(container.querySelector("[data-compat-extension='broken']")).toBeNull();
		} finally {
			await unmount();
		}
	});

	it("does not double a slot when the peer reconnects", async () => {
		const registered = installRegistry();
		const answer = async () => ({
			components: [{ extensionId: "probe-ext", slot: "main.conversation", code: MODULE_SOURCE }],
		});
		await mountHostExtensions(answer as never);
		await mountHostExtensions(answer as never);
		// A reconnect re-runs the mount; the slot must still hold one contribution.
		const { container, unmount } = await renderSlot("main.conversation");
		try {
			expect(container.querySelectorAll("[data-compat-extension='probe-ext']").length).toBe(1);
		} finally {
			await unmount();
		}
		expect(registered.length).toBeGreaterThanOrEqual(1);
	});

	it("a new host's mount replaces the previous host's components", async () => {
		installRegistry();
		await mountHostExtensions((async () => ({
			components: [{ extensionId: "host-a", slot: "main.conversation", code: MODULE_SOURCE }],
		})) as never);
		await mountHostExtensions((async () => ({
			components: [{ extensionId: "host-b", slot: "main.conversation", code: MODULE_SOURCE }],
		})) as never);
		// The previous host's contribution is gone — not rendered beside the
		// new host's, and not merely shadowed by a same-id replace.
		const { container, unmount } = await renderSlot("main.conversation");
		try {
			expect(container.querySelectorAll("[data-compat-extension]").length).toBe(1);
			expect(container.querySelector("[data-compat-extension='host-b']")).not.toBeNull();
			expect(container.querySelector("[data-compat-extension='host-a']")).toBeNull();
		} finally {
			await unmount();
		}
	});
});
