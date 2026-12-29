import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import {
	cancelActiveSendFlights,
	captureSendFlight,
	hasPendingSendFlight,
	playSendFlight,
} from "../src/lib/send-flight";

let win: Window;
let savedDescriptors: Array<{ key: string; desc: PropertyDescriptor | undefined }> = [];

const GLOBALS = ["window", "document", "Element", "HTMLElement", "getComputedStyle", "localStorage"] as const;

beforeEach(() => {
	win = new Window({ url: "http://localhost" });
	savedDescriptors = GLOBALS.map(key => ({ key, desc: Object.getOwnPropertyDescriptor(globalThis, key) }));

	const values: Record<(typeof GLOBALS)[number], unknown> = {
		window: win,
		document: win.document,
		Element: win.Element,
		HTMLElement: win.HTMLElement,
		getComputedStyle: win.getComputedStyle.bind(win),
		localStorage: win.localStorage,
	};
	for (const key of GLOBALS) {
		Object.defineProperty(globalThis, key, {
			value: values[key],
			writable: true,
			configurable: true,
		});
	}
	win.document.documentElement.classList.remove("gui-motion-off");
});

afterEach(() => {
	cancelActiveSendFlights();
	for (const { key, desc } of savedDescriptors) {
		if (desc) Object.defineProperty(globalThis, key, desc);
		else Reflect.deleteProperty(globalThis, key);
	}
	savedDescriptors = [];
	win.happyDOM.close();
});

const rect = (left: number, top: number, width: number, height: number): DOMRect => ({
	left,
	top,
	width,
	height,
	right: left + width,
	bottom: top + height,
	x: left,
	y: top,
	toJSON() {},
});

