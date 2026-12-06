/**
 * Desktop-surface capability: the shell reports a COMBINATION, the page applies
 * one rule to it.
 *
 * Why this needs a test: an unfolded foldable is ~940 CSS px — past the page's
 * 840px breakpoint — with a finger as its only input. Width alone therefore
 * cannot separate "desktop window" from "big phone", and the stylesheet has one
 * breakpoint that must not move (`shellLayoutForViewport` is aligned with it,
 * and `mobile.css` records the 72px dead zone a second, lower cut caused). The
 * only thing that changes for a desktop window is the `data-surface` label.
 *
 * These cases pin the decision table, including the ones that must NOT be
 * desktop: a wide finger-driven screen, and a fine pointer on a narrow one.
 */
import { afterEach, describe, expect, it } from "bun:test";
import {
	isDesktopSurface,
	reportedDesktopCapability,
	setReportedDesktopCapability,
	subscribeDesktopCapability,
} from "../src/lib/surface";

afterEach(() => setReportedDesktopCapability(null));

describe("desktop surface capability", () => {
	it("is not desktop until the shell reports something", () => {
		// A phone whose shell has not spoken yet must keep the phone layout
		// rather than briefly flashing a desktop one.
		expect(reportedDesktopCapability()).toBeNull();
		expect(isDesktopSurface()).toBe(false);
	});

	it("needs BOTH desktop mode and a fine pointer", () => {
		setReportedDesktopCapability({ desktopMode: true, pointer: "fine", hasHardwareKeyboard: true });
		expect(isDesktopSurface()).toBe(true);

		// A wide screen driven by a finger is a big phone, not a desktop: a rail
		// there would cover a transcript that has nowhere else to go.
		setReportedDesktopCapability({ desktopMode: true, pointer: "coarse", hasHardwareKeyboard: false });
		expect(isDesktopSurface()).toBe(false);

		// A fine pointer on a phone-shaped window keeps the phone IA.
		setReportedDesktopCapability({ desktopMode: false, pointer: "fine", hasHardwareKeyboard: true });
		expect(isDesktopSurface()).toBe(false);
	});

	it("treats a desktop mode with no pointing device as a big phone", () => {
		// The unfolded-foldable case in the wild: the shell may say "desktop
		// window" from width alone while the only input is a finger.
		setReportedDesktopCapability({ desktopMode: true, pointer: "coarse", hasHardwareKeyboard: true });
		expect(isDesktopSurface()).toBe(false);
	});

	it("does not branch on the keyboard field", () => {
		// `hasHardwareKeyboard` is the shell's own evidence for `desktopMode`.
		// A page that also reads it would be inferring a fact the shell already
		// decided, and a WebView cannot see a keyboard attach reliably.
		setReportedDesktopCapability({ desktopMode: true, pointer: "fine", hasHardwareKeyboard: false });
		expect(isDesktopSurface()).toBe(true);
	});

	it("notifies subscribers only when the answer actually changes", () => {
		let calls = 0;
		const unsubscribe = subscribeDesktopCapability(() => {
			calls += 1;
		});
		setReportedDesktopCapability({ desktopMode: true, pointer: "fine", hasHardwareKeyboard: true });
		expect(calls).toBe(1);
		// Re-reporting an identical payload must not churn every consumer.
		setReportedDesktopCapability({ desktopMode: true, pointer: "fine", hasHardwareKeyboard: true });
		expect(calls).toBe(1);
		setReportedDesktopCapability({ desktopMode: false, pointer: "coarse", hasHardwareKeyboard: false });
		expect(calls).toBe(2);
		unsubscribe();
		setReportedDesktopCapability(null);
		expect(calls).toBe(2);
	});
});
