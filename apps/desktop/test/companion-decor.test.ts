import { describe, expect, test } from "bun:test";
import {
	COMPANION_ACCESSORIES,
	COMPANION_DECOR_DEFAULT,
	COMPANION_DECOR_FLAGS,
	type CompanionDecor,
	companionDecor,
	setCompanionAccessory,
	setCompanionBead,
	setCompanionBeadSize,
	setCompanionBody,
	setCompanionDecorFlag,
} from "@musepi/client-core/src/lib/companion-decor";
import { PET_BODY_IDS } from "@musepi/client-core/src/lib/pet-bodies";
import { defineGlobal } from "./define-global";

/**
 * Decoration prefs (lib/companion-decor.ts). The module is small but it sits on a
 * real failure mode: the mascot's decoration is loaded from localStorage on
 * every render, so a garbled value must degrade to the defaults rather than
 * blank the orb. These tests pin the degradation rules and the flag table
 * the settings page is generated from.
 */

/** Minimal localStorage for the bun test runtime (no DOM here). */
function withStorage(seed: Record<string, string>): void {
	const map = new Map(Object.entries(seed));
	defineGlobal("localStorage", {
		getItem: (k: string) => map.get(k) ?? null,
		setItem: (k: string, v: string) => map.set(k, v),
		removeItem: (k: string) => map.delete(k),
		clear: () => map.clear(),
		key: (i: number) => [...map.keys()][i] ?? null,
		get length() {
			return map.size;
		},
	});
}

describe("pet decor — storage degradation", () => {
	test("absent storage yields the defaults", () => {
		withStorage({});
		expect(companionDecor()).toEqual(COMPANION_DECOR_DEFAULT);
	});

	test("unparseable JSON yields the defaults instead of throwing", () => {
		// A truncated write (or a hand-edited devtools value) must not take
		// the mascot down — the settings page renders this on every paint.
		withStorage({ "musepi-gui-pet-decor": "{not json" });
		expect(companionDecor()).toEqual(COMPANION_DECOR_DEFAULT);
	});

	test("a non-object payload yields the defaults", () => {
		for (const raw of ["null", "42", '"gloss"', "[]"]) {
			withStorage({ "musepi-gui-pet-decor": raw });
			expect(companionDecor()).toEqual(COMPANION_DECOR_DEFAULT);
		}
	});

	test("one bad key degrades alone — the good keys survive", () => {
		// Key-by-key resolution is the point: a future flag written by a
		// newer build (or a junk type) must not reset the flags this build
		// does understand.
		withStorage({ "musepi-gui-pet-decor": JSON.stringify({ gloss: false, future: "junk" }) });
		expect(companionDecor().gloss).toBe(false);

		withStorage({ "musepi-gui-pet-decor": JSON.stringify({ gloss: "yes" }) });
		expect(companionDecor().gloss).toBe(COMPANION_DECOR_DEFAULT.gloss);
	});

	test("unknown keys are dropped, not merged in", () => {
		withStorage({ "musepi-gui-pet-decor": JSON.stringify({ gloss: true, ghost: true }) });
		expect(Object.keys(companionDecor())).toEqual(Object.keys(COMPANION_DECOR_DEFAULT));
	});
});

describe("pet decor — writes", () => {
	test("setCompanionDecorFlag persists and round-trips through companionDecor()", () => {
		withStorage({});
		setCompanionDecorFlag("gloss", false);
		expect(companionDecor().gloss).toBe(false);
		// And back on.
		setCompanionDecorFlag("gloss", true);
		expect(companionDecor().gloss).toBe(true);
	});

	test("a write keeps the other flags it did not touch", () => {
		withStorage({});
		// Writes are read-modify-write, so one flag turning off must not
		// silently reset its siblings to the defaults.
		setCompanionDecorFlag("gloss", false);
		const before = companionDecor();
		setCompanionDecorFlag("gloss", false);
		expect(companionDecor()).toEqual(before);
	});
});

