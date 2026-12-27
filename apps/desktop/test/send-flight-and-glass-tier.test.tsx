import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { ensureLiquidGlass } from "@musepi/client-core/src/lib/liquid-glass";
import {
	cancelActiveSendFlights,
	captureSendFlight,
	hasPendingSendFlight,
	playSendFlight,
} from "@musepi/client-core/src/lib/send-flight";

const makeRect = (left: number, top: number, width: number, height: number): DOMRect => ({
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
	cancelActiveSendFlights();
	document.body.innerHTML = "";
	document.documentElement.classList.remove("gui-motion-off");
	delete document.documentElement.dataset.perfTier;
});

describe("send-flight WAAPI FLIP engine", () => {
	it("captures text + image thumbnails and flies ghost clones to the landed user row", async () => {
		const calls: Array<{ tag: string; keyframes: Keyframe[]; opts: KeyframeAnimationOptions | undefined }> = [];
		const origAnimate = Element.prototype.animate;
		Element.prototype.animate = function (
			this: Element,
			keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
			options?: number | KeyframeAnimationOptions,
		): Animation {
			calls.push({
				tag: this.tagName,
				keyframes: Array.isArray(keyframes) ? keyframes : [],
				opts: typeof options === "number" ? { duration: options } : options,
			});
			const finished = Promise.resolve({} as Animation);
			return {
				finished,
				cancel: () => {},
			} as unknown as Animation;
		};

		try {
			const composer = document.createElement("div");
			composer.className = "gui-composer-shell";
			const ta = document.createElement("textarea");
			ta.getBoundingClientRect = () => makeRect(200, 680, 420, 48);
			const thumb = document.createElement("img");
			thumb.src = "data:image/png;base64,iVBORw0KGgo=";
			thumb.getBoundingClientRect = () => makeRect(204, 620, 56, 56);
			composer.append(thumb, ta);
			document.body.appendChild(composer);

			const captured = captureSendFlight(composer, "Hello flight", { scopeKey: "sess-1" });
			expect(captured).toBe(true);
			expect(hasPendingSendFlight("sess-1")).toBe(true);
			expect(hasPendingSendFlight("sess-other")).toBe(false);

			const row = document.createElement("div");
			row.className = "tr-row tr-row--user";
			const body = document.createElement("div");
			body.className = "tr-md";
			body.getBoundingClientRect = () => makeRect(540, 420, 180, 38);
			const destImg = document.createElement("img");
			destImg.getBoundingClientRect = () => makeRect(560, 340, 120, 72);
			row.append(destImg, body);
			document.body.appendChild(row);

			const played = playSendFlight(row, { scopeKey: "sess-1" });
			expect(played).toBe(true);
			expect(hasPendingSendFlight("sess-1")).toBe(false);
			expect(row.dataset.flightLanding).toBe("1");
			expect(document.querySelectorAll(".tr-send-flight-ghost--text").length).toBe(1);
			expect(document.querySelectorAll(".tr-send-flight-ghost--img").length).toBe(1);
			// Both text ghost & image ghost animate via WAAPI transform/opacity.
			expect(calls.length).toBeGreaterThanOrEqual(3);

			await Promise.resolve();
			await Promise.resolve();
			expect(document.querySelectorAll(".tr-send-flight-ghost").length).toBe(0);
			expect(row.dataset.flightLanding).toBeUndefined();
		} finally {
			Element.prototype.animate = origAnimate;
		}
	});

	it("skips flight capture under reduced motion or performance tier", () => {
		const composer = document.createElement("div");
		const ta = document.createElement("textarea");
		ta.getBoundingClientRect = () => makeRect(100, 500, 300, 40);
		composer.appendChild(ta);
		document.body.appendChild(composer);

		document.documentElement.classList.add("gui-motion-off");
		expect(captureSendFlight(composer, "No flight")).toBe(false);
		document.documentElement.classList.remove("gui-motion-off");

		document.documentElement.dataset.perfTier = "performance";
		expect(captureSendFlight(composer, "Perf tier")).toBe(false);
	});
});

describe("liquid-glass frost-only fast path", () => {
	it("keeps pure CSS frost on dense notification/toast stack rows without allocating SVG filters", async () => {
		ensureLiquidGlass();
		const row = document.createElement("div");
		row.className = "gui-notification-row-open gui-liquid-glass";
		Object.defineProperties(row, {
			clientWidth: { value: 320 },
			clientHeight: { value: 64 },
		});
		document.body.appendChild(row);
		await new Promise(resolve => setTimeout(resolve, 25));

		expect(row.querySelectorAll(".gui-liquid-glass-warp").length).toBe(1);
		expect(row.querySelectorAll(".gui-liquid-glass-frost").length).toBe(1);
		expect(row.dataset.lgFilter).toBeUndefined();
		expect(row.style.getPropertyValue("--gui-liquid-glass-filter")).toBe("");
	});
});
