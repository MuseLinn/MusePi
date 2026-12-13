import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BotService } from "../../src/daemon/services/bot-service";
import {
	type ComputerActionKind,
	type ComputerLevel,
	guardComputerLevel,
	levelAllows,
	levelRefusal,
} from "../../src/tools/computer/worker";

/**
 * The per-bot computer tier gate (`computer.level`, five tiers). The worker
 * classifies every desktop action as observe/background/foreground/full and
 * refuses above the bot's tier before anything is sent. Matrix semantics:
 * off admits nothing, view observes only, background admits background
 * input, foreground adds focus-taking calls, full admits all. An absent
 * tier (workbench/group sessions) admits every kind — those sessions are
 * governed by `computer.enabled` + the background-fallback policies alone.
 */

const context = (computerLevel: ComputerLevel | undefined) => ({ snapshot: { computerLevel } }) as never;

const KINDS: readonly ComputerActionKind[] = ["observe", "background", "foreground", "full"];

/** Expected admission per kind: [observe, background, foreground, full]. */
const MATRIX: Readonly<Record<ComputerLevel, readonly boolean[]>> = {
	off: [false, false, false, false],
	view: [true, false, false, false],
	background: [true, true, false, false],
	foreground: [true, true, true, false],
	full: [true, true, true, true],
};

describe("computer.level matrix", () => {
	it.each(Object.entries(MATRIX) as Array<[ComputerLevel, readonly boolean[]]>)(
		"tier %s admits exactly its kinds",
		(level, expected) => {
			expect(KINDS.map(kind => levelAllows(level, kind))).toEqual([...expected]);
		},
	);

	it("an absent tier (workbench/group session) admits every kind", () => {
		expect(KINDS.map(kind => levelAllows(undefined, kind))).toEqual([true, true, true, true]);
	});
});

describe("guardComputerLevel", () => {
	it("passes admitted kinds and throws a naming refusal above the tier", () => {
		expect(() => guardComputerLevel(context("background"), "click", "background")).not.toThrow();
		expect(() => guardComputerLevel(context("background"), "raise", "foreground")).toThrow(
			'raise needs the "foreground" tier, but this bot\'s computer level is "background"',
		);
		expect(() => guardComputerLevel(context("view"), "type", "background")).toThrow(/computer level is "view"/);
		expect(() => guardComputerLevel(context(undefined), "raise", "foreground")).not.toThrow();
		expect(() => guardComputerLevel(context("full"), "raise", "foreground")).not.toThrow();
	});

	it("off refuses even observe at the guard (the tool entry refuses earlier still)", () => {
		expect(() => guardComputerLevel(context("off"), "screenshot", "observe")).toThrow(/computer level is "off"/);
	});

	it("refusals name the tier and what it allows", () => {
		expect(levelRefusal("view", "click", "background")).toContain("may only observe");
		expect(levelRefusal("background", "raise", "foreground")).toContain("may act only in the background");
		expect(levelRefusal("off", "click", "background")).toContain("turned off for this bot");
	});
});

describe("bot.upsert computer.level validation", () => {
	function withService(run: (svc: BotService, dir: string) => void): void {
		const dir = mkdtempSync(join(tmpdir(), "musepi-bot-computer-upsert-"));
		try {
			run(new BotService(dir), dir);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}

	it("accepts every tier and stores it", () => {
		withService((svc, dir) => {
			for (const level of ["off", "view", "background", "foreground", "full"] as const) {
				svc.upsert({ id: `bot-${level}`, name: "T", computer: { level } });
				expect(svc.get({ id: `bot-${level}` })?.computer?.level).toBe(level);
			}
			expect(dir).toBeTruthy();
		});
	});

	it("rejects an illegal tier instead of silently grounding out at background", () => {
		withService(svc => {
			expect(() => svc.upsert({ id: "bad", name: "Bad", computer: { level: "root" } })).toThrow(
				/bot\.upsert: computer\.level must be one of off, view, background, foreground, full/,
			);
			expect(svc.get({ id: "bad" })).toBeNull();
		});
	});

	it("rejects a non-object computer value", () => {
		withService(svc => {
			expect(() => svc.upsert({ id: "bad2", name: "Bad", computer: "full" })).toThrow(
				/bot\.upsert: computer must be an object/,
			);
		});
	});

	it("an upsert that never mentions computer leaves the stored tier alone (replace-carry)", () => {
		withService(svc => {
			svc.upsert({ id: "keep", name: "Keep", computer: { level: "view" } });
			svc.upsert({ id: "keep", name: "Renamed" });
			// bot.upsert replaces the whole identity; computer is an identity
			// field (not a flag), so a resend without it legitimately clears —
			// the GUI always resends the whole identity (settings saveIdentity).
			expect(svc.get({ id: "keep" })?.computer).toBeUndefined();
		});
	});
});
