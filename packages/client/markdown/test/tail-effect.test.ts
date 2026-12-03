import { describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { advanceTail, EMPTY_TAIL, graphemeSpans } from "../src/tail-effect";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

function host(): HTMLElement {
	const el = document.createElement("div");
	document.body.appendChild(el);
	return el;
}

/**
 * The streaming tail's per-character effect. What matters is that a character
 * animates exactly once: a growing tail appends only its delta, and a tail
 * replaced by the advancing markdown cut starts over instead of replaying the
 * characters already shown.
 */
describe("streaming tail effect", () => {
	it("appends one span per grapheme of the delta only", () => {
		const el = host();
		let state = advanceTail(el, "ab", "typewriter", EMPTY_TAIL);
		expect(el.querySelectorAll("span").length).toBe(2);

		state = advanceTail(el, "abc", "typewriter", state);
		// The earlier two are NOT re-created: only "c" was added.
		expect(el.querySelectorAll("span").length).toBe(3);
		expect(el.textContent).toBe("abc");
	});

	it("keeps newlines as text so a line break is not a span", () => {
		const el = host();
		advanceTail(el, "a\nb", "typewriter", EMPTY_TAIL);
		expect(el.textContent).toBe("a\nb");
		expect(el.querySelectorAll("span").length).toBe(2);
	});

	it("starts over when the cut advanced and does not replay", () => {
		const el = host();
		let state = advanceTail(el, "first tail", "typewriter", EMPTY_TAIL);
		expect(el.querySelectorAll("span").length).toBe(10);

		// A balanced blank line moved the old tail into the markdown head: the new
		// tail is unrelated text, so the container is cleared first.
		state = advanceTail(el, "new", "typewriter", state);
		expect(el.textContent).toBe("new");
		expect(el.querySelectorAll("span").length).toBe(3);
	});

	it("adds no spans for the shimmer preset", () => {
		const el = host();
		advanceTail(el, "abc", "shimmer", EMPTY_TAIL);
		expect(el.querySelectorAll("span").length).toBe(0);
		expect(el.textContent).toBe("abc");
	});

	it("folds settled characters to text so a long tail cannot grow without bound", () => {
		// The contract this pins is a performance one: every live char is an
		// `inline-block` box, and a reply streams hundreds of them. Measured on a
		// device, keeping them all cost 67ms per frame against 33ms once the old
		// ones were folded — so the bound is behaviour, not an optimisation detail.
		const el = host();
		let state = EMPTY_TAIL;
		const text = "abcdefghijklmnopqrstuvwxyz0123456789".repeat(3);
		for (let i = 1; i <= text.length; i++) {
			state = advanceTail(el, text.slice(0, i), "typewriter", state);
		}
		// The whole text is still on screen...
		expect(el.textContent).toBe(text);
		// ...but only the newest window is still animated spans.
		expect(el.querySelectorAll("span").length).toBeLessThanOrEqual(24);
	});

	it("counts a grapheme cluster as one character", () => {
		// Family emoji + combining accent: one visible character each.
		expect(graphemeSpans("👨‍👩‍👧").length).toBe(1);
		expect(graphemeSpans("e\u0301").length).toBe(1);
		expect(graphemeSpans("ab").length).toBe(2);
	});
});
