/**
 * A bot's own approval level (`BotIdentity.permission` — not to be confused
 * with the bot's agent `preset`, which selects a bundled agent composition).
 * See the naming note in `tools/approval-tiers.ts`.
 *
 * The property that matters: a bot's preset must reach the tool wrapper
 * through the SAME setting the rest of the app reads. If it became a second
 * mechanism, the wrapper would have two answers to "may this run" and only
 * one of them would be tested.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { botPermissionSettings } from "../../src/bots/lane-policy";
import { type BotIdentity, readBot, writeBot } from "../../src/bots/store";

function withAgentDir(run: (dir: string) => void): void {
	const dir = mkdtempSync(join(tmpdir(), "musepi-bot-permission-"));
	try {
		run(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

describe("botPermissionSettings", () => {
	test("a bot with no preset defaults to review instead of inheriting the global mode", () => {
		expect(botPermissionSettings(undefined)).toEqual([["tools.approvalMode", "review"]]);
	});

	test.each(["always-ask", "write", "review", "yolo"] as const)(
		"%s becomes a session override of tools.approvalMode",
		mode => {
			expect(botPermissionSettings(mode)).toEqual([["tools.approvalMode", mode]]);
		},
	);
});

describe("bot identity permission round-trip", () => {
	test("writes and reads the preset back", () => {
		withAgentDir(dir => {
			const bot: BotIdentity = { id: "atlas", name: "Atlas", permission: "review" };
			writeBot(bot, dir);
			expect(readBot("atlas", dir)?.permission).toBe("review");
		});
	});

	test("a bot without one reads as not-set", () => {
		withAgentDir(dir => {
			writeBot({ id: "plain", name: "Plain" }, dir);
			expect(readBot("plain", dir)?.permission).toBeUndefined();
		});
	});

	test("an invalid value on disk reads as not-set instead of failing the identity", () => {
		withAgentDir(dir => {
			// Simulate a hand-edited or downgraded file.
			writeBot({ id: "odd", name: "Odd", permission: "root" as never }, dir);
			const read = readBot("odd", dir);
			expect(read).not.toBeNull();
			expect(read?.permission).toBeUndefined();
			// The identity itself survives: a bad preset must not cost the name.
			expect(read?.name).toBe("Odd");
		});
	});

	test("other fields survive a permission write", () => {
		withAgentDir(dir => {
			writeBot({ id: "full", name: "Full", model: "magpie/x", workspace: "C:/tmp/w", permission: "write" }, dir);
			const read = readBot("full", dir);
			expect(read).toMatchObject({ model: "magpie/x", workspace: "C:/tmp/w", permission: "write" });
		});
	});
});
