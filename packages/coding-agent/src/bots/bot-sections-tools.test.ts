import { afterEach, describe, expect, it } from "bun:test";
import * as os from "node:os";
import * as path from "node:path";
import type { CustomTool } from "@musepi/pi-coding-agent/extensibility/custom-tools/types";
import { getAgentDir, pathIsWithin } from "@musepi/pi-utils";
import { isolateDaemonDirForTest } from "../../test/helpers/daemon-dir";
import { MODELS_YML } from "../../test/helpers/daemon-models";
import {
	isolateAgentDirForTest,
	isolateConfigRootForTest,
	restoreAgentDirForTest,
	restoreConfigRootForTest,
} from "../../test/helpers/isolate-agent-dir";
import { readBotSections } from "./sections";
import { readBot, writeBot } from "./store";

// session-host freezes JOURNAL_DIR at import time; isolate it before loading the
// host (same pattern as bot-session.test.ts / room-turn.e2e.test.ts).
const daemon = isolateDaemonDirForTest("bot-sections-tools-daemon-", import.meta.dir, "bot sections tools tests");
const { DaemonSessionHost, JOURNAL_DIR } = await import("../daemon/session-host");
const { BotService } = await import("../daemon/services/bot-service");
const { createCreateBotTool, createListBotsTool, createUpdateBotTool } = await import("../tools/bot-team");

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function hostForTest() {
	if (!pathIsWithin(daemon.daemonDir, JOURNAL_DIR)) {
		throw new Error(`session-host froze JOURNAL_DIR at ${JOURNAL_DIR}, outside ${daemon.daemonDir}`);
	}
	const configRoot = await isolateConfigRootForTest("bot-sections-config-");
	const agentDir = await isolateAgentDirForTest("bot-sections-tools-");
	cleanups.push(async () => {
		await restoreAgentDirForTest(agentDir);
		await restoreConfigRootForTest(configRoot);
	});
	expect(getAgentDir()).toBe(agentDir);
	expect(pathIsWithin(os.tmpdir(), agentDir)).toBe(true);
	await Bun.write(path.join(agentDir, "models.yml"), MODELS_YML);
	writeBot({ id: "chief", name: "Chief", main: true }, agentDir);
	writeBot({ id: "writer", name: "Writer" }, agentDir);
	const host = new DaemonSessionHost();
	cleanups.push(() => host.dispose());
	const changes: number[] = [];
	host.setOnBotsChanged(() => changes.push(Date.now()));
	const service = new BotService(agentDir);
	return { host, agentDir, service, changes };
}

async function run(tool: CustomTool, args: Record<string, unknown>): Promise<Record<string, unknown>> {
	const result = (await tool.execute("call", args as never, undefined, {} as never, undefined)) as {
		content: Array<{ text: string }>;
	};
	return JSON.parse(result.content[0]!.text) as Record<string, unknown>;
}

