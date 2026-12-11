import { describe, expect, test } from "bun:test";
import type { CustomTool } from "@musepi/pi-coding-agent/extensibility/custom-tools/types";
import {
	type BotTeamBot,
	type BotTeamGroup,
	type BotTeamHandle,
	createCreateBotTool,
	createCreateGroupTool,
	createListBotsTool,
	createPostToGroupTool,
} from "@musepi/pi-coding-agent/tools/bot-team";

/**
 * The team tools against an in-memory roster: Chief (main) and Writer, plus one
 * group. The handle is the seam the daemon host fills from the stores, so these
 * tests pin the TOOL contract — main-only creation, duplicate-name refusal,
 * creator-joins-group, membership-gated posting — without a filesystem.
 */
function team(senderId: string) {
	const bots: BotTeamBot[] = [
		{ id: "chief", name: "Chief", title: "Lead", main: true },
		{ id: "writer", name: "Writer", title: "画师", description: "画图" },
	];
	const groups: BotTeamGroup[] = [
		{
			id: "design",
			name: "Design",
			memberIds: ["chief", "writer"],
			memberNames: ["Chief", "Writer"],
			responderKind: "member",
		},
	];
	const createdBots: Array<Record<string, unknown>> = [];
	const createdGroups: Array<Record<string, unknown>> = [];
	const posted: Array<Record<string, unknown>> = [];
	const handle: BotTeamHandle = {
		sender: () => senderId,
		isMain: () => bots.find(bot => bot.id === senderId)?.main === true,
		mainBot: () => {
			const main = bots.find(bot => bot.main === true);
			return main ? { id: main.id, name: main.name } : null;
		},
		roster: () => ({ bots: [...bots], groups: [...groups] }),
		resolveBot: target => {
			const byId = bots.find(bot => bot.id === target);
			if (byId) return { botId: byId.id, name: byId.name };
			const byName = bots.filter(bot => bot.name === target);
			if (byName.length === 1) return { botId: byName[0]!.id, name: byName[0]!.name };
			if (byName.length > 1) return { error: `ambiguous` };
			return { error: `no bot matches "${target}"` };
		},
		resolveGroup: target => {
			const byId = groups.find(group => group.id === target);
			if (byId) return { groupId: byId.id, name: byId.name, memberIds: [...byId.memberIds] };
			const byName = groups.filter(group => group.name === target);
			if (byName.length === 1)
				return { groupId: byName[0]!.id, name: byName[0]!.name, memberIds: [...byName[0]!.memberIds] };
			return { error: `no group matches "${target}"` };
		},
		createBot: input => {
			createdBots.push({ ...input });
			const bot: BotTeamBot = { id: input.name.toLowerCase(), name: input.name };
			bots.push(bot);
			return { botId: bot.id, name: bot.name };
		},
		createGroup: input => {
			createdGroups.push({ ...input });
			return { groupId: "new-group", name: input.name, memberIds: [...input.memberIds] };
		},
		postToGroup: async input => {
			posted.push({ ...input });
			return { spoke: [{ botId: "writer", text: "收到" }], failed: [] };
		},
	};
	return { handle, bots, groups, createdBots, createdGroups, posted };
}

async function run(tool: CustomTool, args: Record<string, unknown>): Promise<Record<string, unknown>> {
	const result = (await tool.execute("call", args as never, undefined, {} as never, undefined)) as {
		content: Array<{ text: string }>;
	};
	return JSON.parse(result.content[0]!.text) as Record<string, unknown>;
}

describe("list_bots", () => {
	test("reports the roster with self marked and create rights stated", async () => {
		const { handle } = team("writer");
		const result = await run(createListBotsTool(handle), {});
		expect(result.ok).toBe(true);
		expect(result.self).toBe("writer");
		expect(result.canCreate).toBe(false);
		const bots = result.bots as Array<Record<string, unknown>>;
		expect(bots).toHaveLength(2);
		expect(bots.find(bot => bot.id === "writer")?.self).toBe(true);
		expect(bots.find(bot => bot.id === "chief")?.main).toBe(true);
		const groups = result.groups as Array<Record<string, unknown>>;
		expect(groups[0]).toMatchObject({ id: "design", memberNames: ["Chief", "Writer"] });
	});
});

