import { afterEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { IMAGE_ORIGIN_ATTR, markedImageOrigin, markImageOrigin, unmarkImageOrigin } from "../src/lib/image-origin";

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
