import { describe, expect, it } from "bun:test";
import { memoryDirectoryFor } from "@musepi/pi-coding-agent/memory-backend/memory-directory";

/**
 * One rewrite, four backends.
 *
 * MuseMem encodes the directory into a folder name, mnemopi hashes it into a
 * bank, Hindsight appends it to a bank id, Sharpshooter hashes it into a bank
 * directory. None of them knows about bots or rooms; all of them derive their
 * store from this value. So this is where "a bot's memory is the bot's" has to
 * hold, or one backend silently keeps the old behaviour.
 */
describe("memory directory for a session", () => {
	it("leaves a project session on its own folder", () => {
		expect(memoryDirectoryFor("/work/musepi")).toBe("/work/musepi");
		expect(memoryDirectoryFor("/work/musepi", "  ")).toBe("/work/musepi");
	});

	it("moves a bot off its working folder", () => {
		// The whole point: a bot whose workspace is one of the person's projects
		// must not answer from that project's memory.
		const dir = memoryDirectoryFor("/work/musepi", "bot:hagen");
		expect(dir).not.toBe("/work/musepi");
		expect(dir).not.toContain("/work/musepi/");
	});

	it("gives two bots in one folder two stores", () => {
		const a = memoryDirectoryFor("/work/shared", "bot:a");
		const b = memoryDirectoryFor("/work/shared", "bot:b");
		expect(a).not.toBe(b);
	});

	it("keeps a bot and a room apart", () => {
		expect(memoryDirectoryFor("/work/x", "bot:x")).not.toBe(memoryDirectoryFor("/work/x", "group:x"));
	});

	it("does not depend on the working folder", () => {
		// A bot that moves its workspace keeps its memory: the id decides, not
		// where the files happen to be.
		const first = memoryDirectoryFor("/work/one", "bot:hagen");
		const second = memoryDirectoryFor("/other/two", "bot:hagen");
		expect(first.split(/[\\/]/).at(-1)).toBe(second.split(/[\\/]/).at(-1));
	});
});
