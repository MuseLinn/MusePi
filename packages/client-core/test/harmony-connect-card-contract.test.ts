import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Contract: the native connect guide groups its fields into immersed
 * cards, in the settings groups' recipe (raised surface + thin system
 * material + 22vp radius clipped, because the material paints square
 * over a radius). Three cards in intent order — connection state (only
 * when there is state to report), saved computers, how to connect —
 * and the disconnected layer's action block wears the same card skin,
 * so the guide and the chat destination speak one visual language.
 */
const HARMONY = join(import.meta.dir, "../../../apps/harmony");
const INDEX = readFileSync(join(HARMONY, "entry/src/main/ets/pages/Index.ets"), "utf8");

/** A builder's source block, from its declaration to the next builder. */
function blockOf(name: string): string {
	const start = INDEX.indexOf(`${name}() {`);
	expect(start, `${name} builder exists`).toBeGreaterThan(-1);
	const next = INDEX.indexOf("\n\t@Builder", start + 1);
	const priv = INDEX.indexOf("\n\tprivate ", start + 1);
	const ends = [next, priv].filter(end => end > start);
	const end = ends.length > 0 ? Math.min(...ends) : start + 4000;
	return INDEX.slice(start, end);
}

const CARD_MODIFIERS = [
	".borderRadius(22)",
	".clip(true)",
	".backgroundColor(this.cardBg())",
	".systemMaterial(this.surfaceMaterial())",
	".border({ width: 0.5, color: this.dividerColor() })",
];

describe("the connect guide lays its fields out as cards", () => {
	test("a status card renders only when there is state to report", () => {
		expect(INDEX).toContain("if (this.connectOffline || this.connectError !== '')");
		const block = blockOf("connectStatusCard");
		for (const modifier of CARD_MODIFIERS) expect(block).toContain(modifier);
		expect(block).toContain("connectError");
		expect(block).toContain("connect_offline");
	});

	test("saved computers sit in one card with their rows and hairlines", () => {
		const block = blockOf("connectComputers");
		for (const modifier of CARD_MODIFIERS) expect(block).toContain(modifier);
		expect(block).toContain("connect_computers");
		expect(block).toContain("this.connectHost(row.id)");
	});

	test("how-to-connect is one card: scan primary, pair and link rows", () => {
		const block = blockOf("connectMethodGroup");
		for (const modifier of CARD_MODIFIERS) expect(block).toContain(modifier);
		expect(block).toContain("shortcut_scan");
		expect(block).toContain("this.openScanner()");
		expect(block).toContain("connectMethodRow");
	});

	test("the disconnected layer's actions wear the same card", () => {
		const block = blockOf("disconnectedRow");
		for (const modifier of CARD_MODIFIERS) expect(block).toContain(modifier);
		expect(block).toContain("disconnected_reconnect");
	});
});
