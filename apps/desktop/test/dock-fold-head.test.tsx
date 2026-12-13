import "./happy-dom-shim";
/**
 * The fold header is one control: Enter and Space toggle it, clicks on a
 * control inside it (the cancel button) do not, and without a toggle callback
 * the header stays inert. The ask card, approval card and secret card all
 * render through the same `FoldHead`, so this contract is asserted on the
 * header itself rather than once per card.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { FoldHead } from "@musepi/client-core/src/components/DockFold";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const mounted = new Set<Root>();

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

async function renderHead(toggle?: () => void): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.add(root);
	await act(async () =>
		root.render(
			<FoldHead
				collapsed={false}
				onToggleCollapsed={toggle}
				badge="2 / 3"
				trailing={<button type="button">cancel</button>}
			>
				<span>title</span>
			</FoldHead>,
		),
	);
	return host.querySelector<HTMLElement>(".gui-ask-card-head")!;
}

function key(target: HTMLElement, name: string): void {
	target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
}

describe("FoldHead", () => {
	test("Enter and Space toggle the body", async () => {
		let toggles = 0;
		const head = await renderHead(() => toggles++);
		act(() => key(head, "Enter"));
		act(() => key(head, " "));
		expect(toggles).toBe(2);
	});

	test("other keys are left to the page", async () => {
		let toggles = 0;
		const head = await renderHead(() => toggles++);
		act(() => key(head, "a"));
		act(() => key(head, "Escape"));
		expect(toggles).toBe(0);
	});

	test("a click on a button inside the header does not fold", async () => {
		let toggles = 0;
		const head = await renderHead(() => toggles++);
		const button = head.querySelector("button")!;
		act(() => button.click());
		expect(toggles).toBe(0);
		// A click on the header itself (not on its controls) does fold.
		act(() => head.querySelector("span")!.click());
		expect(toggles).toBe(1);
	});

	test("without a callback the header is not a control", async () => {
		const head = await renderHead();
		expect(head.getAttribute("role") === null).toBe(true);
		expect(head.hasAttribute("tabindex")).toBe(false);
		expect(head.hasAttribute("aria-expanded")).toBe(false);
		expect(head.classList.contains("gui-ask-card-head--toggle")).toBe(false);
		// The badge is content, not an affordance: it is present either way.
		expect(head.textContent).toContain("2 / 3");
	});
});