describe("bot sections through the real host and BotService", () => {
	it("create_bot/update_bot persist to bot-sections.json, visible to BotService.sections() and list_bots", async () => {
		const { host, agentDir, service, changes } = await hostForTest();
		const chief = host.botMcpToolHandles("chief").team;

		// No sections yet: list_bots states that explicitly.
		const before = await run(createListBotsTool(chief), {});
		expect(before.sections).toEqual([]);
		expect(service.sections()).toEqual([]);

		// Main bot creates a bot directly into a NEW section: the section is
		// created at the end and the bot's identity is untouched by the grouping.
		const created = await run(createCreateBotTool(chief), { name: "Coder", section: "Engineering" });
		expect(created.ok).toBe(true);
		const coderId = (created.bot as { botId: string }).botId;
		expect(coderId).toMatch(/^bot-/);
		expect(readBot(coderId, agentDir)?.name).toBe("Coder");
		const expectedOne = [{ id: "engineering", name: "Engineering", botIds: [coderId] }];
		expect(readBotSections(agentDir)).toEqual(expectedOne);
		// UI read path (bot.sections RPC → BotService.sections) reads the same
		// on-disk document; a fresh instance proves it was persisted, not cached.
		expect(service.sections()).toEqual(expectedOne);
		expect(new BotService(agentDir).sections()).toEqual(expectedOne);
		expect(changes.length).toBeGreaterThanOrEqual(1);

		const listed = await run(createListBotsTool(chief), {});
		expect(listed.sections).toEqual(expectedOne);
		expect((listed.bots as Array<{ id: string }>).map(bot => bot.id)).toContain(coderId);

		// Moving an existing bot into the section appends it; identity file
		// fields stay what they were.
		const moved = await run(createUpdateBotTool(chief), { bot: "Writer", section: "Engineering" });
		expect(moved.ok).toBe(true);
		const expectedTwo = [{ id: "engineering", name: "Engineering", botIds: [coderId, "writer"] }];
		expect(service.sections()).toEqual(expectedTwo);
		expect(readBot("writer", agentDir)).toMatchObject({ id: "writer", name: "Writer" });
		expect(changes.length).toBeGreaterThanOrEqual(2);

		// Idempotent re-place: no duplicate membership, no new section.
		const same = await run(createUpdateBotTool(chief), { bot: "Coder", section: "Engineering" });
		expect(same.ok).toBe(true);
		expect(service.sections()).toEqual(expectedTwo);

		// Empty string removes the bot from every section, keeping the (now
		// non-empty) section; repeating it is a stable no-op.
		const ungrouped = await run(createUpdateBotTool(chief), { bot: "Writer", section: "" });
		expect(ungrouped.ok).toBe(true);
		const expectedThree = [{ id: "engineering", name: "Engineering", botIds: [coderId] }];
		expect(service.sections()).toEqual(expectedThree);
		const again = await run(createUpdateBotTool(chief), { bot: "Writer", section: "" });
		expect(again.ok).toBe(true);
		expect(service.sections()).toEqual(expectedThree);
	});

	it("a UI write through bot.sectionsSave is what list_bots reports and update_bot moves within", async () => {
		const { host, agentDir, service } = await hostForTest();
		const chief = host.botMcpToolHandles("chief").team;
		const createdCoder = await run(createCreateBotTool(chief), { name: "Coder" });
		expect(createdCoder.ok).toBe(true);
		const coderId = (createdCoder.bot as { botId: string }).botId;

		// The user's bot-lane panel saves the whole document (rename, order,
		// memberships; an id-less row gets a slug id). Do that through the exact
		// BotService method the `bot.sectionsSave` RPC calls.
		const saved = service.sectionsSave({
			sections: [
				{ id: "engineering", name: "Engineering", botIds: ["writer"] },
				{ name: "Empty", botIds: [] },
			],
		});
		expect(saved).toEqual([
			{ id: "engineering", name: "Engineering", botIds: ["writer"] },
			{ id: "empty", name: "Empty", botIds: [] },
		]);

		const listedBefore = await run(createListBotsTool(chief), {});
		expect(listedBefore.sections).toEqual(saved);

		// Tool move by existing name updates the UI's document: writer stays,
		// coder is appended, Empty survives as an empty section.
		const moved = await run(createUpdateBotTool(chief), { bot: "Coder", section: "Engineering" });
		expect(moved.ok).toBe(true);
		expect(service.sections()).toEqual([
			{ id: "engineering", name: "Engineering", botIds: ["writer", coderId] },
			{ id: "empty", name: "Empty", botIds: [] },
		]);
		// Moving into the empty section by its ID works and leaves Engineering
		// with only writer.
		const movedToId = await run(createUpdateBotTool(chief), { bot: "Coder", section: "empty" });
		expect(movedToId.ok).toBe(true);
		expect(service.sections()).toEqual([
			{ id: "engineering", name: "Engineering", botIds: ["writer"] },
			{ id: "empty", name: "Empty", botIds: [coderId] },
		]);
		const listedAfter = await run(createListBotsTool(chief), {});
		expect(listedAfter.sections).toEqual(service.sections());
		expect(readBotSections(agentDir)).toEqual(service.sections());

		// A section created by a tool is then editable/renamable by the UI:
		// tool-created new section gets the same slug id the RPC would mint.
		const created = await run(createCreateBotTool(chief), { name: "Designer", section: "New Team" });
		expect(created.ok).toBe(true);
		const designerId = (created.bot as { botId: string }).botId;
		expect(service.sections().at(-1)).toEqual({ id: "new-team", name: "New Team", botIds: [designerId] });
		const renamed = service.sectionsSave({
			sections: service
				.sections()
				.map(section => (section.id === "new-team" ? { ...section, name: "Creative" } : section)),
		});
		expect(renamed.find(section => section.id === "new-team")?.name).toBe("Creative");
		const listedRenamed = await run(createListBotsTool(chief), {});
		expect((listedRenamed.sections as Array<{ id: string; name: string }>).find(s => s.id === "new-team")?.name).toBe(
			"Creative",
		);
	});

	it("non-main bots cannot create or move sections at the tool layer or the host write boundary", async () => {
		const { host, agentDir, service } = await hostForTest();
		const chief = host.botMcpToolHandles("chief").team;
		const writer = host.botMcpToolHandles("writer").team;

		const createdCoder = await run(createCreateBotTool(chief), { name: "Coder", section: "Engineering" });
		expect(createdCoder.ok).toBe(true);
		const coderId = (createdCoder.bot as { botId: string }).botId;
		const baseline = service.sections();
		expect(baseline).toEqual([{ id: "engineering", name: "Engineering", botIds: [coderId] }]);

		// Tool layer: writer is redirected to the main bot, nothing written.
		const refusedCreate = await run(createCreateBotTool(writer), { name: "Rogue", section: "Other" });
		expect(refusedCreate.ok).toBe(false);
		expect(String(refusedCreate.error)).toContain("Chief");
		const refusedUpdate = await run(createUpdateBotTool(writer), { bot: "Coder", section: "Other" });
		expect(refusedUpdate.ok).toBe(false);
		expect(String(refusedUpdate.error)).toContain("Chief");

		// Host boundary (what MCP/other callers use) re-checks main on the
		// stored identity for both write entry points: a direct call refuses too.
		const directUpdate = await writer.updateBot({ botId: coderId, section: "Other" });
		expect("error" in directUpdate && directUpdate.error).toContain("only the main bot");
		const directCreate = await writer.createBot({ name: "Rogue", section: "Other" });
		expect("error" in directCreate && directCreate.error).toContain("only the main bot");
		expect(readBot("rogue", agentDir)).toBeNull();
		expect(service.sections()).toEqual(baseline);
		expect(readBotSections(agentDir)).toEqual(baseline);
	});

	it("list_bots hides a private bot from another bot's section membership while the main bot sees it", async () => {
		const { host, agentDir, service } = await hostForTest();
		writeBot({ id: "secret", name: "Secret", private: true }, agentDir);
		const chief = host.botMcpToolHandles("chief").team;
		const writer = host.botMcpToolHandles("writer").team;

		const moved = await run(createUpdateBotTool(chief), { bot: "Secret", section: "Hidden" });
		expect(moved.ok).toBe(true);
		expect(service.sections()).toEqual([{ id: "hidden", name: "Hidden", botIds: ["secret"] }]);

		const chiefView = await run(createListBotsTool(chief), {});
		expect(chiefView.sections).toEqual([{ id: "hidden", name: "Hidden", botIds: ["secret"] }]);
		// Writer cannot reach Secret: the section stays (it is real), but the
		// private member id is not disclosed to a bot that cannot see that bot.
		const writerView = await run(createListBotsTool(writer), {});
		expect(writerView.sections).toEqual([{ id: "hidden", name: "Hidden", botIds: [] }]);
		expect((writerView.bots as Array<{ id: string }>).map(bot => bot.id)).not.toContain("secret");
	});
});
