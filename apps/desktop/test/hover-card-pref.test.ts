import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import {
	HOVER_CARD_CHANGED_EVENT,
	HOVER_CARD_ENABLED_KEY,
	readHoverCardEnabled,
	setHoverCardEnabled,
} from "@musepi/client-core/src/lib/hover-card-pref";

afterEach(() => {
	window.localStorage.clear();
});

describe("hover-card preference", () => {
	it("defaults on when unset (KiroCrew parity)", () => {
		expect(readHoverCardEnabled()).toBe(true);
	});

	it("round-trips off/on through storage as 0/1", () => {
		setHoverCardEnabled(false);
		expect(window.localStorage.getItem(HOVER_CARD_ENABLED_KEY)).toBe("0");
		expect(readHoverCardEnabled()).toBe(false);
		setHoverCardEnabled(true);
		expect(window.localStorage.getItem(HOVER_CARD_ENABLED_KEY)).toBe("1");
		expect(readHoverCardEnabled()).toBe(true);
	});

	it("notifies same-document readers via the changed event", () => {
		let fired = 0;
		const onChange = (): void => {
			fired++;
		};
		window.addEventListener(HOVER_CARD_CHANGED_EVENT, onChange);
		setHoverCardEnabled(false);
		window.removeEventListener(HOVER_CARD_CHANGED_EVENT, onChange);
		expect(fired).toBe(1);
	});
});
