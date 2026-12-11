import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

GlobalRegistrator.register();
// Dynamic: Markdown's import chain touches HTMLElement at module load
// (tool-render custom elements), so it must come after registration.
const { Markdown } = await import("../src/components/transcript/Markdown");
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

afterAll(() => {
	void GlobalRegistrator.unregister();
});

const roots: Root[] = [];

function mount(node: ReactNode): Root {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.push(root);
	act(() => root.render(node));
	return root;
}

afterEach(() => {
	while (roots.length > 0) {
		const root = roots.pop();
		if (root) act(() => root.unmount());
	}
	document.body.innerHTML = "";
});

describe("Markdown image preview delegation", () => {
	test("clicking a ui-block image reports the element to onImagePreview", () => {
		const seen: HTMLElement[] = [];
		mount(
			<Markdown
				text={'```ui\nroot = Stack([Image("https://example.com/a.png", "shot alt", "cap")])\n```'}
				onImagePreview={img => seen.push(img)}
			/>,
		);
		const img = document.querySelector<HTMLImageElement>(".tr-ui-image-src");
		expect(img === null).toBe(false);
		act(() => {
			img?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
		});
		expect(seen.length).toBe(1);
		expect(seen[0] === img).toBe(true);
	});

	test("clicking plain text does not report a preview", () => {
		const seen: HTMLElement[] = [];
		mount(<Markdown text="just words" onImagePreview={img => seen.push(img)} />);
		const root = document.querySelector<HTMLElement>(".tr-md");
		act(() => {
			root?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
		});
		expect(seen.length).toBe(0);
	});
});
