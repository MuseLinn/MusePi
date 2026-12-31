import "./happy-dom-shim";
import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
	animateSurfaceClip,
	flySharedElementGhost,
	morphSurfaceBack,
	morphSurfaceFrom,
} from "@musepi/client-motion/client";

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
	return {
		left,
		top,
		width,
		height,
		right: left + width,
		bottom: top + height,
		x: left,
		y: top,
		toJSON: () => ({}),
	} as DOMRect;
}

describe("flySharedElementGhost", () => {
	beforeEach(() => {
		document.body.innerHTML = "";
		document.documentElement.className = "";
	});

	test("clones source, hides endpoints during flight, supports mid-flight interruption, and cleans up", async () => {
		const from = document.createElement("span");
		from.id = "avatar-from";
		from.className = "gui-agent-avatar";
		from.style.borderRadius = "9999px";
		const to = document.createElement("span");
		to.id = "avatar-to";
		to.className = "gui-agent-avatar gui-bot-settings-face--pop";
		document.body.append(from, to);

		from.getBoundingClientRect = () => makeRect(100, 20, 28, 28);
		to.getBoundingClientRect = () => makeRect(900, 80, 56, 56);

		const frames: Keyframe[][] = [];
		let finishFirst!: () => void;
		let firstCancelled = false;
		const origAnimate = HTMLElement.prototype.animate;
		HTMLElement.prototype.animate = (keyframes: Keyframe[] | PropertyIndexedKeyframes | null) => {
			if (Array.isArray(keyframes)) frames.push(keyframes);
			const idx = frames.length;
			return {
				finished: new Promise<void>(res => {
					if (idx === 1) finishFirst = res;
					else res();
				}),
				cancel() {
					if (idx === 1) firstCancelled = true;
				},
			} as unknown as Animation;
		};

		try {
			const first = flySharedElementGhost(from, to, { key: "test-avatar" });
			expect(first).toBeDefined();
			expect(from.style.opacity).toBe("0");
			expect(to.style.opacity).toBe("0");
			expect(to.style.animation).toBe("none");

			const ghost1 = document.body.querySelector<HTMLElement>('[aria-hidden="true"]')!;
			expect(ghost1 !== null).toBe(true);
			expect(ghost1.hasAttribute("id")).toBe(false);
			expect(ghost1.style.position).toBe("fixed");
			expect(frames[0]?.[1]).toEqual({
				transform: "translate3d(800.00px, 60.00px, 0px) scale(2.0000, 2.0000)",
			});

			// Interrupt mid-flight: second flight starts from the live ghost box and cancels the first.
			ghost1.getBoundingClientRect = () => makeRect(500, 50, 42, 42);
			let finished = false;
			const second = flySharedElementGhost(to, from, {
				key: "test-avatar",
				onFinished: () => {
					finished = true;
				},
			});
			expect(firstCancelled).toBe(true);
			expect(document.body.querySelectorAll('[aria-hidden="true"]')).toHaveLength(1);
			expect(frames[1]?.[1]).toEqual({
				transform: "translate3d(-400.00px, -30.00px, 0px) scale(0.6667, 0.6667)",
			});

			finishFirst();
			await second?.finished;
			expect(finished).toBe(true);
			expect(document.body.querySelectorAll('[aria-hidden="true"]')).toHaveLength(0);
			expect(from.style.opacity).toBe("");
			expect(to.style.opacity).toBe("");
			expect(to.style.animation).toBe("");
		} finally {
			HTMLElement.prototype.animate = origAnimate;
		}
	});

	test("bypasses animation when motion is disabled", () => {
		document.documentElement.classList.add("gui-motion-off");
		const from = document.createElement("span");
		const to = document.createElement("span");
		document.body.append(from, to);
		let finished = false;
		const res = flySharedElementGhost(from, to, {
			key: "disabled",
			onFinished: () => {
				finished = true;
			},
		});
		expect(res).toBeUndefined();
		expect(finished).toBe(true);
		expect(document.body.querySelectorAll('[aria-hidden="true"]')).toHaveLength(0);
	});

	test("ChatView routes avatar-island panel open/close through live clip + ghost instead of View Transitions", () => {
		const chatView = readFileSync(
			resolve(import.meta.dir, "../../../packages/client/ui-conversation/src/client/ChatView.tsx"),
			"utf8",
		);
		expect(chatView).toContain("flySharedElementGhost(");
		expect(chatView).not.toContain("gui-vt-agent-island-open");
		expect(chatView).not.toContain("gui-vt-agent-island-close");
		expect(chatView).not.toContain("morphSurfaceBack(");
		expect(chatView).toContain('extraClass: "gui-vt-agent-island"');
	});

	test("morphSurfaceFrom clears tracked leaving surfaces without scanning open dialogs", async () => {
		const doc = document as Document & {
			startViewTransition?: (cb: () => void) => { finished: Promise<void> };
		};
		const prevStart = doc.startViewTransition;
		const prevQuery = doc.querySelectorAll.bind(doc);
		const prevGetCs = globalThis.getComputedStyle;
		const openDialog = document.createElement("div");
		openDialog.className = "gui-dialog";
		const leavingDialog = document.createElement("div");
		leavingDialog.className = "gui-dialog gui-dialog--plugin";
		const card = document.createElement("button");
		document.body.append(openDialog, leavingDialog, card);

		let styleCalls = 0;
		globalThis.getComputedStyle = ((el: Element) => {
			styleCalls += 1;
			return prevGetCs(el);
		}) as typeof getComputedStyle;
		const queriedSelectors: string[] = [];
		doc.querySelectorAll = ((selector: string) => {
			queriedSelectors.push(selector);
			return prevQuery(selector);
		}) as typeof doc.querySelectorAll;

		const resolvers: Array<() => void> = [];
		doc.startViewTransition = (cb: () => void) => {
			cb();
			return {
				finished: new Promise<void>(res => {
					resolvers.push(res);
				}),
			};
		};

		try {
			morphSurfaceBack(leavingDialog, card, "plugin-detail", () => {});
			styleCalls = 0;
			queriedSelectors.length = 0;
			morphSurfaceFrom(card, "plugin-detail", () => {});
			// Tracked leaving dialog is cleared directly in O(1); non-closing `.gui-dialog` is never scanned.
			expect(leavingDialog.style.viewTransitionName).toBe("none");
			expect(queriedSelectors.includes(".gui-dialog")).toBe(false);
			expect(queriedSelectors.includes(".gui-dialog--closing")).toBe(true);
			expect(styleCalls).toBe(0);
			for (const r of resolvers) r();
			await Promise.resolve();
			await Promise.resolve();
		} finally {
			doc.startViewTransition = prevStart;
			doc.querySelectorAll = prevQuery;
			globalThis.getComputedStyle = prevGetCs;
		}
	});

	test("animateSurfaceClip skips getComputedStyle when WAAPI progress is finite", () => {
		const surface = document.createElement("div");
		const anchor = document.createElement("button");
		document.body.append(surface, anchor);
		surface.getBoundingClientRect = () => makeRect(60, 50, 240, 600);
		anchor.getBoundingClientRect = () => makeRect(70, 70, 26, 26);

		const prevGetCs = globalThis.getComputedStyle;
		let surfaceStyleReads = 0;
		globalThis.getComputedStyle = ((el: Element) => {
			if (el === surface) surfaceStyleReads += 1;
			return prevGetCs(el);
		}) as typeof getComputedStyle;

		const origAnimate = surface.animate;
		let progress = 0.5;
		surface.animate = (() => {
			return {
				finished: new Promise<void>(() => {}),
				cancel() {},
				effect: { getComputedTiming: () => ({ progress }) },
			} as unknown as Animation;
		}) as typeof surface.animate;

		try {
			animateSurfaceClip(surface, anchor, () => {}, { direction: "to-anchor" });
			surfaceStyleReads = 0;
			progress = 0.4;
			animateSurfaceClip(surface, anchor, () => {}, { direction: "from-anchor" });
			expect(surfaceStyleReads).toBe(0);
		} finally {
			surface.animate = origAnimate;
			globalThis.getComputedStyle = prevGetCs;
		}
	});
});
