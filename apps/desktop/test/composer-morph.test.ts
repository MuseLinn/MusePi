import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import {
	cancelActiveComposerMorph,
	captureComposerMorphSnapshot,
	captureWelcomeExitChrome,
	clampComposerRadiusPx,
	playComposerBidirectionalMorph,
} from "@musepi/client-ui-conversation/src/client/composer-morph";

const rect = (left: number, top: number, width: number, height: number): DOMRect => ({
	left,
	top,
	width,
	height,
	right: left + width,
	bottom: top + height,
	x: left,
	y: top,
	toJSON: () => ({}),
});

afterEach(() => {
	cancelActiveComposerMorph();
	document.body.innerHTML = "";
	document.documentElement.classList.remove("gui-motion-off");
	delete document.documentElement.dataset.perfTier;
});

function installAnimateMock() {
	const calls: Array<{ el: Element; keyframes: Keyframe[]; opts: KeyframeAnimationOptions }> = [];
	const origAnimate = Element.prototype.animate;
	Element.prototype.animate = function (
		this: Element,
		keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
		options?: number | KeyframeAnimationOptions,
	): Animation {
		calls.push({
			el: this,
			keyframes: Array.isArray(keyframes) ? keyframes : [],
			opts: typeof options === "number" ? { duration: options } : (options ?? {}),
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
	return {
		calls,
		restore() {
			Element.prototype.animate = origAnimate;
		},
	};
}

describe("bidirectional composer morph", () => {
	it("clamps pill radii (999px) to half the frame height for smooth interpolation", () => {
		expect(clampComposerRadiusPx("999px", 48)).toBe(24);
		expect(clampComposerRadiusPx("22px", 124)).toBe(22);
		expect(clampComposerRadiusPx("invalid", 20)).toBe(10);
	});

	it("morphs welcome card -> session pill and back without scaling the real wrap", () => {
		const mock = installAnimateMock();
		try {
			const scenes = document.createElement("div");
			scenes.className = "gui-scenes";
			scenes.getBoundingClientRect = () => rect(200, 48, 900, 720);
			const host = document.createElement("div");
			host.className = "gui-composer-host";
			const wrap = document.createElement("div");
			wrap.className = "gui-composer-wrap";
			const frame = document.createElement("div");
			frame.className = "gui-composer-frame";
			frame.style.backgroundColor = "rgb(255, 255, 255)";
			frame.style.borderRadius = "22px";
			frame.getBoundingClientRect = () => rect(340, 310, 620, 124);
			wrap.appendChild(frame);
			host.appendChild(wrap);
			scenes.appendChild(host);
			document.body.appendChild(scenes);

			const heroSnap = captureComposerMorphSnapshot(wrap);
			expect(heroSnap?.radiusPx).toBe(22);

			// Flip to session pill at bottom.
			frame.style.borderRadius = "999px";
			frame.getBoundingClientRect = () => rect(300, 700, 700, 48);

			expect(playComposerBidirectionalMorph({ wrap, prev: heroSnap, toSession: true, scenesEl: scenes })).toBe(true);
			expect(scenes.dataset.sceneMorph).toBe("1");
			expect(wrap.dataset.composerMorphing).toBe("1");

			const shell = scenes.querySelector<HTMLElement>(".gui-composer-morph-shell");
			expect(shell !== null).toBe(true);
			expect(shell?.style.zIndex).toBe("4");

			const shellCall = mock.calls.find(c => c.el === shell);
			expect(shellCall?.keyframes[0]?.height).toBe("124.0px");
			expect(shellCall?.keyframes[1]?.height).toBe("48.0px");
			expect(shellCall?.keyframes[0]?.borderRadius).toBe("22.0px");
			expect(shellCall?.keyframes[1]?.borderRadius).toBe("24.0px");

			// Layer B translates the wrap with ZERO scale distortion.
			const wrapCall = mock.calls.find(c => c.el === wrap);
			expect(wrapCall?.keyframes[0]?.transform).toBe("translate3d(0.0px, -314.0px, 0)");
			expect(String(wrapCall?.keyframes[0]?.transform)).not.toContain("scale(");

			// Interrupt cleanly with reverse Session → Welcome morph.
			const sessionSnap = captureComposerMorphSnapshot(wrap);
			mock.calls.length = 0;
			frame.style.borderRadius = "22px";
			frame.getBoundingClientRect = () => rect(340, 310, 620, 124);

			expect(playComposerBidirectionalMorph({ wrap, prev: sessionSnap, toSession: false, scenesEl: scenes })).toBe(
				true,
			);
			expect(scenes.querySelectorAll(".gui-composer-morph-shell").length).toBe(1);
			const revShellCall = mock.calls.find(c => c.el === scenes.querySelector(".gui-composer-morph-shell"));
			expect(revShellCall?.keyframes[0]?.borderRadius).toBe("24.0px");
			expect(revShellCall?.keyframes[1]?.borderRadius).toBe("22.0px");

			cancelActiveComposerMorph();
			expect(scenes.querySelector(".gui-composer-morph-shell") === null).toBe(true);
			expect(scenes.dataset.sceneMorph).toBeUndefined();
			expect(wrap.dataset.composerMorphing).toBeUndefined();
		} finally {
			mock.restore();
		}
	});

	it("snapshots only non-form welcome chrome and skips when reduced motion is active", () => {
		const mock = installAnimateMock();
		try {
			const wrap = document.createElement("div");
			const brand = document.createElement("div");
			brand.className = "gui-brand";
			brand.textContent = "MusePi";
			brand.getBoundingClientRect = () => rect(520, 200, 140, 32);
			const form = document.createElement("form");
			form.className = "gui-welcome-form";
			const innerBrand = document.createElement("div");
			innerBrand.className = "gui-brand";
			innerBrand.textContent = "inside-form";
			innerBrand.getBoundingClientRect = () => rect(520, 320, 80, 20);
			form.appendChild(innerBrand);
			const tip = document.createElement("p");
			tip.className = "gui-tip";
			tip.textContent = "Tip text";
			tip.getBoundingClientRect = () => rect(460, 460, 260, 20);
			wrap.append(brand, form, tip);
			document.body.appendChild(wrap);

			expect(captureWelcomeExitChrome(wrap)).toBe(true);
			const layer = document.querySelector(".gui-welcome-exit-layer");
			expect(layer !== null).toBe(true);
			expect(layer?.children.length).toBe(2);
			expect(layer?.textContent).toContain("MusePi");
			expect(layer?.textContent).toContain("Tip text");
			expect(layer?.textContent).not.toContain("inside-form");

			document.documentElement.classList.add("gui-motion-off");
			expect(captureWelcomeExitChrome(wrap)).toBe(false);
		} finally {
			mock.restore();
		}
	});
});
