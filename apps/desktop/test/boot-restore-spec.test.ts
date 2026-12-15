import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { type BootRestoreAction, bootRestoreAction } from "../src/lib/bot-lane-open";

/**
 * Pins `spec/BootRestore.tla` to the code it models. Changing the spec's
 * source/action tokens, the decision branch order, or `bootRestoreAction`'s
 * behavior on any caller-reachable input turns this red — edit the spec
 * and the decision together, then re-run `bun run test:tla`.
 *
 * The spec's three sources are three-valued knowledge states
 * (NotRead/Absent/Owns); the mapping below is the caller (`app.tsx`)
 * invariant that "owns" is only ever produced together with a completed
 * read, and that meta ownership implies the meta table has loaded.
 */
const specText = fs.readFileSync(path.join(import.meta.dir, "..", "..", "..", "spec", "BootRestore.tla"), "utf8");

type Src = "NotRead" | "Absent" | "Owns";

function specTokenSet(name: string): string[] {
	const match = new RegExp(`${name} == \\{([^}]*)\\}`).exec(specText);
	if (!match) throw new Error(`spec is missing the ${name} set`);
	return match[1]
		.split(",")
		.map(token => token.trim().replace(/^"|"$/g, ""))
		.filter(Boolean)
		.sort();
}

/** The spec's DecideAction, transcribed branch for branch (safe mode:
 *  clear needs all three sources read-and-absent). */
function specDecide(meta: Src, bot: Src, grp: Src): BootRestoreAction {
	if (meta === "Owns") return "restore";
	if (meta === "NotRead") return "wait";
	if (bot === "Owns") return "restore-bot";
	if (grp === "Owns") return "restore-group";
	if (bot === "Absent" && grp === "Absent") return "clear";
	return "wait";
}

const SRCS: readonly Src[] = ["NotRead", "Absent", "Owns"];

describe("BootRestore.tla consistency with bootRestoreAction", () => {
	it("spec constant tables match the pinned token sets", () => {
		expect(specTokenSet("SrcStates")).toEqual(["Absent", "NotRead", "Owns"]);
		expect(specTokenSet("Actions")).toEqual(["clear", "restore", "restore-bot", "restore-group", "wait"]);
	});

	it("spec decision branches appear in the code's order", () => {
		const metaOwns = specText.indexOf('srcMeta = "Owns"');
		const botOwns = specText.indexOf('srcBot = "Owns"');
		const grpOwns = specText.indexOf('srcGrp = "Owns"');
		const clearGuard = specText.indexOf('srcGrp = "Absent"');
		expect(metaOwns).toBeGreaterThan(-1);
		expect(botOwns).toBeGreaterThan(metaOwns);
		expect(grpOwns).toBeGreaterThan(botOwns);
		expect(clearGuard).toBeGreaterThan(grpOwns);
		expect(specText).toContain('srcBot = "Absent"');
	});

	it("agrees with the code on every caller-reachable source triple", () => {
		const metaInput: Record<Src, { inMeta: boolean; metaLoaded: boolean }> = {
			NotRead: { inMeta: false, metaLoaded: false },
			Absent: { inMeta: false, metaLoaded: true },
			Owns: { inMeta: true, metaLoaded: true },
		};
		const botInput: Record<Src, { botOwnerId: string | null; botListLoaded: boolean }> = {
			NotRead: { botOwnerId: null, botListLoaded: false },
			Absent: { botOwnerId: null, botListLoaded: true },
			Owns: { botOwnerId: "some-bot", botListLoaded: true },
		};
		const grpInput: Record<Src, { groupOwnerId: string | null; groupListLoaded: boolean }> = {
			NotRead: { groupOwnerId: null, groupListLoaded: false },
			Absent: { groupOwnerId: null, groupListLoaded: true },
			Owns: { groupOwnerId: "some-room", groupListLoaded: true },
		};
		const seen = new Set<BootRestoreAction>();
		for (const meta of SRCS) {
			for (const bot of SRCS) {
				for (const grp of SRCS) {
					const action = bootRestoreAction({
						...metaInput[meta],
						...botInput[bot],
						...grpInput[grp],
					});
					seen.add(action);
					expect(action, `meta=${meta} bot=${bot} grp=${grp}`).toBe(specDecide(meta, bot, grp));
				}
			}
		}
		expect([...seen].sort()).toEqual(specTokenSet("Actions"));
	});

	it("pins code-only priorities the caller cannot produce (spec has no such state)", () => {
		// inMeta without metaLoaded: unreachable from app.tsx (a present id
		// implies a non-empty table), but the function's branch order puts
		// the meta proof first regardless — pinned so a reorder is loud.
		expect(bootRestoreAction({ inMeta: true, metaLoaded: false, botOwnerId: "some-bot", botListLoaded: true })).toBe(
			"restore",
		);
		// An owner surfaced before its loaded flag still restores lane-side.
		expect(
			bootRestoreAction({
				inMeta: false,
				metaLoaded: true,
				botOwnerId: "some-bot",
				botListLoaded: false,
				groupOwnerId: null,
				groupListLoaded: false,
			}),
		).toBe("restore-bot");
	});
});