describe("zero-style-shift send-flight engine", () => {
	it("flies a pixel-identical document.body portal clone immune to ancestor containment/clipping", () => {
		const calls: Array<{ el: Element; keyframes: Keyframe[]; options: KeyframeAnimationOptions }> = [];
		(win.Element.prototype as unknown as { animate: HTMLElement["animate"] }).animate = function (
			this: Element,
			keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
			options?: number | KeyframeAnimationOptions,
		): Animation {
			calls.push({
				el: this,
				keyframes: Array.isArray(keyframes) ? keyframes : [],
				options: typeof options === "number" ? { duration: options } : (options ?? {}),
			});
			return {
				playbackRate: 1,
				startTime: 0,
				currentTime: 0,
				finished: new Promise(() => {}),
				pause() {},
				play() {},
				cancel() {},
			} as unknown as Animation;
		};

		const composer = win.document.createElement("div");
		composer.className = "gui-composer-shell";
		const editor = win.document.createElement("div");
		editor.className = "musepi-composer-editor";
		editor.getBoundingClientRect = (() => rect(360, 640, 320, 42)) as never;
		composer.appendChild(editor);
		win.document.body.appendChild(composer);

		// Simulate .gui-scene-chat containing block + clip + .gui-chat-column stacking context.
		const scene = win.document.createElement("div");
		scene.className = "gui-scene-chat";
		scene.style.contain = "layout style";
		scene.style.overflow = "clip";
		const row = win.document.createElement("div");
		row.className = "tr-row tr-row--user";
		const body = win.document.createElement("div");
		body.className = "tr-body";
		const bubble = win.document.createElement("div");
		bubble.className = "tr-md";
		bubble.id = "msg-1";
		bubble.textContent = "你好，世界";
		bubble.style.background = "rgb(20, 30, 50)";
		bubble.style.border = "1px solid rgb(80, 120, 180)";
		bubble.style.borderRadius = "16px 16px 4px 16px";
		bubble.getBoundingClientRect = (() => rect(520, 500, 220, 44)) as never;
		body.appendChild(bubble);
		row.appendChild(body);
		scene.appendChild(row);
		win.document.body.appendChild(scene);

		expect(captureSendFlight(composer as unknown as Element, "你好，世界", { scopeKey: "s1" })).toBe(true);
		expect(hasPendingSendFlight("s1")).toBe(true);
		expect(hasPendingSendFlight("s2")).toBe(false);

		expect(
			playSendFlight(row as unknown as HTMLElement, { scopeKey: "s1", curveId: "fluid", effectId: "none" }),
		).toBe(true);
		expect(hasPendingSendFlight("s1")).toBe(false);
		expect(calls.length).toBe(1);

		const clone = win.document.querySelector(".tr-send-flight-ghost--text") as unknown as HTMLElement | null;
		expect(clone).not.toBeNull();
		expect(clone!.parentElement).toBe(win.document.body as unknown as HTMLElement);
		expect(clone!.id).toBe("");
		expect(clone!.textContent).toBe("你好，世界");
		expect(clone!.style.position).toBe("fixed");
		expect(clone!.style.left).toBe("520px");
		expect(clone!.style.top).toBe("500px");
		expect(clone!.style.zIndex).toBe("1200");
		expect(clone!.style.background).toBe("rgb(20, 30, 50)");
		expect(clone!.style.border).toBe("1px solid rgb(80, 120, 180)");
		expect(clone!.style.borderRadius).toBe(bubble.style.borderRadius);
		expect(calls[0]!.el).toBe(clone as unknown as Element);

		// Underlying bubble stays in-flow (zero layout shift / zero ancestor clipping).
		expect(bubble.style.position).toBe("");
		expect(bubble.style.opacity).toBe("0");
		expect(bubble.dataset.flying).toBe("true");
		expect(row.dataset.flightLanding).toBe("1");

		const lastFrame = calls[0]!.keyframes[calls[0]!.keyframes.length - 1]!;
		expect(lastFrame.offset).toBe(1);
		expect(lastFrame.transform).toBe("translate3d(0px, 0px, 0) scale(1)");

		cancelActiveSendFlights();
		expect(win.document.querySelector(".tr-send-flight-ghost--text")).toBeNull();
		expect(bubble.dataset.flying).toBeUndefined();
		expect(row.dataset.flightLanding).toBeUndefined();
		expect(bubble.style.opacity).toBe("");
	});

	it("works cleanly with minimal WAAPI mocks lacking pause() and play()", () => {
		(win.Element.prototype as unknown as { animate: () => unknown }).animate = () => ({
			finished: new Promise(() => {}),
			cancel() {},
		});

		const composer = win.document.createElement("div");
		composer.getBoundingClientRect = (() => rect(100, 600, 260, 40)) as never;
		win.document.body.appendChild(composer);

		const row = win.document.createElement("div");
		row.className = "tr-row tr-row--user";
		const bubble = win.document.createElement("div");
		bubble.className = "tr-md";
		bubble.textContent = "Minimal mock";
		bubble.getBoundingClientRect = (() => rect(220, 480, 140, 36)) as never;
		row.appendChild(bubble);
		win.document.body.appendChild(row);

		expect(captureSendFlight(composer as unknown as Element, "Minimal mock", { scopeKey: "s-min" })).toBe(true);
		expect(() =>
			playSendFlight(row as unknown as HTMLElement, { scopeKey: "s-min", effectId: "none" }),
		).not.toThrow();
		expect(win.document.querySelectorAll(".tr-send-flight-ghost--text").length).toBe(1);
		cancelActiveSendFlights();
	});

	it("recovers when optimistic .tr-md is replaced inside .tr-vrow[data-entry-key] and pushed upward by a tail row", async () => {
		(win.Element.prototype as unknown as { animate: () => unknown }).animate = () => ({
			playbackRate: 1,
			startTime: 0,
			currentTime: 0,
			finished: new Promise(() => {}),
			cancel() {},
		});

		const composer = win.document.createElement("div");
		composer.getBoundingClientRect = (() => rect(520, 620, 120, 40)) as never;
		win.document.body.appendChild(composer);

		const scroller = win.document.createElement("div");
		scroller.className = "gui-transcript";
		scroller.getBoundingClientRect = (() => rect(260, 48, 660, 620)) as never;
		const trRoot = win.document.createElement("div");
		trRoot.className = "tr-root";
		const vrow = win.document.createElement("div");
		vrow.className = "tr-vrow";
		vrow.dataset.entryKey = "msg:1";
		const row = win.document.createElement("div");
		row.className = "tr-row tr-row--user";
		const body = win.document.createElement("div");
		body.className = "tr-body";
		const optimisticBubble = win.document.createElement("div");
		optimisticBubble.className = "tr-md";
		optimisticBubble.textContent = "你好";
		optimisticBubble.getBoundingClientRect = (() => rect(640, 500, 60, 38)) as never;
		body.appendChild(optimisticBubble);
		row.appendChild(body);
		vrow.appendChild(row);
		trRoot.appendChild(vrow);
		scroller.appendChild(trRoot);
		win.document.body.appendChild(scroller);

		expect(captureSendFlight(composer as unknown as Element, "你好", { scopeKey: "s-swap" })).toBe(true);
		expect(
			playSendFlight(row as unknown as HTMLElement, {
				scopeKey: "s-swap",
				curveId: "crisp",
				effectId: "poof-random",
				playbackRate: 4,
			}),
		).toBe(true);

		const clone = win.document.querySelector(".tr-send-flight-ghost--text") as unknown as HTMLElement | null;
		expect(clone).not.toBeNull();
		expect(clone!.style.top).toBe("500px");

		// Simulate daemon ack swapping out the optimistic bubble and pushing it up -56px.
		optimisticBubble.remove();
		const authoritativeBubble = win.document.createElement("div");
		authoritativeBubble.className = "tr-md";
		authoritativeBubble.textContent = "你好";
		authoritativeBubble.getBoundingClientRect = (() => rect(640, 444, 60, 38)) as never;
		body.appendChild(authoritativeBubble);

		// Dispatch scroll on `.gui-transcript` (must beat inner `.tr-root`).
		scroller.dispatchEvent(new win.Event("scroll"));
		expect(authoritativeBubble.style.opacity).toBe("0");
		expect(authoritativeBubble.dataset.flying).toBe("true");
		expect(clone!.style.top).toBe("444px");

		// Wait for landing timer at 4x speed (`crisp` landingMs ~264ms / 4 ≈ 66ms).
		await new Promise(resolve => setTimeout(resolve, 140));
		const fxLayer = win.document.querySelector(".mp-fx-layer") as unknown as HTMLElement | null;
		expect(fxLayer).not.toBeNull();
		expect(win.document.querySelector(".mp-poof-cluster")).not.toBeNull();

		// Shifting mid-poof moves the active smoke layer in lockstep.
		authoritativeBubble.getBoundingClientRect = (() => rect(640, 388, 60, 38)) as never;
		scroller.dispatchEvent(new win.Event("scroll"));
		expect(clone!.style.top).toBe("388px");
		expect(fxLayer!.style.transform).toBe("translate3d(0.0px, -56.0px, 0)");

		cancelActiveSendFlights();
		expect(authoritativeBubble.style.opacity).toBe("");
		expect(authoritativeBubble.dataset.flying).toBeUndefined();
		expect(win.document.querySelector(".mp-fx-layer")).toBeNull();
	});

	it("skips capture when motion is disabled", () => {
		win.document.documentElement.classList.add("gui-motion-off");
		const composer = win.document.createElement("div");
		composer.getBoundingClientRect = (() => rect(0, 0, 200, 40)) as never;
		expect(captureSendFlight(composer as unknown as Element, "hello")).toBe(false);
	});

	it("holds animation paused until rAF when deferStartToPaint is true and fires onLanding idempotently", async () => {
		const events: string[] = [];
		const rafQueue: FrameRequestCallback[] = [];
		(win as unknown as { requestAnimationFrame: (cb: FrameRequestCallback) => number }).requestAnimationFrame = (
			cb: FrameRequestCallback,
		) => {
			rafQueue.push(cb);
			return rafQueue.length;
		};
		(win as unknown as { cancelAnimationFrame: (id: number) => void }).cancelAnimationFrame = () => {};

		(win.Element.prototype as unknown as { animate: HTMLElement["animate"] }).animate = () =>
			({
				playbackRate: 1,
				startTime: 0,
				currentTime: 0,
				finished: new Promise(() => {}),
				pause() {
					events.push("pause");
				},
				play() {
					events.push("play");
				},
				cancel() {
					events.push("cancel");
				},
			}) as unknown as Animation;

		const composer = win.document.createElement("div");
		composer.getBoundingClientRect = (() => rect(360, 620, 300, 42)) as never;
		win.document.body.appendChild(composer);

		const row = win.document.createElement("div");
		row.className = "tr-row tr-row--user";
		const bubble = win.document.createElement("div");
		bubble.className = "tr-md";
		bubble.textContent = "Welcome first prompt";
		bubble.getBoundingClientRect = (() => rect(520, 120, 180, 40)) as never;
		row.appendChild(bubble);
		win.document.body.appendChild(row);

		let landingCalls = 0;
		expect(captureSendFlight(composer as unknown as Element, "Welcome first prompt", { scopeKey: "pending:1" })).toBe(
			true,
		);
		expect(
			playSendFlight(row as unknown as HTMLElement, {
				scopeKey: "pending:1",
				curveId: "crisp",
				effectId: "none",
				playbackRate: 4,
				deferStartToPaint: true,
				onLanding: () => {
					landingCalls += 1;
				},
			}),
		).toBe(true);

		// Before first paint rAF fires: held paused, landing callback NOT invoked yet.
		expect(events).toContain("pause");
		expect(events).not.toContain("play");
		expect(landingCalls).toBe(0);

		// Flush the first painted frame (trackRaf + startRaf) to start timeline & arm landing timer.
		const frameBatch = rafQueue.splice(0, rafQueue.length);
		expect(frameBatch.length).toBeGreaterThanOrEqual(1);
		for (const cb of frameBatch) cb(16);
		expect(events).toContain("play");

		// Wait for landing timer (`crisp` ~264ms / 4 ≈ 66ms).
		await new Promise(resolve => setTimeout(resolve, 130));
		expect(landingCalls).toBe(1);

		// Cancelling after landing must NOT invoke onLanding a second time.
		cancelActiveSendFlights();
		expect(landingCalls).toBe(1);
	});

	it("invokes onLanding once if a deferred flight is cancelled before first paint", () => {
		const rafQueue: FrameRequestCallback[] = [];
		const cancelledIds: number[] = [];
		(win as unknown as { requestAnimationFrame: (cb: FrameRequestCallback) => number }).requestAnimationFrame = (
			cb: FrameRequestCallback,
		) => {
			rafQueue.push(cb);
			return rafQueue.length;
		};
		(win as unknown as { cancelAnimationFrame: (id: number) => void }).cancelAnimationFrame = id => {
			cancelledIds.push(id);
		};
		(win.Element.prototype as unknown as { animate: HTMLElement["animate"] }).animate = () =>
			({
				playbackRate: 1,
				startTime: 0,
				currentTime: 0,
				finished: new Promise(() => {}),
				pause() {},
				play() {},
				cancel() {},
			}) as unknown as Animation;

		const composer = win.document.createElement("div");
		composer.getBoundingClientRect = (() => rect(100, 500, 200, 40)) as never;
		win.document.body.appendChild(composer);
		const row = win.document.createElement("div");
		row.className = "tr-row tr-row--user";
		const bubble = win.document.createElement("div");
		bubble.className = "tr-md";
		bubble.textContent = "abort me";
		bubble.getBoundingClientRect = (() => rect(400, 120, 120, 36)) as never;
		row.appendChild(bubble);
		win.document.body.appendChild(row);

		let landingCalls = 0;
		expect(captureSendFlight(composer as unknown as Element, "abort me", { scopeKey: "pending:2" })).toBe(true);
		expect(
			playSendFlight(row as unknown as HTMLElement, {
				scopeKey: "pending:2",
				deferStartToPaint: true,
				onLanding: () => {
					landingCalls += 1;
				},
			}),
		).toBe(true);
		expect(landingCalls).toBe(0);
		cancelActiveSendFlights();
		expect(landingCalls).toBe(1);
		expect(cancelledIds.length).toBeGreaterThanOrEqual(1);
	});
});
