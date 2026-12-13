import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deleteBot, ensureMainBot, listBots, readBot, writeBot } from "../../src/bots/store";
import { BotService } from "../../src/daemon/services/bot-service";

/**
 * The lane's invariant: exactly one main bot, and the first bot created
 * becomes it — whichever door created it (settings dialog, first-run page,
 * import). The GUI used to re-derive this per door (only the panel dialog
 * bothered), so a first bot born through the first-run page arrived with
 * no main bot at all.
 */

function tempAgentDir(): string {
	delete process.env.MUSEPI_BOT_WORKSPACE;
	return mkdtempSync(join(tmpdir(), "bot-main-upsert-"));
}

function mains(agentDir: string): string[] {
	return listBots(agentDir)
		.filter(bot => bot.main === true)
		.map(bot => bot.id);
}

describe("bot.upsert main-bot invariant", () => {
	test("the first created bot becomes the main bot; later creates do not steal it", () => {
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		service.upsert({ id: "alpha", name: "Alpha" });
		expect(readBot("alpha", agentDir)?.main).toBe(true);
		// Main and pin are independent facts, but the first bot starts with
		// both: it is the bot the lane opens on, so it starts in the tile row.
		expect(readBot("alpha", agentDir)?.pinned).toBe(true);
		service.upsert({ id: "beta", name: "Beta" });
		expect(readBot("beta", agentDir)?.main).toBeUndefined();
		expect(readBot("beta", agentDir)?.pinned).toBeUndefined();
		expect(mains(agentDir)).toEqual(["alpha"]);
	});

	test("an explicit main mark on create sweeps the previous main (exactly one)", () => {
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		service.upsert({ id: "alpha", name: "Alpha" });
		service.upsert({ id: "beta", name: "Beta", main: true });
		expect(mains(agentDir)).toEqual(["beta"]);
		// An explicit mark does not pin: only the auto-main first bot starts tiled.
		expect(readBot("beta", agentDir)?.pinned).toBeUndefined();
	});

	test("a deliberate unset needs another main first, and edits never re-main", () => {
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		service.upsert({ id: "alpha", name: "Alpha" });
		// The floor: the only main bot cannot be unset (the lane would have
		// no default entry).
		expect(() => service.flags({ id: "alpha", main: false })).toThrow(/only main|at least one/);
		expect(mains(agentDir)).toEqual(["alpha"]);
		service.upsert({ id: "beta", name: "Beta" });
		service.flags({ id: "beta", main: true });
		expect(mains(agentDir)).toEqual(["beta"]);
		// An edit (rename) of a non-main bot must not quietly re-main it.
		service.upsert({ id: "alpha", name: "Alpha Renamed" });
		expect(readBot("alpha", agentDir)?.main).toBeUndefined();
		expect(mains(agentDir)).toEqual(["beta"]);
	});
});

describe("main floor and delete guard", () => {
	test("the main bot cannot be deleted at the service or the store layer", async () => {
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		service.upsert({ id: "alpha", name: "Alpha" });
		service.upsert({ id: "beta", name: "Beta" });
		await expect(service.delete({ id: "alpha" })).rejects.toThrow(/main/);
		expect(readBot("alpha", agentDir)).not.toBeNull();
		expect(() => deleteBot("alpha", agentDir)).toThrow(/main/);
		expect(readBot("alpha", agentDir)).not.toBeNull();
		await expect(service.delete({ id: "beta" })).resolves.toEqual({ ok: true });
		expect(readBot("beta", agentDir)).toBeNull();
	});

	test("ensureMainBot promotes the first bot of a main-less lane (the tool door)", () => {
		const agentDir = tempAgentDir();
		expect(ensureMainBot(agentDir)).toBeNull();
		writeBot({ id: "tool-two", name: "Tool Two" }, agentDir);
		writeBot({ id: "tool-one", name: "Tool One" }, agentDir);
		const promoted = ensureMainBot(agentDir);
		// Id order — the same order the lane lists in. Promotion pins too:
		// the default entry starts in the tile row.
		expect(promoted?.id).toBe("tool-one");
		expect(promoted?.pinned).toBe(true);
		expect(mains(agentDir)).toEqual(["tool-one"]);
		// Already has a main: untouched, and reports so.
		expect(ensureMainBot(agentDir)).toBeNull();
		expect(mains(agentDir)).toEqual(["tool-one"]);
	});
});
