import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Contract: the native (HarmonyOS) session sheet reaches parity with the
 * web SessionsSheet. The shell only renders rows and reports intents;
 * every verb stays page-side, shared with the web sheet's props through
 * one handler set in HeaderBar, so the two switchers cannot drift:
 * session-less bot/group orphans openable from the sheet, row deletes
 * (session.delete / bot.delete / group.delete) behind a confirm, and
 * create-bot / create-group entries that run the web flows (CreateBotSheet
 * with collision-free id minting via freeBotId; the web sheet's member picker,
 * armed on open).
 */
const HARMONY = join(import.meta.dir, "../../../apps/harmony");
const INDEX = readFileSync(join(HARMONY, "entry/src/main/ets/pages/Index.ets"), "utf8");
const HEADER = readFileSync(join(import.meta.dir, "../src/components/shell/HeaderBar.tsx"), "utf8");
const CREATE_BOT_SHEET = readFileSync(join(import.meta.dir, "../src/components/bot-manage/CreateBotSheet.tsx"), "utf8");
const SHEET = readFileSync(join(import.meta.dir, "../src/components/shell/SessionsSheet.tsx"), "utf8");
const CAPACITOR = readFileSync(join(import.meta.dir, "../src/lib/capacitor.ts"), "utf8");
const STRINGS_ZH = readFileSync(join(HARMONY, "entry/src/main/resources/base/element/string.json"), "utf8");
const STRINGS_EN = readFileSync(join(HARMONY, "entry/src/main/resources/en_US/element/string.json"), "utf8");

describe("the page ships orphans and accepts the new actions", () => {
	test("payload carries orphans, the create-group gate and the owner id", () => {
		expect(HEADER).toContain("orphans: orphans.map(identity =>");
		expect(HEADER).toContain("id: identity.id,");
		expect(HEADER).toContain("name: identity.name,");
		expect(HEADER).toContain("lane: identity.kind,");
		expect(HEADER).toContain("canCreateGroup: botCount >= 2");
		expect(HEADER).toContain('ownerId: session.owner?.id ?? ""');
	});

	test("identities load when the native sheet opens, not only the web one", () => {
		expect(HEADER).toContain("if (!sheetOpen && !nativeSheetOpen) return;");
	});

	test("the action channel accepts the parity verbs", () => {
		for (const verb of [
			"openBot",
			"openGroup",
			"deleteBot",
			"deleteGroup",
			"deleteSession",
			"createBot",
			"createGroup",
		]) {
			expect(CAPACITOR).toContain(`"${verb}"`);
		}
	});

	test("one handler set serves both sheets", () => {
		expect(HEADER).toContain("onOpenBot={");
		expect(HEADER).toContain("openBotIdentity(botId);");
		expect(HEADER).toContain('detail.type === "openBot") openBotIdentity(detail.id);');
		expect(HEADER).toContain('detail.type === "deleteBot") deleteBotIdentity(detail.id);');
		expect(HEADER).toContain('detail.type === "deleteSession") deleteSessionById(detail.id);');
		expect(HEADER).toContain('client.rpc("session.delete", { sessionId })');
	});
});

describe("the page reuses the web creation flows", () => {
	test("create-bot opens the shared CreateBotSheet with collision-free id minting", () => {
		expect(HEADER).toContain('detail.type === "createBot") {');
		expect(HEADER).toContain("setCreateBotOpen(true);");
		expect(HEADER).toContain("<CreateBotSheet");
		expect(HEADER).toContain("open={createBotOpen}");
		expect(HEADER).toContain("onCreateBot={() => {");
		expect(HEADER).toContain("existingBots={effectiveLaneIdentities");
		expect(CREATE_BOT_SHEET).toContain('client.rpc<Array<{ id?: unknown }>>("bot.list")');
		expect(CREATE_BOT_SHEET).toContain("const id = freeBotId(trimmedName, taken);");
	});

	test("create-group arms the web sheet's member picker", () => {
		expect(HEADER).toContain("setArmGroupPicker(true);");
		expect(SHEET).toContain("armGroupPicker = false");
		expect(SHEET).toContain("if (open && armGroupPicker) {");
		expect(SHEET).toContain("setPicking([]);");
	});
});

describe("the native sheet renders and reports them", () => {
	test("orphans join their lane and open as identities, not sessions", () => {
		expect(INDEX).toContain("orphan: true");
		expect(INDEX).toContain("row.lane === 'group' ? 'openGroup' : 'openBot'");
		expect(INDEX).toContain("this.sessionOrphans = parsed.orphans ?? [];");
	});

	test("row delete goes through a confirm to the identity-aware verb", () => {
		const start = INDEX.indexOf("private confirmRowAction(");
		expect(start).toBeGreaterThan(-1);
		const block = INDEX.slice(start, start + 1600);
		expect(block).toContain("showDialog({");
		expect(block).toContain("this.pushSessionAction(type, target);");
		expect(block).toContain("'deleteBot'");
		expect(block).toContain("'deleteGroup'");
		expect(block).toContain("'deleteSession'");
	});

	test("create entries exist, group gated on the two-bot rule", () => {
		expect(INDEX).toContain("this.sessionAction('createBot', '')");
		expect(INDEX).toContain("if (this.sessionCanCreateGroup) {");
		expect(INDEX).toContain("this.sessionAction('createGroup', '')");
	});

	test("groups carry stable keys (ResourceStr keys collide on filter)", () => {
		expect(INDEX).toContain("key: 'bot-head'");
		expect(INDEX).toContain("key: `${keyPrefix}-running`");
		expect(INDEX).toContain("(group: HarmonySessionGroup) => this.sessionGroupKey(group)");
		expect(INDEX).not.toContain("${group.header}|${group.rows.length}");
	});

	test("copy exists in both harmony locales", () => {
		for (const key of [
			"sessions_create_bot",
			"sessions_create_group",
			"sessions_delete",
			"sessions_delete_confirm_title",
		]) {
			expect(STRINGS_ZH).toContain(`"name": "${key}"`);
			expect(STRINGS_EN).toContain(`"name": "${key}"`);
		}
	});
});
