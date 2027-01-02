import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const registeredHere = !GlobalRegistrator.isRegistered;
if (registeredHere) GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const { clientExtensionLoader } = await import("@musepi/client-core/src/lib/slot-host-engine");
const { ClientExtensionsSection } = await import("../src/plugins/capability-center/ClientExtensionsSection");

afterAll(() => {
	if (registeredHere) void GlobalRegistrator.unregister();
});

const roots: Array<{ root: Root; host: HTMLElement }> = [];

afterEach(async () => {
	for (const { root, host } of roots.splice(0)) {
		await act(async () => root.unmount());
		host.remove();
	}
	await act(async () => {
		clientExtensionLoader.reset();
	});
	document.body.innerHTML = "";
});

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>(r => {
		resolve = r;
	});
	return { promise, resolve };
}

describe("ClientExtensionsSection", () => {
	it("renders nothing when no client extensions are registered", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.push({ root, host });

		await act(async () => {
			root.render(createElement(ClientExtensionsSection));
		});
		expect(host.innerHTML).toBe("");
	});

	it("shows idle/loading/active/error states and retries only the failed plugin on click", async () => {
		const loadingGate = deferred<void>();
		let activeApplies = 0;
		let failBroken = true;

		const syncPromise = clientExtensionLoader.sync([
			{
				id: "ext:idle-settings",
				name: "Settings Helper",
				kind: "esm",
				pages: ["settings"],
				apply: () => {},
			},
			{
				id: "ext:healthy-tv",
				name: "Healthy Toolview",
				kind: "toolview",
				apply: () => {
					activeApplies += 1;
				},
			},
			{
				id: "ext:broken-tv",
				name: "Broken Toolview",
				kind: "toolview",
				load: async () => {
					if (failBroken) throw new Error("module syntax failure");
					return () => {};
				},
			},
			{
				id: "ext:slow-tv",
				name: "Slow Toolview",
				kind: "toolview",
				load: async () => {
					await loadingGate.promise;
					return () => {};
				},
			},
		]);

		// Wait one microtask so idle, active, error, and loading states are all visible concurrently.
		await new Promise(resolve => setTimeout(resolve, 10));

		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.push({ root, host });

		await act(async () => {
			root.render(createElement(ClientExtensionsSection));
		});

		const statusOf = (id: string): string | null =>
			host.querySelector(`[data-client-ext-id="${id}"]`)?.getAttribute("data-client-ext-status") ?? null;

		expect(statusOf("ext:idle-settings")).toBe("idle");
		expect(statusOf("ext:healthy-tv")).toBe("active");
		expect(statusOf("ext:broken-tv")).toBe("error");
		expect(statusOf("ext:slow-tv")).toBe("loading");
		expect(host.textContent).toContain("module syntax failure");

		// Release the loading plugin so the FIFO queue finishes sync cleanly.
		loadingGate.resolve();
		await act(async () => {
			await syncPromise;
		});
		expect(statusOf("ext:slow-tv")).toBe("active");

		// Fix the broken plugin and click its Retry button.
		failBroken = false;
		const retryBtn = host.querySelector<HTMLButtonElement>(
			'[data-client-ext-id="ext:broken-tv"] .gui-client-ext-retry',
		);
		expect(retryBtn === null).toBe(false);

		await act(async () => {
			retryBtn!.click();
			await new Promise(resolve => setTimeout(resolve, 15));
		});

		expect(statusOf("ext:broken-tv")).toBe("active");
		expect(activeApplies).toBe(1); // Healthy sibling stayed untouched.
		expect(host.querySelector('[data-client-ext-id="ext:broken-tv"] .gui-client-ext-retry') === null).toBe(true);

		// Search filtering narrows visible cards.
		await act(async () => {
			root.render(createElement(ClientExtensionsSection, { searchQuery: "settings" }));
		});
		expect(host.querySelectorAll("[data-client-ext-id]").length).toBe(1);
		expect(statusOf("ext:idle-settings")).toBe("idle");
	});
});
