import { afterEach, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IconSwap } from "./IconSwap";
import { SlidingIndicator } from "./SlidingIndicator";
import { useFlipList } from "./use-flip-list";

if (typeof document === "undefined") {
	GlobalRegistrator.register();
}

describe("ui-primitives motion kit", () => {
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

	it("IconSwap toggles data-swapped while keeping both layers mounted", () => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);

		act(() => {
			root!.render(<IconSwap swapped={false} primary={<span>A</span>} secondary={<span>B</span>} />);
		});
		const el = container.querySelector(".gui-icon-swap");
		expect(el?.getAttribute("data-swapped")).toBeNull();
		expect(el?.querySelector(".gui-icon-swap__primary")?.textContent).toBe("A");
		expect(el?.querySelector(".gui-icon-swap__secondary")?.textContent).toBe("B");

		act(() => {
			root!.render(<IconSwap swapped={true} primary={<span>A</span>} secondary={<span>B</span>} />);
		});
		expect(el?.getAttribute("data-swapped")).toBe("true");
	});

	it("SlidingIndicator renders indicator with active item geometry when measured", () => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);

		function Tabs({ active }: { active: string }) {
			const ref = useRef<HTMLDivElement>(null);
			return (
				<div ref={ref} style={{ position: "relative" }}>
					<SlidingIndicator containerRef={ref} activeKey={active} variant="underline" />
					<button type="button" data-active={active === "a" ? "true" : undefined}>
						A
					</button>
					<button type="button" data-active={active === "b" ? "true" : undefined}>
						B
					</button>
				</div>
			);
		}

		// Mock non-zero geometry for happy-dom layout
		const orig = Element.prototype.getBoundingClientRect;
		Element.prototype.getBoundingClientRect = function () {
			if (this.tagName === "BUTTON") {
				const isB = this.textContent === "B";
				return new DOMRect(isB ? 60 : 0, 0, 50, 28);
			}
			return new DOMRect(0, 0, 200, 28);
		};

		try {
			act(() => {
				root!.render(<Tabs active="a" />);
			});
			const ind = container.querySelector<HTMLElement>(".gui-sliding-indicator");
			expect(ind).not.toBeNull();
			expect(ind?.getAttribute("data-variant")).toBe("underline");
			expect(ind?.style.getPropertyValue("--gui-si-x")).toBe("0px");
			expect(ind?.style.getPropertyValue("--gui-si-w")).toBe("50px");

			act(() => {
				root!.render(<Tabs active="b" />);
			});
			expect(ind?.style.getPropertyValue("--gui-si-x")).toBe("60px");
		} finally {
			Element.prototype.getBoundingClientRect = orig;
		}
	});

	it("useFlipList applies GPU transform transition when a row moves vertically", () => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);

		function List({ ids }: { ids: string[] }) {
			const ref = useRef<HTMLDivElement>(null);
			useFlipList(ref, ids, { durationMs: 200 });
			return (
				<div ref={ref}>
					{ids.map(id => (
						<div key={id} data-flip-key={id}>
							{id}
						</div>
					))}
				</div>
			);
		}

		const orig = Element.prototype.getBoundingClientRect;
		Element.prototype.getBoundingClientRect = function () {
			const key = this.getAttribute("data-flip-key");
			if (!key || !this.parentElement) return new DOMRect(0, 0, 100, 100);
			const idx = [...this.parentElement.children].indexOf(this);
			return new DOMRect(0, idx * 32, 100, 32);
		};

		try {
			act(() => {
				root!.render(<List ids={["first", "second"]} />);
			});
			act(() => {
				root!.render(<List ids={["second", "first"]} />);
			});
			const second = container.querySelector<HTMLElement>('[data-flip-key="second"]');
			expect(second?.style.transition).toContain("transform 200ms");
		} finally {
			Element.prototype.getBoundingClientRect = orig;
		}
	});
});
