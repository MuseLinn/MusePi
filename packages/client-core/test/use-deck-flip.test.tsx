import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useDeckFlip } from "../src/lib/use-deck-flip";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
afterAll(() => void GlobalRegistrator.unregister());

/** Mutable per-element boxes: the stub rect source (happy-dom has no layout). */
const boxes = new Map<HTMLElement, { top: number; width: number }>();

function fakeRect(element: HTMLElement): DOMRect {
	const box = boxes.get(element) ?? { top: 0, width: 300 };
	return {
		x: 0,
		y: box.top,
		top: box.top,
		left: 0,
		width: box.width,
		height: 50,
		right: box.width,
		bottom: box.top + 50,
		toJSON: () => ({}),
	} as DOMRect;
}

interface RecordedCall {
	element: HTMLElement;
	keyframes: Array<{ transform?: string }>;
}

let recorded: RecordedCall[] = [];
let restoreAnimate: (() => void) | undefined;
let restoreRect: (() => void) | undefined;

function installStubs(): void {
	recorded = [];
	const originalAnimate = HTMLElement.prototype.animate;
	HTMLElement.prototype.animate = function (this: HTMLElement, keyframes: Keyframe[] | PropertyIndexedKeyframes) {
		recorded.push({ element: this, keyframes: keyframes as Array<{ transform?: string }> });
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
		restoreAnimate = undefined;
	};
	const originalRect = HTMLElement.prototype.getBoundingClientRect;
	HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
		return fakeRect(this);
	};
	restoreRect = () => {
		if (originalRect) HTMLElement.prototype.getBoundingClientRect = originalRect;
		else delete (HTMLElement.prototype as { getBoundingClientRect?: unknown }).getBoundingClientRect;
		restoreRect = undefined;
	};
}

let root: Root;
let host: HTMLDivElement;
let els: HTMLElement[] = [];

function Harness({ signature, collapsed }: { signature: string; collapsed: boolean }): ReactNode {
	const register = useDeckFlip({ signature, collapsed });
	return (
		<div>
			<div
				ref={el => {
					register(1, el);
					if (el && !els.includes(el)) els.push(el);
				}}
			/>
			<div
				ref={el => {
					register(2, el);
					if (el && !els.includes(el)) els.push(el);
				}}
			/>
		</div>
	);
}

function render(signature: string, collapsed: boolean): void {
	act(() => root.render(<Harness signature={signature} collapsed={collapsed} />));
}

beforeEach(() => {
	boxes.clear();
	els = [];
	installStubs();
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
	restoreAnimate?.();
	restoreRect?.();
});

describe("useDeckFlip interruption continuity", () => {
	test("a fold reversed mid-flight FLIPs from the card's current visual position, not its settled box", () => {
		// Settled layout: card 2 at top 58. Mount captures it.
		render("s1", false);
		const [, second] = els;
		boxes.set(second!, { top: 58, width: 300 });
		// First capture ran at mount with zero boxes; re-render with the real
		// settled boxes so the capture effect records them.
		recorded = [];
		render("s1", false);
		boxes.set(els[0]!, { top: 0, width: 300 });

		// Fold: card 2's layout slot moves to top 6. One FLIP from 58 → 6.
		boxes.set(second!, { top: 6, width: 291 });
		recorded = [];
		render("s1", true);
		const fold = recorded.find(call => call.element === second);
		expect(fold?.keyframes[0]?.transform).toContain("translate3d(0, 52px, 0)");

		// Mid-flight (visual top 30, WAAPI animation still running), the fold
		// reverses: layout back to 58. Continuing from the settled box (58)
		// would compute dy=0 and skip — the card would snap from its visual
		// 30 to 58 in one frame, the reported mid-fold jump. Continuity
		// measures the visual box instead: dy = 30 - 58 = -28.
		let cancelled = 0;
		second!.getAnimations = () =>
			[
				{
					playState: "running",
					animationName: "",
					cancel: () => {
						cancelled++;
					},
				},
			] as unknown as Animation[];
		boxes.set(second!, { top: 30, width: 295 });
		recorded = [];
		// The visual measurement reads 30; after cancel the layout reads 58.
		// The stub returns one box per element, so flip it inside cancel.
		const originalCancel = (second!.getAnimations() as unknown as Array<{ cancel(): void }>)[0]!.cancel;
		second!.getAnimations = () =>
			[
				{
					playState: "running",
					animationName: "",
					cancel: () => {
						originalCancel();
						boxes.set(second!, { top: 58, width: 300 });
					},
				},
			] as unknown as Animation[];
		render("s2", false);
		const resume = recorded.find(call => call.element === second);
		expect(cancelled).toBe(1);
		expect(resume?.keyframes[0]?.transform).toContain("translate3d(0, -28px, 0)");
	});

	test("a running CSS animation (the exit flight) is never cancelled by a FLIP", () => {
		render("s1", false);
		const [, second] = els;
		boxes.set(second!, { top: 58, width: 300 });
		render("s1", false);
		let cancelled = 0;
		second!.getAnimations = () =>
			[
				{
					playState: "running",
					animationName: "gui-action-toast-out",
					cancel: () => {
						cancelled++;
					},
				},
			] as unknown as Animation[];
		boxes.set(second!, { top: 6, width: 291 });
		recorded = [];
		render("s1", true);
		expect(cancelled).toBe(0);
	});
});
