import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import {
	DictationRunNotice,
	VoiceButton,
	VoiceStatusStrip,
} from "@musepi/client-ui-composer/src/composer/action-buttons";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

const originalLocale = getLocaleSnapshot();
const mounted: { host: HTMLElement; root: ReturnType<typeof createRoot> }[] = [];

beforeEach(() => setLocale("en-US"));
afterEach(() => {
	for (const { host, root } of mounted.splice(0)) {
		act(() => root.unmount());
		host.remove();
	}
	setLocale(originalLocale);
});

function render(node: React.ReactElement) {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.push({ host, root });
	act(() => root.render(node));
	return host;
}

describe("voice status strip", () => {
	test("states the phase in one line and keeps the cancel affordance", () => {
		const host = render(createElement(VoiceStatusStrip, { phase: "recording" }));
		const strip = host.querySelector(".gui-voice-strip");
		expect(strip?.getAttribute("data-phase")).toBe("recording");
		expect(host.querySelector(".gui-dotlevel") !== null).toBe(true);
		expect(host.querySelector(".gui-voice-strip-label")?.textContent).not.toBe("");
		expect(host.querySelector(".gui-voice-strip-hint kbd")?.textContent).toBe("Esc");
		expect(strip?.getAttribute("role")).toBe("status");
	});

	test("carries no second mic, no second level drawing and no stale hint", () => {
		const host = render(createElement(VoiceStatusStrip, { phase: "recording", seconds: 4, level: 0.5 }));
		// The transcript is painted at the caret: a second orb or rings here
		// would restate the same facts within 40px. The dot-matrix meter is
		// the one level drawing (shared with the global HUD), never a bar
		// wave or a meter too.
		expect(host.querySelector(".gui-voice-visual") === null).toBe(true);
		expect(host.querySelector(".gui-voice-ring") === null).toBe(true);
		expect(host.querySelector(".gui-voice-dot") === null).toBe(true);
		expect(host.querySelector(".gui-voice-meter") === null).toBe(true);
		expect(host.querySelector(".gui-voice-wave") === null).toBe(true);
		// "recognized text will appear here" stopped being true once it does.
		expect(host.querySelector(".gui-voice-partial") === null).toBe(true);
	});

	test("carries the clock, one dot meter driven by the level var, and the model meta", () => {
		const host = render(
			createElement(VoiceStatusStrip, { phase: "recording", seconds: 4, level: 0.5, meta: "balanced" }),
		);
		expect(host.querySelector(".gui-voice-strip-time")?.textContent).toBe("4s");
		const dots = host.querySelectorAll(".gui-dotlevel-dot");
		expect(dots.length).toBe(27);
		// The level travels as one CSS custom property (perceptually shaped:
		// 0.5 → 0.816), not per-dot styles.
		const meter = host.querySelector<HTMLElement>(".gui-dotlevel");
		expect(meter?.style.getPropertyValue("--voice-level")).toBe("0.816");
		expect(host.querySelector(".gui-voice-strip-meta")?.textContent).toBe("balanced");
	});

	test("transcribing keeps the strip for the wait but drops the meter", () => {
		const host = render(createElement(VoiceStatusStrip, { phase: "transcribing", seconds: 4, level: 0.5 }));
		const strip = host.querySelector(".gui-voice-strip");
		expect(strip?.getAttribute("data-phase")).toBe("transcribing");
		expect(host.querySelector(".gui-voice-strip-label")?.textContent).not.toBe("");
		// Nothing is being captured: a live meter would claim otherwise, and a
		// running clock would describe a recording that already ended. The
		// spinner takes the meter's place.
		expect(host.querySelector(".gui-dotlevel") === null).toBe(true);
		expect(host.querySelector(".gui-voice-spinner") !== null).toBe(true);
		expect(host.querySelector(".gui-voice-strip-time") === null).toBe(true);
	});

	test("done notice states model, processing time and pipeline effects", () => {
		const host = render(
			createElement(DictationRunNotice, {
				info: {
					rawText: "嗯，扣子聘",
					finalText: "Cordis",
					replacedCount: 1,
					cleaned: true,
					enhanced: true,
					processingMs: 180,
					audioSeconds: 4,
					modelKey: "balanced",
				},
			}),
		);
		const text = host.querySelector(".gui-voice-strip--done")?.textContent ?? "";
		expect(text).toContain("balanced");
		expect(text).toContain("180 ms");
		expect(text).toContain("Cleaned");
		expect(text).toContain("1 replacements applied");
		expect(text).toContain("Enhanced");
	});
});

describe("voice mic button", () => {
	test("recording is a state icon only — no capsule, clock or meter", () => {
		const host = render(createElement(VoiceButton, { state: "recording", onToggle: () => {} }));
		const button = host.querySelector<HTMLButtonElement>("button");
		expect(button?.className).toContain("gui-composer-ico--dictating");
		expect(button?.dataset.state).toBe("recording");
		// The clock and the wave live in the dictation strip. An expanding
		// capsule here was tried, reverted, and must not come back.
		expect(host.querySelector(".gui-voice-seconds") === null).toBe(true);
		expect(host.querySelector(".gui-voice-level") === null).toBe(true);
	});

	test("idle carries no state tint", () => {
		const host = render(createElement(VoiceButton, { state: "idle", onToggle: () => {} }));
		expect(host.querySelector<HTMLButtonElement>("button")?.className).not.toContain("--dictating");
		expect(host.querySelector<HTMLButtonElement>("button")?.dataset.state).toBe("idle");
	});

	test("transcribing shows the orb instead of a second countdown", () => {
		const host = render(createElement(VoiceButton, { state: "transcribing", onToggle: () => {} }));
		expect(host.querySelector('.gui-voice-btn-orb[data-phase="transcribing"]') !== null).toBe(true);
		expect(host.querySelector(".gui-voice-seconds") === null).toBe(true);
	});
});
