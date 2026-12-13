import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { GettingStartedCapsule } from "@musepi/client-ui-conversation/src/client/GettingStartedCapsule";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

/**
 * The rail capsule is the getting-started entry point: a vertical pill in the
 * narrow rail (ring + count + streak), a labelled pill in the wide rail. It
 * renders only while a panel contribution resolved, toggles the host-owned
 * popover state, and carries the pending dot only while steps remain and
 * the popover is shut.
 */

const mounted = new Set<Root>();
afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

async function mount(node: React.ReactNode): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.add(root);
	await act(async () => root.render(node));
	return host;
}

function capsule(props: Partial<Parameters<typeof GettingStartedCapsule>[0]> = {}) {
	return createElement(GettingStartedCapsule, {
		done: 3,
		total: 8,
		streakCurrent: 0,
		pending: true,
		open: false,
		onOpenChange: () => {},
		children: createElement("div", { className: "capsule-test-panel" }, "panel"),
		...props,
	});
}

describe("GettingStartedCapsule", () => {
	it("renders ring count and the pending dot while shut", async () => {
		const host = await mount(capsule());
		const button = host.querySelector<HTMLButtonElement>(".gui-getting-started-capsule")!;
		expect(button === null).toBe(false);
		expect(button.className).not.toContain("--wide");
		expect(host.querySelector(".gui-getting-started-capsule-count")?.textContent).toBe("3/8");
		expect(host.querySelectorAll(".gui-getting-started-capsule-dot")).toHaveLength(1);
		expect(button.getAttribute("aria-expanded")).toBe("false");
		expect(button.getAttribute("aria-haspopup")).toBe("dialog");
	});

	it("toggles through onOpenChange and drops the dot while open", async () => {
		const seen: boolean[] = [];
		const host = await mount(capsule({ onOpenChange: (open: boolean) => seen.push(open) }));
		await act(async () => host.querySelector<HTMLButtonElement>(".gui-getting-started-capsule")?.click());
		expect(seen).toEqual([true]);

		const openHost = await mount(capsule({ open: true }));
		expect(openHost.querySelectorAll(".gui-getting-started-capsule-dot")).toHaveLength(0);
		expect(
			openHost.querySelector<HTMLButtonElement>(".gui-getting-started-capsule")?.getAttribute("aria-expanded"),
		).toBe("true");
	});

	it("shows the streak line only when a streak is live", async () => {
		const live = await mount(capsule({ streakCurrent: 3 }));
		expect(live.querySelector(".gui-getting-started-capsule-streak")?.textContent).toContain("3");
		const cold = await mount(capsule({ streakCurrent: 0 }));
		expect(cold.querySelectorAll(".gui-getting-started-capsule-streak")).toHaveLength(0);
	});

	it("wide rail carries the label inline", async () => {
		const host = await mount(capsule({ expanded: true }));
		const button = host.querySelector<HTMLButtonElement>(".gui-getting-started-capsule")!;
		expect(button.className).toContain("--wide");
		expect(host.querySelector(".gui-getting-started-capsule-label")?.textContent?.trim()).not.toBe("");
	});

	it("renders nothing without panel content (plugin absent)", async () => {
		const host = await mount(capsule({ children: null }));
		expect(host.querySelectorAll(".gui-getting-started-capsule")).toHaveLength(0);
	});
});
