import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { type BootRestoreAction, bootRestoreAction } from "../src/lib/bot-lane-open";
import {
	reopenRetryDelay,
	reopenStep,
	SESSION_REOPEN_MAX_ATTEMPTS,
	type SessionOpenOutcome,
} from "../src/lib/session-reopen";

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

/**
 * ReopenDrive.tla (W310) mirrors `reopenStep` branch for branch and pins
 * the turn/tail/proc tokens the P2/P5/P6 properties quantify over. The
 * spec's MaxAttempts (2, for state-space size) deliberately abstracts the
 * production cap (6): the grid below runs the real function at the real
 * cap, and the cfg value is pinned so widening it is a conscious edit.
 */
const reopenSpecText = fs.readFileSync(path.join(import.meta.dir, "..", "..", "..", "spec", "ReopenDrive.tla"), "utf8");
const reopenSafeCfg = fs.readFileSync(
	path.join(import.meta.dir, "..", "..", "..", "spec", "ReopenDrive_Safe.cfg"),
	"utf8",
);

function reopenTokenSet(name: string): string[] {
	const match = new RegExp(`${name} == \\{([^}]*)\\}`).exec(reopenSpecText);
	if (!match) throw new Error(`ReopenDrive spec is missing the ${name} set`);
	return match[1]
		.split(",")
		.map(token => token.trim().replace(/^"|"$/g, ""))
		.filter(Boolean)
		.sort();
}

/** DecideStep transcribed: terminal outcomes pass through; transient
 *  waits below the cap and exhausts at it; pre-attempt exhausts at the
 *  cap before consulting intent, cancels when intent moved on, else
 *  attempts. */
function specStepNext(
	intent: { generationCurrent: boolean; wanted: boolean },
	attemptsMade: number,
	maxAttempts: number,
	outcome: SessionOpenOutcome["status"] | null,
): string {
	if (outcome === "opened" || outcome === "superseded" || outcome === "failed") return outcome;
	if (outcome === "transient") return attemptsMade >= maxAttempts ? "exhausted" : "wait";
	if (attemptsMade >= maxAttempts) return "exhausted";
	if (!intent.generationCurrent || !intent.wanted) return "cancelled";
	return "attempt";
}

describe("ReopenDrive.tla consistency with reopenStep", () => {
	it("spec constant tables match the pinned token sets", () => {
		expect(reopenTokenSet("TurnStates")).toEqual(["Done", "Idle", "Streaming"]);
		expect(reopenTokenSet("TailStates")).toEqual(["AsstFinal", "ToolStarted", "User"]);
		expect(reopenTokenSet("ProcStates")).toEqual(["Alive", "Dead"]);
		expect(reopenTokenSet("StepValues")).toEqual([
			"attempt",
			"cancelled",
			"exhausted",
			"failed",
			"opened",
			"superseded",
			"wait",
		]);
		expect(reopenTokenSet("OutcomeValues")).toEqual(["failed", "none", "opened", "superseded", "transient"]);
	});

	it("spec pins the modeled attempt cap separately from the production cap", () => {
		expect(reopenSafeCfg).toContain("MaxAttempts = 2");
		expect(SESSION_REOPEN_MAX_ATTEMPTS).toBe(6);
	});

	it("agrees with reopenStep on the full intent/outcome/attempts grid", () => {
		const outcomes: Array<SessionOpenOutcome["status"] | null> = [
			null,
			"opened",
			"transient",
			"superseded",
			"failed",
		];
		const seenNext = new Set<string>();
		for (const generationCurrent of [true, false]) {
			for (const wanted of [true, false]) {
				for (const outcome of outcomes) {
					for (const attemptsMade of [0, 1, 2, SESSION_REOPEN_MAX_ATTEMPTS - 1, SESSION_REOPEN_MAX_ATTEMPTS]) {
						for (const maxAttempts of [1, 2, SESSION_REOPEN_MAX_ATTEMPTS]) {
							const step = reopenStep({
								intent: { generationCurrent, wanted },
								attemptsMade,
								maxAttempts,
								outcome,
							});
							seenNext.add(step.next);
							const label = `gen=${generationCurrent} wanted=${wanted} outcome=${outcome} made=${attemptsMade} max=${maxAttempts}`;
							expect(step.next, label).toBe(
								specStepNext({ generationCurrent, wanted }, attemptsMade, maxAttempts, outcome),
							);
							expect(step.attemptsLeft, label).toBe(Math.max(maxAttempts - attemptsMade, 0));
							// mustAbandon is exactly "exhausted while intent still owns".
							expect(step.mustAbandon, label).toBe(step.next === "exhausted" && generationCurrent && wanted);
							if (step.next === "wait") {
								expect(step.delayMs, label).toBe(reopenRetryDelay(attemptsMade));
							} else {
								expect(step.delayMs, label).toBe(0);
							}
						}
					}
				}
			}
		}
		expect([...seenNext].sort()).toEqual(reopenTokenSet("StepValues"));
	});

	it("spec properties quantify over the pinned turn/tail/proc tokens", () => {
		for (const fragment of [
			'turn = "Streaming" => proc = "Alive"',
			'tail = "AsstFinal" => turn = "Done"',
			'turn = "Done" => tail = "AsstFinal"',
			'~(interrupted /\\ turn = "Streaming")',
			"KillProc",
			"NextPrompt",
			"MsgEndComplete",
			"MsgEndToolStart",
			"SynthAbort",
		]) {
			expect(reopenSpecText, fragment).toContain(fragment);
		}
	});
});
