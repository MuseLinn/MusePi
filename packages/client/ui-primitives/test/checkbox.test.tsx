import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const { Checkbox } = await import("../src/client/Checkbox");

const roots: Root[] = [];
const hosts: HTMLElement[] = [];

afterEach(async () => {
	for (const root of roots.splice(0)) await act(async () => root.unmount());
	for (const host of hosts.splice(0)) host.remove();
	document.body.innerHTML = "";
});

afterAll(() => {
	void GlobalRegistrator.unregister();
});

async function mount(element: React.ReactNode): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	hosts.push(host);
	const root = createRoot(host);
	roots.push(root);
	await act(async () => {
		root.render(element);
	});
	return host;
}

function box(host: ParentNode): HTMLButtonElement {
	const el = host.querySelector<HTMLButtonElement>("[role='checkbox']");
	if (!el) throw new Error("checkbox not rendered");
	return el;
}

describe("Checkbox", () => {
	test("renders a labelled button[role=checkbox] whose label is its accessible name", async () => {
		const host = await mount(createElement(Checkbox, { checked: false, onChange: () => {}, label: "Enabled" }));
		const el = box(host);
		expect(el.tagName).toBe("BUTTON");
		expect(el.getAttribute("type")).toBe("button");
		expect(el.getAttribute("aria-checked")).toBe("false");
		expect(el.getAttribute("aria-label")).toBeNull();
		expect(el.textContent?.trim()).toBe("Enabled");
		expect(el.querySelector(".gui-checkbox-box")?.getAttribute("aria-hidden")).toBe("true");
		expect(el.querySelector(".gui-checkbox-label")?.textContent).toBe("Enabled");
	});

	test("toggles through onChange and reflects the controlled checked state", async () => {
		const seen: boolean[] = [];
		function Harness(): React.ReactNode {
			const [on, setOn] = useState(false);
			return createElement(Checkbox, {
				checked: on,
				label: "Silent",
				onChange: next => {
					seen.push(next);
					setOn(next);
				},
			});
		}
		const host = await mount(createElement(Harness));
		const el = box(host);
		expect(el.getAttribute("aria-checked")).toBe("false");
		await act(async () => el.click());
		expect(seen).toEqual([true]);
		expect(el.getAttribute("aria-checked")).toBe("true");
		expect(el.classList.contains("gui-checkbox--on")).toBe(true);
		expect(el.querySelector(".gui-checkbox-glyph") !== null).toBe(true);
		await act(async () => el.click());
		expect(seen).toEqual([true, false]);
		expect(el.getAttribute("aria-checked")).toBe("false");
		expect(el.querySelector(".gui-checkbox-glyph") === null).toBe(true);
	});

	test("indeterminate announces mixed and resolves to checked on activation", async () => {
		const seen: boolean[] = [];
		const host = await mount(
			createElement(Checkbox, { checked: false, indeterminate: true, label: "All", onChange: n => seen.push(n) }),
		);
		const el = box(host);
		expect(el.getAttribute("aria-checked")).toBe("mixed");
		expect(el.classList.contains("gui-checkbox--mixed")).toBe(true);
		expect(el.querySelector(".gui-checkbox-glyph") !== null).toBe(true);
		await act(async () => el.click());
		expect(seen).toEqual([true]);
	});

	test("disabled blocks activation and exposes the disabled attribute", async () => {
		const seen: boolean[] = [];
		const host = await mount(
			createElement(Checkbox, { checked: true, disabled: true, label: "Locked", onChange: n => seen.push(n) }),
		);
		const el = box(host);
		expect(el.disabled).toBe(true);
		expect(el.hasAttribute("disabled")).toBe(true);
		await act(async () => el.click());
		expect(seen).toEqual([]);
	});

	test("unlabelled boxes take their accessible name from ariaLabel", async () => {
		const host = await mount(createElement(Checkbox, { checked: true, ariaLabel: "Select all", onChange: () => {} }));
		const el = box(host);
		expect(el.getAttribute("aria-label")).toBe("Select all");
		expect(el.classList.contains("gui-checkbox--labelled")).toBe(false);
		expect(el.querySelector(".gui-checkbox-label") === null).toBe(true);
	});

	test("stylesheet keeps hover off disabled boxes and sizes a real target", () => {
		const css = readFileSync(join(import.meta.dir, "../src/client/Checkbox.css"), "utf8");
		// check-disabled-hover: every hover rule on the control excludes disabled.
		expect(css).toContain(".gui-checkbox:hover:not(:disabled)");
		expect(css).toContain(".gui-checkbox:disabled");
		expect(css).toMatch(/\.gui-checkbox:disabled\s*\{[^}]*cursor:\s*not-allowed/);
		// The unlabelled box is a 32px target, and coarse pointers grow it to 44px.
		expect(css).toMatch(/\.gui-checkbox\s*\{[^}]*min-height:\s*32px/);
		expect(css).toMatch(/@media \(pointer: coarse\)\s*\{[\s\S]*min-height:\s*44px/);
		// Focus ring is the visible keyboard affordance.
		expect(css).toMatch(/\.gui-checkbox:focus-visible\s*\{[^}]*outline:\s*2px solid/);
		// No native accent-color fallback anywhere in the primitive.
		expect(css.includes("accent-color")).toBe(false);
	});

	test("stopPropagation keeps a click inside a clickable row", async () => {
		let rowClicks = 0;
		let changes = 0;
		const host = await mount(
			createElement(
				"div",
				{ onClick: () => rowClicks++ },
				createElement(Checkbox, {
					checked: false,
					label: "Nested",
					stopPropagation: true,
					dataAttrs: { "data-test": "nested" },
					onChange: () => changes++,
				}),
			),
		);
		const el = box(host);
		expect(el.getAttribute("data-test")).toBe("nested");
		await act(async () => el.click());
		expect(changes).toBe(1);
		expect(rowClicks).toBe(0);
	});
});
