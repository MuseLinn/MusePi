import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { flyToComposer } from "../src/lib/quote-flight";

/**
 * The fix-with-agent hand-off used to teleport: press the button, land in
 * the chat with text staged. The reference centre flies the quoted piece
 * onto the composer glass so the destination is visible before the view
 * swaps. The flight is a cloned chip (solid paint, not a glass pane), so
 * its fade-out at landing is the accepted leaving-element exception.
 */

interface RecordedCall {
	element: HTMLElement;
	keyframes: Array<{ transform?: string; opacity?: number }>;
}

let recorded: RecordedCall[] = [];
let restoreAnimate: (() => void) | undefined;
let restoreRect: (() => void) | undefined;
let restoreMatchMedia: (() => void) | undefined;
let reducedMotion = false;
let source: HTMLElement;
let target: HTMLElement;

function rect(targetEl: HTMLElement): DOMRect {
	const box =
		targetEl === source
			? { left: 600, top: 500, width: 120, height: 32 }
			: { left: 400, top: 700, width: 600, height: 80 };
	return {
		x: box.left,
		y: box.top,
		top: box.top,
		left: box.left,
		width: box.width,
		height: box.height,
		right: box.left + box.width,
		bottom: box.top + box.height,
		toJSON: () => ({}),
	} as DOMRect;
}

beforeEach(() => {
	recorded = [];
	reducedMotion = false;
	source = document.createElement("button");
	source.textContent = "Fix with agent";
	document.body.appendChild(source);
	target = document.createElement("div");
	target.className = "gui-composer-editor";
	document.body.appendChild(target);

	const originalAnimate = HTMLElement.prototype.animate;
	HTMLElement.prototype.animate = function (this: HTMLElement, keyframes: Keyframe[] | PropertyIndexedKeyframes) {
		recorded.push({ element: this, keyframes: keyframes as RecordedCall["keyframes"] });
		return {
			cancel: () => {},
			finish: () => {},
			playState: "finished",
			onfinish: null,
		} as unknown as Animation;
	};
	restoreAnimate = () => {
		if (originalAnimate) HTMLElement.prototype.animate = originalAnimate;
		else delete (HTMLElement.prototype as { animate?: unknown }).animate;
	};

	const originalRect = HTMLElement.prototype.getBoundingClientRect;
	HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
		return rect(this);
	};
	restoreRect = () => {
		if (originalRect) HTMLElement.prototype.getBoundingClientRect = originalRect;
		else delete (HTMLElement.prototype as { getBoundingClientRect?: unknown }).getBoundingClientRect;
	};

	const originalMatchMedia = window.matchMedia?.bind(window);
	window.matchMedia = (query: string) =>
		({
			matches: reducedMotion && query.includes("prefers-reduced-motion"),
			media: query,
			addEventListener: () => {},
			removeEventListener: () => {},
			addListener: () => {},
			removeListener: () => {},
			dispatchEvent: () => false,
			onchange: null,
		}) as MediaQueryList;
	restoreMatchMedia = () => {
		if (originalMatchMedia) window.matchMedia = originalMatchMedia;
	};
});

afterEach(() => {
	restoreAnimate?.();
	restoreRect?.();
	restoreMatchMedia?.();
	document.querySelectorAll(".gui-quote-flight").forEach(node => node.remove());
	source.remove();
	target.remove();
	document.documentElement.classList.remove("gui-motion-off");
});

describe("flyToComposer", () => {
	test("a chip flies from the source to the composer and lands fading", () => {
		expect(flyToComposer(source)).toBe(true);
		const chip = document.querySelector(".gui-quote-flight");
		expect(chip === null).toBe(false);
		expect(chip?.textContent).toContain("Fix with agent");
		const flight = recorded.find(call => call.element === chip);
		expect(flight === undefined).toBe(false);
		const last = flight!.keyframes.at(-1);
		// Lands centred on the composer editor (400 + 600/2 from 600 + 120/2
		// → dx = 40, dy = 700 - 500 + (80-32)/2 = 224) and fades only at the end.
		expect(last?.transform).toContain("translate(40px, 224px)");
		expect(last?.opacity).toBe(0);
	});

	test("no mounted composer → no flight (the staged prefill still carries the hand-off)", () => {
		target.remove();
		expect(flyToComposer(source)).toBe(false);
		expect(document.querySelector(".gui-quote-flight") === null).toBe(true);
	});

	test("reduced motion and motion-off skip the flight entirely", () => {
		reducedMotion = true;
		expect(flyToComposer(source)).toBe(false);
		reducedMotion = false;
		document.documentElement.classList.add("gui-motion-off");
		expect(flyToComposer(source)).toBe(false);
		expect(document.querySelector(".gui-quote-flight") === null).toBe(true);
		expect(recorded).toHaveLength(0);
	});
});
