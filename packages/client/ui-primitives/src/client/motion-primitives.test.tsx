import { afterEach, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IconSwap } from "./IconSwap";
import { Reveal } from "./Reveal";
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

	it("SlidingIndicator normalizes active geometry when ancestor applies a scale transform", () => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);

		function ScaledTabs() {
			const ref = useRef<HTMLDivElement>(null);
			return (
				<div ref={ref} style={{ position: "relative" }}>
					<SlidingIndicator containerRef={ref} activeKey="overview" variant="pill" />
					<button type="button" aria-selected="true">
						Overview
					</button>
					<button type="button" aria-selected="false">
						Config
					</button>
				</div>
			);
		}

		const scale = 0.94;
		const origRect = Element.prototype.getBoundingClientRect;
		const origOffsetW = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
		const origOffsetH = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
		Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
			configurable: true,
			get() {
				return this.tagName === "DIV" ? 300 : 80;
			},
		});
		Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
			configurable: true,
			get() {
				return 36;
			},
		});
		Element.prototype.getBoundingClientRect = function () {
			if (this.tagName === "BUTTON") {
				const isOverview = this.textContent === "Overview";
				return new DOMRect(isOverview ? 20 * scale : 110 * scale, 4 * scale, 80 * scale, 28 * scale);
			}
			return new DOMRect(0, 0, 300 * scale, 36 * scale);
		};

		try {
			act(() => {
				root!.render(<ScaledTabs />);
			});
			const ind = container.querySelector<HTMLElement>(".gui-sliding-indicator");
			expect(ind).not.toBeNull();
			expect(ind?.style.getPropertyValue("--gui-si-x")).toBe("20px");
			expect(ind?.style.getPropertyValue("--gui-si-y")).toBe("4px");
			expect(ind?.style.getPropertyValue("--gui-si-w")).toBe("80px");
			expect(ind?.style.getPropertyValue("--gui-si-h")).toBe("28px");
		} finally {
			Element.prototype.getBoundingClientRect = origRect;
			if (origOffsetW) Object.defineProperty(HTMLElement.prototype, "offsetWidth", origOffsetW);
			if (origOffsetH) Object.defineProperty(HTMLElement.prototype, "offsetHeight", origOffsetH);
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

	it("Reveal initial mount with open=false snaps immediately to 0px without transition", () => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);

		const origRect = Element.prototype.getBoundingClientRect;
		const origScrollH = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
		Element.prototype.getBoundingClientRect = function () {
			if (this.classList.contains("gui-collapse-inner")) {
				const h = (this as HTMLElement).style.height === "0px" ? 0 : 80;
				return new DOMRect(0, 0, 200, h);
			}
			return new DOMRect(0, 0, 200, 80);
		};
		Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
			configurable: true,
			get() {
				return this.classList?.contains("gui-collapse-inner") ? 80 : 0;
			},
		});

		try {
			act(() => {
				root!.render(
					<Reveal open={false}>
						<div>Hidden content</div>
					</Reveal>,
				);
			});
			const inner = container.querySelector<HTMLElement>(".gui-collapse-inner");
			expect(inner?.style.height).toBe("0px");
			expect(inner?.style.transition).toBe("none");
		} finally {
			Element.prototype.getBoundingClientRect = origRect;
			if (origScrollH) Object.defineProperty(HTMLElement.prototype, "scrollHeight", origScrollH);
		}
	});

	it("Reveal animates height smoothly on subsequent open/close toggles after mount", () => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);

		const origRect = Element.prototype.getBoundingClientRect;
		const origScrollH = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
		Element.prototype.getBoundingClientRect = function () {
			if (this.classList.contains("gui-collapse-inner")) {
				const h = (this as HTMLElement).style.height === "0px" ? 0 : 80;
				return new DOMRect(0, 0, 200, h);
			}
			return new DOMRect(0, 0, 200, 80);
		};
		Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
			configurable: true,
			get() {
				return this.classList?.contains("gui-collapse-inner") ? 80 : 0;
			},
		});

		try {
			act(() => {
				root!.render(
					<Reveal open={false}>
						<div>Toggle content</div>
					</Reveal>,
				);
			});
			const inner = container.querySelector<HTMLElement>(".gui-collapse-inner");
			expect(inner?.style.height).toBe("0px");
			expect(inner?.style.transition).toBe("none");

			act(() => {
				root!.render(
					<Reveal open={true}>
						<div>Toggle content</div>
					</Reveal>,
				);
			});
			expect(inner?.style.transition).toContain("height ");
			expect(inner?.style.height).toBe("80px");

			act(() => {
				root!.render(
					<Reveal open={false}>
						<div>Toggle content</div>
					</Reveal>,
				);
			});
			expect(inner?.style.transition).toContain("height ");
			expect(inner?.style.height).toBe("0px");
		} finally {
			Element.prototype.getBoundingClientRect = origRect;
			if (origScrollH) Object.defineProperty(HTMLElement.prototype, "scrollHeight", origScrollH);
		}
	});
});
