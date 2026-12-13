/**
 * A bot's desktop-control tier (`BotIdentity.computer.level`, dsbot five-tier
 * parity): off/view/background/foreground/full, unset reads as background.
 *
 * The tier reaches the computer worker the same way `permission` reaches the
 * approval wrapper — folded into the session at create/resume time as the
 * `computer.level` override (bots/lane-policy `botComputerLevelSettings`),
 * so the execution layer reads settings, never the bot store. Workbench
 * sessions never carry the key and stay unlimited; the global
 * `computer.enabled` switch short-circuits tool appearance upstream.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { botComputerLevelSettings, laneMemorySettings } from "../../src/bots/lane-policy";
import {
	BOT_COMPUTER_LEVELS,
	type BotComputerLevel,
	type BotIdentity,
	effectiveBotComputerLevel,
	parseBotComputerLevel,
	readBot,
	writeBot,
} from "../../src/bots/store";

function withAgentDir(run: (dir: string) => void): void {
	const dir = mkdtempSync(join(tmpdir(), "musepi-bot-computer-level-"));
	try {
		run(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

describe("botComputerLevelSettings", () => {
	test("an unset tier folds to the background default", () => {
		expect(botComputerLevelSettings({ computer: undefined })).toEqual([["computer.level", "background"]]);
		expect(botComputerLevelSettings({})).toEqual([["computer.level", "background"]]);
	});

	test.each(BOT_COMPUTER_LEVELS)("%s becomes the session's computer.level override", level => {
		expect(botComputerLevelSettings({ computer: { level } })).toEqual([["computer.level", level]]);
	});

	test("an illegal stored tier also reads as background (never crashes the fold)", () => {
		expect(botComputerLevelSettings({ computer: { level: "root" as BotComputerLevel } })).toEqual([
			["computer.level", "background"],
		]);
	});

	test("workbench/group lanes never carry the fold (no computer.level in lane memory settings)", () => {
		const keys = laneMemorySettings().map(([key]) => key);
		expect(keys).not.toContain("computer.level");
	});
});

describe("parseBotComputerLevel / effectiveBotComputerLevel", () => {
	test("exact enum strings pass; anything else is unset", () => {
		for (const level of BOT_COMPUTER_LEVELS) expect(parseBotComputerLevel(level)).toBe(level);
		for (const bogus of ["", "FULL", "root", 0, 2, null, undefined, {}, []]) {
			expect(parseBotComputerLevel(bogus)).toBeUndefined();
		}
	});

	test("effective tier: pin wins, unset is background", () => {
		expect(effectiveBotComputerLevel({})).toBe("background");
		expect(effectiveBotComputerLevel({ computer: {} })).toBe("background");
		expect(effectiveBotComputerLevel({ computer: { level: "view" } })).toBe("view");
		expect(effectiveBotComputerLevel({ computer: { level: "off" } })).toBe("off");
		expect(effectiveBotComputerLevel({ computer: { level: "root" as BotComputerLevel } })).toBe("background");
	});
});

describe("bot identity computer tier round-trip", () => {
	test.each(BOT_COMPUTER_LEVELS)("writes and reads the %s tier back", level => {
		withAgentDir(dir => {
			const bot: BotIdentity = { id: "atlas", name: "Atlas", computer: { level } };
			writeBot(bot, dir);
			expect(readBot("atlas", dir)?.computer?.level).toBe(level);
		});
	});

	test("a bot without one reads as unset", () => {
		withAgentDir(dir => {
			writeBot({ id: "plain", name: "Plain" }, dir);
			expect(readBot("plain", dir)?.computer).toBeUndefined();
		});
	});

	test("an invalid value on disk reads as unset instead of failing the identity", () => {
		withAgentDir(dir => {
			writeBot({ id: "odd", name: "Odd", computer: { level: "root" as never } }, dir);
			const read = readBot("odd", dir);
			expect(read).not.toBeNull();
			expect(read?.computer).toBeUndefined();
			expect(read?.name).toBe("Odd");
		});
	});

	test("other fields survive a computer-tier write", () => {
		withAgentDir(dir => {
			writeBot({ id: "full", name: "Full", model: "magpie/x", computer: { level: "view" } }, dir);
			const read = readBot("full", dir);
			expect(read?.model).toBe("magpie/x");
			expect(read?.computer?.level).toBe("view");
		});
	});
});