describe("pet decor — flag table", () => {
	test("every flag names a real CompanionDecor key", () => {
		const keys = new Set<string>(Object.keys(COMPANION_DECOR_DEFAULT));
		for (const flag of COMPANION_DECOR_FLAGS) {
			expect(keys.has(flag.key)).toBe(true);
		}
	});

	test("every flag carries both i18n keys (the settings page has no fallback)", () => {
		// The section renders labelKey/descKey straight through t() — a
		// missing one would put a raw English key on a zh-CN page.
		for (const flag of COMPANION_DECOR_FLAGS) {
			expect(flag.labelKey.length).toBeGreaterThan(0);
			expect(flag.descKey.length).toBeGreaterThan(0);
			expect(flag.labelKey).not.toBe(flag.descKey);
		}
	});

	test("no duplicate keys", () => {
		const seen = new Set<keyof CompanionDecor>();
		for (const flag of COMPANION_DECOR_FLAGS) {
			expect(seen.has(flag.key)).toBe(false);
			seen.add(flag.key);
		}
	});

	test("the boolean flags stay boolean; the accessory and body stay pick-one unions", () => {
		// gloss is a flag (toggle row); accessory and body are pick-one
		for (const [key, value] of Object.entries(COMPANION_DECOR_DEFAULT)) {
			if (key === "accessory") {
				expect((COMPANION_ACCESSORIES as readonly string[]).includes(value as string)).toBe(true);
			} else if (key === "body") {
				expect((PET_BODY_IDS as readonly string[]).includes(value as string)).toBe(true);
			} else if (key === "beadSize") {
				expect(typeof value).toBe("number");
			} else {
				expect(typeof value).toBe("boolean");
			}
		}
		// The flag table's key type excludes the pick-one keys — TS already
		// makes them unrepresentable there; pin the shape.
		expect(COMPANION_DECOR_FLAGS.map(f => f.key)).toEqual(["gloss"]);
		expect(Object.keys(COMPANION_DECOR_DEFAULT)).toEqual(["gloss", "accessory", "body", "bead", "beadSize"]);
	});

	test("gloss is on by default — the shell must read as lit out of the box", () => {
		expect(COMPANION_DECOR_DEFAULT.gloss).toBe(true);
	});

	test("accessory defaults to none and round-trips through setCompanionAccessory", () => {
		withStorage({});
		expect(companionDecor().accessory).toBe("none");
		setCompanionAccessory("headphones");
		expect(companionDecor().accessory).toBe("headphones");
		setCompanionAccessory("note");
		expect(companionDecor().accessory).toBe("note");
		// Switching the accessory keeps the sibling flags untouched.
		expect(companionDecor().gloss).toBe(true);
	});

	test("an unknown stored accessory degrades to none", () => {
		// A future build may retire a wear (or storage was hand-edited) —
		// an out-of-union value must not leak into the renderer's switch.
		withStorage({ "musepi-gui-pet-decor": JSON.stringify({ accessory: "tophat" }) });
		expect(companionDecor().accessory).toBe("none");

		withStorage({ "musepi-gui-pet-decor": JSON.stringify({ accessory: 3 }) });
		expect(companionDecor().accessory).toBe("none");

		// A valid value coexisting with junk keys survives.
		withStorage({ "musepi-gui-pet-decor": JSON.stringify({ accessory: "note", gloss: false }) });
		expect(companionDecor().accessory).toBe("note");
		expect(companionDecor().gloss).toBe(false);
	});
});

describe("pet decor — body", () => {
	test("body defaults to the sphere and round-trips through setCompanionBody", () => {
		withStorage({});
		expect(companionDecor().body).toBe("sphere");
		setCompanionBody("star");
		expect(companionDecor().body).toBe("star");
		// Switching the body keeps the sibling keys untouched.
		expect(companionDecor().gloss).toBe(true);
		expect(companionDecor().accessory).toBe("none");
	});

	test("an unknown or removed stored body falls back to the sphere, alone", () => {
		withStorage({ "musepi-gui-pet-decor": JSON.stringify({ body: "noteHint" }) });
		expect(companionDecor().body).toBe("sphere");

		withStorage({ "musepi-gui-pet-decor": JSON.stringify({ body: 42 }) });
		expect(companionDecor().body).toBe("sphere");

		// A valid body coexisting with a junk key survives.
		withStorage({ "musepi-gui-pet-decor": JSON.stringify({ body: "hex", gloss: "yes" }) });
		expect(companionDecor().body).toBe("hex");
		expect(companionDecor().gloss).toBe(true);
	});

	test("setCompanionBody stores the sphere fallback for an unknown id", () => {
		withStorage({});
		setCompanionBody("sphereWide");
		expect(companionDecor().body).toBe("sphere");
	});
});

describe("pet decor — bead paint mode", () => {
	test("bead defaults off with cell size 6 and round-trips both setters", () => {
		withStorage({});
		expect(companionDecor().bead).toBe(false);
		expect(companionDecor().beadSize).toBe(6);
		setCompanionBead(true);
		setCompanionBeadSize(14);
		expect(companionDecor().bead).toBe(true);
		expect(companionDecor().beadSize).toBe(14);
		// Sibling keys untouched.
		expect(companionDecor().body).toBe("sphere");
		expect(companionDecor().gloss).toBe(true);
	});

	test("stored bead size clamps to 6–28 and degrades alone", () => {
		withStorage({ "musepi-gui-pet-decor": JSON.stringify({ bead: true, beadSize: 99, body: "star" }) });
		expect(companionDecor().beadSize).toBe(28);
		expect(companionDecor().body).toBe("star");

		withStorage({ "musepi-gui-pet-decor": JSON.stringify({ beadSize: 1 }) });
		expect(companionDecor().beadSize).toBe(6);

		withStorage({ "musepi-gui-pet-decor": JSON.stringify({ beadSize: "big", bead: true }) });
		expect(companionDecor().beadSize).toBe(6);
		expect(companionDecor().bead).toBe(true);

		withStorage({ "musepi-gui-pet-decor": JSON.stringify({ bead: "yes" }) });
		expect(companionDecor().bead).toBe(false);
	});

	test("setCompanionBeadSize stores the clamped value", () => {
		withStorage({});
		setCompanionBeadSize(1000);
		expect(companionDecor().beadSize).toBe(28);
		setCompanionBeadSize(3);
		expect(companionDecor().beadSize).toBe(6);
	});
});