describe("create_bot", () => {
	test("refuses a non-main bot and names the main bot to ask", async () => {
		const { handle, createdBots } = team("writer");
		const result = await run(createCreateBotTool(handle), { name: "Coder" });
		expect(result.ok).toBe(false);
		expect(String(result.error)).toContain("Chief");
		expect(String(result.error)).toContain("bot_message");
		expect(createdBots).toHaveLength(0);
	});

	test("the main bot creates, with persona and fields carried through", async () => {
		const { handle, createdBots } = team("chief");
		const result = await run(createCreateBotTool(handle), {
			name: "Coder",
			title: "Engineer",
			description: "写代码",
			identity: "负责本仓库的工程实现。",
		});
		expect(result.ok).toBe(true);
		expect(result.bot).toMatchObject({ botId: "coder", name: "Coder" });
		expect(createdBots[0]).toMatchObject({
			title: "Engineer",
			description: "写代码",
			identity: "负责本仓库的工程实现。",
		});
	});

	test("refuses a name another bot already has instead of minting an ambiguous twin", async () => {
		const { handle, createdBots } = team("chief");
		const result = await run(createCreateBotTool(handle), { name: "writer" });
		expect(result.ok).toBe(false);
		expect(String(result.error)).toContain("already exists");
		expect(createdBots).toHaveLength(0);
	});
});

describe("create_group", () => {
	test("the creator joins first, members resolve by name, and the name defaults to the members", async () => {
		const { handle, createdGroups } = team("chief");
		const result = await run(createCreateGroupTool(handle), { members: ["Writer"] });
		expect(result.ok).toBe(true);
		expect(createdGroups[0]).toMatchObject({ memberIds: ["chief", "writer"], name: "Chief、Writer" });
	});

	test("refuses a group with nobody but the creator in it", async () => {
		const { handle, createdGroups } = team("chief");
		const result = await run(createCreateGroupTool(handle), { members: ["Chief"] });
		expect(result.ok).toBe(false);
		expect(String(result.error)).toContain("at least two bots");
		expect(createdGroups).toHaveLength(0);
	});

	test("refuses a responder who is not a member", async () => {
		const { handle, createdGroups } = team("chief");
		const result = await run(createCreateGroupTool(handle), {
			members: ["Writer"],
			responder: "member",
			responderBot: "Nobody",
		});
		expect(result.ok).toBe(false);
		expect(createdGroups).toHaveLength(0);
	});

	test("a non-main bot is redirected to the main bot", async () => {
		const { handle, createdGroups } = team("writer");
		const result = await run(createCreateGroupTool(handle), { members: ["Chief"] });
		expect(result.ok).toBe(false);
		expect(String(result.error)).toContain("Chief");
		expect(createdGroups).toHaveLength(0);
	});
});

describe("post_to_group", () => {
	test("a member posts and the replies come back named", async () => {
		const { handle, posted } = team("chief");
		const result = await run(createPostToGroupTool(handle), { group: "Design", message: "画一张图" });
		expect(result.ok).toBe(true);
		expect(posted[0]).toMatchObject({ groupId: "design", fromBotId: "chief", text: "画一张图" });
		const spoke = result.spoke as Array<Record<string, unknown>>;
		expect(spoke).toEqual([{ botId: "writer", name: "Writer", text: "收到" }]);
	});

	test("a non-member cannot post into the room", async () => {
		const { handle, bots, posted } = team("chief");
		bots.push({ id: "outsider", name: "Outsider" });
		const outsiderSender = { ...handle, sender: () => "outsider" };
		const result = await run(createPostToGroupTool(outsiderSender), { group: "design", message: "蹭一句" });
		expect(result.ok).toBe(false);
		expect(String(result.error)).toContain("not a member");
		expect(posted).toHaveLength(0);
	});
});
