import { afterEach, describe, expect, test, vi } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
	IMAGE_ORIGIN_ATTR,
	markedImageOrigin,
	markImageOrigin,
	unmarkImageOrigin,
	veilImageOrigin,
} from "../src/lib/image-origin";

GlobalRegistrator.register();

function el(): HTMLElement {
	const node = document.createElement("div");
	document.body.appendChild(node);
	return node;
}

afterEach(() => {
	unmarkImageOrigin();
	document.body.innerHTML = "";
});

describe("image origin mark", () => {
	test("marks the origin and reports it as current", () => {
		const origin = el();
		markImageOrigin(origin);
		expect(origin.getAttribute(IMAGE_ORIGIN_ATTR)).toBe("");
		expect(markedImageOrigin() === origin).toBe(true);
	});

	test("marking a new origin unmarks the previous one (gallery step)", () => {
		const first = el();
		const second = el();
		markImageOrigin(first);
		markImageOrigin(second);
		expect(first.getAttribute(IMAGE_ORIGIN_ATTR) === null).toBe(true);
		expect(second.getAttribute(IMAGE_ORIGIN_ATTR)).toBe("");
		expect(markedImageOrigin() === second).toBe(true);
	});

	test("unmark() clears whatever is marked; unmark(el) only clears that element", () => {
		const origin = el();
		const other = el();
		markImageOrigin(origin);
		unmarkImageOrigin(other);
		expect(origin.getAttribute(IMAGE_ORIGIN_ATTR)).toBe("");
		unmarkImageOrigin();
		expect(origin.getAttribute(IMAGE_ORIGIN_ATTR) === null).toBe(true);
		expect(markedImageOrigin() === null).toBe(true);
	});

	test("veil mounts a fading copy over the origin rect and removes it", () => {
		vi.useFakeTimers();
		try {
			const origin = el();
			vi.spyOn(origin, "getBoundingClientRect").mockReturnValue({
				x: 10,
				y: 20,
				left: 10,
				top: 20,
				right: 110,
				bottom: 100,
				width: 100,
				height: 80,
				toJSON: () => ({}),
			} as DOMRect);
			veilImageOrigin(origin, "data:image/png;base64,zz");
			const veil = document.querySelector<HTMLElement>(".tr-img-lb-veil");
			expect(veil === null).toBe(false);
			expect(veil?.style.left).toBe("10px");
			expect(veil?.style.top).toBe("20px");
			expect(veil?.style.width).toBe("100px");
			expect(veil?.style.height).toBe("80px");
			expect(veil?.getAttribute("aria-hidden")).toBe("true");
			vi.advanceTimersByTime(200);
			expect(document.querySelector(".tr-img-lb-veil") === null).toBe(true);
		} finally {
			vi.useRealTimers();
			vi.restoreAllMocks();
		}
	});

	test("no veil when motion is off or the rect is empty", () => {
		const origin = el();
		vi.spyOn(origin, "getBoundingClientRect").mockReturnValue({
			x: 10,
			y: 20,
			left: 10,
			top: 20,
			right: 110,
			bottom: 100,
			width: 100,
			height: 80,
			toJSON: () => ({}),
		} as DOMRect);
		document.documentElement.classList.add("gui-motion-off");
		try {
			veilImageOrigin(origin, "data:image/png;base64,zz");
			expect(document.querySelector(".tr-img-lb-veil") === null).toBe(true);
		} finally {
			document.documentElement.classList.remove("gui-motion-off");
			vi.restoreAllMocks();
		}
		// happy-dom reports a zero rect for the unstubbed element.
		const empty = el();
		veilImageOrigin(empty, "data:image/png;base64,zz");
		expect(document.querySelector(".tr-img-lb-veil") === null).toBe(true);
	});

	test("a disconnected origin is never marked and drops the previous mark", () => {
		const origin = el();
		const gone = document.createElement("div");
		markImageOrigin(origin);
		markImageOrigin(gone);
		expect(gone.getAttribute(IMAGE_ORIGIN_ATTR) === null).toBe(true);
		expect(origin.getAttribute(IMAGE_ORIGIN_ATTR) === null).toBe(true);
		expect(markedImageOrigin() === null).toBe(true);
	});
});
