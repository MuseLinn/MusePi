import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listBots, readBot } from "../../src/bots/store";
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
		service.upsert({ id: "beta", name: "Beta" });
		expect(readBot("beta", agentDir)?.main).toBeUndefined();
		expect(mains(agentDir)).toEqual(["alpha"]);
	});

	test("an explicit main mark on create sweeps the previous main (exactly one)", () => {
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		service.upsert({ id: "alpha", name: "Alpha" });
		service.upsert({ id: "beta", name: "Beta", main: true });
		expect(mains(agentDir)).toEqual(["beta"]);
	});

	test("a deliberate unset is respected by edits, and the next create re-mains", () => {
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		service.upsert({ id: "alpha", name: "Alpha" });
		service.flags({ id: "alpha", main: false });
		expect(mains(agentDir)).toEqual([]);
		// An edit (rename) of an existing bot must not quietly re-main it.
		service.upsert({ id: "alpha", name: "Alpha Renamed" });
		expect(readBot("alpha", agentDir)?.main).toBeUndefined();
		// But the next CREATE fills the vacant seat again.
		service.upsert({ id: "beta", name: "Beta" });
		expect(mains(agentDir)).toEqual(["beta"]);
	});
});
