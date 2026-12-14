/**
 * A bot's pinned default expression (`BotIdentity.defaultMood`): the face
 * it wears ahead of live-state derivation, in the avatar axis's seven
 * states. Unset = automatic (the historical behaviour); an illegal value
 * is refused at the upsert boundary and reads back as unset from disk.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	BOT_DEFAULT_MOODS,
	type BotDefaultMood,
	type BotIdentity,
	duplicateBot,
	parseBotDefaultMood,
	readBot,
	writeBot,
} from "../../src/bots/store";

function withAgentDir(run: (dir: string) => void): void {
	const dir = mkdtempSync(join(tmpdir(), "musepi-bot-default-mood-"));
	try {
		run(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

describe("parseBotDefaultMood", () => {
	test("exact enum strings pass; anything else is unset", () => {
		for (const mood of BOT_DEFAULT_MOODS) expect(parseBotDefaultMood(mood)).toBe(mood);
		for (const bogus of ["", "idle", "thinking", "ecstatic", "WORKING", 0, 1, null, undefined, {}, []]) {
			expect(parseBotDefaultMood(bogus)).toBeUndefined();
		}
	});
});

describe("bot identity default mood round-trip", () => {
	test.each(BOT_DEFAULT_MOODS)("writes and reads the %s pin back", mood => {
		withAgentDir(dir => {
			const bot: BotIdentity = { id: "atlas", name: "Atlas", defaultMood: mood };
			writeBot(bot, dir);
			expect(readBot("atlas", dir)?.defaultMood).toBe(mood);
		});
	});

	test("a bot without one reads as automatic", () => {
		withAgentDir(dir => {
			writeBot({ id: "plain", name: "Plain" }, dir);
			expect(readBot("plain", dir)?.defaultMood).toBeUndefined();
		});
	});

	test("an invalid value on disk reads as automatic instead of failing the identity", () => {
		withAgentDir(dir => {
			writeBot({ id: "odd", name: "Odd", defaultMood: "ecstatic" as BotDefaultMood }, dir);
			const read = readBot("odd", dir);
			expect(read).not.toBeNull();
			expect(read?.defaultMood).toBeUndefined();
			expect(read?.name).toBe("Odd");
		});
	});

	test("duplicateBot carries the pin to the copy (flags do not travel, the face does)", () => {
		withAgentDir(dir => {
			writeBot({ id: "src", name: "Src", defaultMood: "waiting", main: true, pinned: true }, dir);
			const copy = duplicateBot("src", "dst", "Dst", dir);
			expect(copy.defaultMood).toBe("waiting");
			expect(copy.main).toBeUndefined();
			expect(copy.pinned).toBeUndefined();
			expect(readBot("dst", dir)?.defaultMood).toBe("waiting");
		});
	});
});
