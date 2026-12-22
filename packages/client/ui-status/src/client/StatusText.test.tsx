import { afterEach, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { StatusText } from "./StatusText";

if (typeof document === "undefined") {
	GlobalRegistrator.register();
}

describe("StatusText", () => {
	let container: HTMLDivElement | null = null;
	let root: Root | null = null;

	afterEach(() => {
		if (root) {
			act(() => root!.unmount());
			root = null;
		}
		container?.remove();
		container = null;
	});

	it("renders at rest on initial mount without entering animation or leaving layer", () => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);

		act(() => {
			root!.render(<StatusText text="空闲" inline role="none" />);
		});

		const wrapper = container.querySelector(".gui-status-text");
		expect(wrapper?.getAttribute("data-inline")).toBe("true");
		expect(wrapper?.getAttribute("role")).toBeNull();
		expect(wrapper?.textContent).toBe("空闲");
		expect(container.querySelector(".gui-status-text-leaving")).toBeNull();
		expect(container.querySelector(".gui-status-text-current")?.getAttribute("data-entering")).toBeNull();
	});

	it("keeps textContent exact during transition via CSS-drawn leaving layer", () => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);

		act(() => {
			root!.render(<StatusText text="空闲" inline />);
		});
		act(() => {
			root!.render(<StatusText text="思考中" inline />);
		});

		const wrapper = container.querySelector(".gui-status-text");
		const leaving = container.querySelector(".gui-status-text-leaving");
		const current = container.querySelector(".gui-status-text-current");

		expect(wrapper?.textContent).toBe("思考中");
		expect(leaving?.getAttribute("data-text")).toBe("空闲");
		expect(leaving?.textContent).toBe("");
		expect(current?.getAttribute("data-entering")).toBe("true");
	});
});
