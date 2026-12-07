import { describe, expect, test } from "bun:test";
import { declareSlotProps, defineSlot, type SlotPropsOf } from "../src/index";

/**
 * The typed seam: a seat's props are declared by whoever owns the seat, and a
 * contribution's props follow from that declaration.
 *
 * Two failures this exists to catch, neither of which the runtime table can:
 * - a contribution registering into a seat with props the seat never passes (the
 *   component reads `undefined` at runtime and renders blank);
 * - a seat renamed by its owner while a contribution still names the old one.
 *
 * The map is empty in the package by design — it is the UNION of what consumers
 * declare — so the test augments it for a REAL seat (`main.conversation`) rather
 * than inventing one: a made-up seat would fail the runtime authority, which is
 * exactly the check this seam must not bypass.
 */

declare module "../src/index" {
	interface SlotPropsMap {
		"main.conversation": { label: string; count: number };
	}
}

describe("typed slot props", () => {
	test("a declared seat's props resolve to the declared shape", () => {
		const props: SlotPropsOf<"main.conversation"> = { label: "x", count: 1 };
		expect(props.label).toBe("x");
	});

	test("an undeclared seat falls back to unknown, not to never", () => {
		// Seats that exist only in the runtime table must still be registrable:
		// typing them `never` would turn every existing contribution into an error.
		const props: SlotPropsOf<"panel.shell"> = { anything: true };
		expect(props).toEqual({ anything: true });
	});

	test("the runtime authority rejects an unknown seat", () => {
		expect(() => defineSlot("not.a.seat")).toThrow(/Unknown extension slot/);
	});

	test("a declared seat passes the runtime authority too", () => {
		// The two halves must agree: a name in `SlotPropsMap` that the daemon does
		// not know would compile here and render nothing at runtime.
		expect(defineSlot("main.conversation")).toBe("main.conversation");
		expect(defineSlot("panel.shell")).toBe("panel.shell");
	});

	test("declareSlotProps checks the seat exists and types the component", () => {
		const contribution = declareSlotProps("main.conversation", {
			slot: "main.conversation",
			id: "probe",
			render: props => props.label.toUpperCase(),
		});
		expect(contribution.render({ label: "ok", count: 0 })).toBe("OK");
	});

	test("declareSlotProps refuses a seat the daemon does not declare", () => {
		// The compile-time map and the runtime table must not disagree: a seat that
		// only exists in someone's `declare module` would render nowhere.
		expect(() =>
			declareSlotProps("not.a.seat" as never, {
				slot: "not.a.seat" as never,
				id: "probe",
				render: () => null,
			}),
		).toThrow(/Unknown extension slot/);
	});
});
