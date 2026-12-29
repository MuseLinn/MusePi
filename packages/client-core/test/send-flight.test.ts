import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import {
	cancelActiveSendFlights,
	captureSendFlight,
	hasPendingSendFlight,
	playSendFlight,
} from "../src/lib/send-flight";

let win: Window;
let origWindow: typeof globalThis.window;
let origDocument: typeof globalThis.document;
let origElement: typeof globalThis.Element;
let origHTMLElement: typeof globalThis.HTMLElement;
let origGetComputedStyle: typeof globalThis.getComputedStyle;
let origLocalStorage: typeof globalThis.localStorage;

beforeEach(() => {
	win = new Window({ url: "http://localhost" });
	origWindow = globalThis.window;
	origDocument = globalThis.document;
	origElement = globalThis.Element;
	origHTMLElement = globalThis.HTMLElement;
	origGetComputedStyle = globalThis.getComputedStyle;
	origLocalStorage = globalThis.localStorage;

	globalThis.window = win as unknown as typeof globalThis.window;
	globalThis.document = win.document as unknown as typeof globalThis.document;
	globalThis.Element = win.Element as unknown as typeof globalThis.Element;
	globalThis.HTMLElement = win.HTMLElement as unknown as typeof globalThis.HTMLElement;
	globalThis.getComputedStyle = win.getComputedStyle.bind(win) as unknown as typeof globalThis.getComputedStyle;
	globalThis.localStorage = win.localStorage as unknown as typeof globalThis.localStorage;
	win.document.documentElement.classList.remove("gui-motion-off");
});

afterEach(() => {
	cancelActiveSendFlights();
	globalThis.window = origWindow;
	globalThis.document = origDocument;
	globalThis.Element = origElement;
	globalThis.HTMLElement = origHTMLElement;
	globalThis.getComputedStyle = origGetComputedStyle;
	globalThis.localStorage = origLocalStorage;
	win.happyDOM.close();
});

function installAnimateMock(
	el: HTMLElement,
	calls: Array<{ keyframes: Keyframe[]; options: KeyframeAnimationOptions }>,
): void {
	(el as unknown as { animate: HTMLElement["animate"] }).animate = ((
		keyframes: Keyframe[],
		options?: KeyframeAnimationOptions,
	) => {
		calls.push({ keyframes, options: options ?? {} });
		const anim = {
			playbackRate: 1,
			startTime: 0,
			currentTime: 0,
			finished: Promise.resolve({} as Animation),
			pause() {},
			play() {},
			cancel() {},
		};
		return anim as unknown as Animation;
	}) as HTMLElement["animate"];
}

describe("zero-style-shift send-flight engine", () => {
	it("captures and animates the real mounted .tr-md bubble without stripping its surface styles", () => {
		const calls: Array<{ keyframes: Keyframe[]; options: KeyframeAnimationOptions }> = [];
		const composer = win.document.createElement("div");
		composer.className = "gui-composer-shell";
		const editor = win.document.createElement("div");
		editor.className = "musepi-composer-editor";
		editor.getBoundingClientRect = (() => ({
			left: 100,
			top: 640,
			width: 320,
			height: 42,
			right: 420,
			bottom: 682,
			x: 100,
			y: 640,
			toJSON() {},
		})) as never;
		composer.appendChild(editor);
		win.document.body.appendChild(composer);

		const row = win.document.createElement("div");
		row.className = "tr-row tr-row--user";
		const body = win.document.createElement("div");
		body.className = "tr-body";
		body.getBoundingClientRect = (() => ({
			left: 260,
			top: 500,
			width: 220,
			height: 44,
			right: 480,
			bottom: 544,
			x: 260,
			y: 500,
			toJSON() {},
		})) as never;
		const bubble = win.document.createElement("div");
		bubble.className = "tr-md";
		bubble.textContent = "你好，世界";
		bubble.style.background = "rgb(20, 30, 50)";
		bubble.style.border = "1px solid rgb(80, 120, 180)";
		bubble.style.borderRadius = "16px 16px 4px 16px";
		const initialRadius = bubble.style.borderRadius;
		bubble.getBoundingClientRect = (() => ({
			left: 260,
			top: 500,
			width: 220,
			height: 44,
			right: 480,
			bottom: 544,
			x: 260,
			y: 500,
			toJSON() {},
		})) as never;
		installAnimateMock(bubble as unknown as HTMLElement, calls);
		body.appendChild(bubble);
		row.appendChild(body);
		win.document.body.appendChild(row);

		// Provide animate mock on prototype so flightAllowed() passes.
		(win.Element.prototype as unknown as { animate: () => unknown }).animate = () => ({
			playbackRate: 1,
			startTime: 0,
			currentTime: 0,
			finished: Promise.resolve({}),
			pause() {},
			play() {},
			cancel() {},
		});

		expect(captureSendFlight(composer as unknown as Element, "你好，世界", { scopeKey: "s1" })).toBe(true);
		expect(hasPendingSendFlight("s1")).toBe(true);
		expect(hasPendingSendFlight("s2")).toBe(false);

		expect(
			playSendFlight(row as unknown as HTMLElement, { scopeKey: "s1", curveId: "fluid", effectId: "none" }),
		).toBe(true);
		expect(hasPendingSendFlight("s1")).toBe(false);
		expect(calls.length).toBe(1);

		// Surface styles remain identical during flight (no border/radius/bg stripping).
		expect(bubble.style.background).toBe("rgb(20, 30, 50)");
		expect(bubble.style.border).toBe("1px solid rgb(80, 120, 180)");
		expect(bubble.style.borderRadius).toBe(initialRadius);
		expect(bubble.dataset.flying).toBe("true");
		expect(row.dataset.flightLanding).toBe("1");

		const lastFrame = calls[0]!.keyframes[calls[0]!.keyframes.length - 1]!;
		expect(lastFrame.offset).toBe(1);
		expect(lastFrame.transform).toBe("translate3d(0px, 0px, 0) scale(1)");

		cancelActiveSendFlights();
		expect(bubble.dataset.flying).toBeUndefined();
		expect(row.dataset.flightLanding).toBeUndefined();
		expect(bubble.style.position).toBe("");
	});

	it("skips capture when motion is disabled", () => {
		win.document.documentElement.classList.add("gui-motion-off");
		const composer = win.document.createElement("div");
		composer.getBoundingClientRect = (() => ({
			left: 0,
			top: 0,
			width: 200,
			height: 40,
			right: 200,
			bottom: 40,
			x: 0,
			y: 0,
			toJSON() {},
		})) as never;
		expect(captureSendFlight(composer as unknown as Element, "hello")).toBe(false);
	});
});
