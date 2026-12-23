import { describe, expect, test } from "bun:test";
import { listWindowBounds } from "./list-window";

describe("listWindowBounds", () => {
	test("mounts only the viewport slice plus buffer on a long list", () => {
		const bounds = listWindowBounds(200, 0, 400, 40, 4);
		expect(bounds.start).toBe(0);
		expect(bounds.end).toBeLessThan(30);
		expect(bounds.end).toBeGreaterThan(10);
		expect(bounds.padTop).toBe(0);
		expect(bounds.padBottom).toBe((200 - bounds.end) * 40);
	});

	test("advances the window after the list scrolls", () => {
		const bounds = listWindowBounds(200, 800, 400, 40, 4);
		expect(bounds.start).toBe(16);
		expect(bounds.padTop).toBe(16 * 40);
		expect(bounds.end).toBeGreaterThan(bounds.start);
		expect(bounds.end - bounds.start).toBeLessThan(30);
	});
});
