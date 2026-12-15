import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { botsDir, listBots, readBot } from "./store";

/**
 * #W364-1: bot archiving converged into `hidden`. The `archivedAt` field is
 * gone from the identity contract — a legacy on-disk key reads as absent
 * (natural ignore, no migration), and the bot is an ordinary citizen again
 * (visibility is `hidden`'s call alone). Conversation-part archiving
 * (`parts`) is a different concept and is untouched.
 */
function tempAgentDir(): string {
	return mkdtempSync(join(tmpdir(), "bots-archive-"));
}

describe("legacy archivedAt is ignored (#W364-1)", () => {
	it("reads a bot.json carrying archivedAt as a normal bot", () => {
		const agentDir = tempAgentDir();
		mkdirSync(join(botsDir(agentDir), "scout"), { recursive: true });
		writeFileSync(
			join(botsDir(agentDir), "scout", "bot.json"),
			JSON.stringify({ id: "scout", name: "Scout", archivedAt: 1_700_000_000_000 }),
		);
		const bot = readBot("scout", agentDir);
		expect(bot?.name).toBe("Scout");
		expect((bot as { archivedAt?: unknown } | null)?.archivedAt).toBeUndefined();
		expect(listBots(agentDir).map(b => b.id)).toEqual(["scout"]);
	});

	it("ignores a non-finite legacy stamp without failing the read", () => {
		const agentDir = tempAgentDir();
		mkdirSync(join(botsDir(agentDir), "scout"), { recursive: true });
		writeFileSync(
			join(botsDir(agentDir), "scout", "bot.json"),
			JSON.stringify({ id: "scout", name: "Scout", archivedAt: "yesterday" }),
		);
		expect(readBot("scout", agentDir)?.name).toBe("Scout");
	});
});
