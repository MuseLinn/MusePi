import { describe, expect, test } from "bun:test";
import { apply, inject, name } from "../src/plugins/pr-board/index";

/**
 * The pr-board destination is plugin-owned: the left rail row arrives via
 * `destinations.register` in the plugin's own apply (order 30 — the slot the
 * deleted host built-in occupied), so disabling the plugin removes the row
 * and its page together, with no host fallback.
 */
describe("pr-board plugin registration", () => {
	test("registers its rail destination and keyed main page in apply", () => {
		const destinations: Record<string, unknown>[] = [];
		const slots: Record<string, unknown>[] = [];
		const ctx = {
			destinations: {
				register: (destination: Record<string, unknown>) => destinations.push(destination),
			},
			slots: {
				register: (component: Record<string, unknown>) => slots.push(component),
			},
			setLabel: () => undefined,
		};
		apply(ctx as never);
		expect(name).toBe("musepi-pr-board");
		expect(inject).toContain("destinations");
		expect(inject).toContain("slots");
		expect(destinations).toEqual([
			{
				id: "prboard",
				label: "settings.prBoard",
				icon: "git-pull-request",
				order: 30,
				morphIcon: { idle: "prboard", current: "prboard" },
			},
		]);
		// A page destination, not a panel lane: no panelId, no keepsLane — the
		// host swaps the whole column to its keyed main slot on select.
		expect(destinations[0]).not.toHaveProperty("panelId");
		expect(destinations[0]).not.toHaveProperty("keepsLane");
		expect(slots).toEqual([
			{
				slot: "main",
				key: "prboard",
				moduleUrl: "./page.tsx",
				label: "问题与拉取请求",
			},
		]);
	});
});
