import { describe, expect, test } from "bun:test";
import type { CustomTool } from "@musepi/pi-coding-agent/extensibility/custom-tools/types";
import {
	type BotTeamBot,
	type BotTeamGroup,
	type BotTeamHandle,
	type BotTeamSection,
	type BotTeamWork,
	createAbandonWorkTool,
	createAnswerWorkTool,
	createAskDelegatorTool,
	createCancelWorkTool,
	createCheckWorkTool,
	createCreateBotTool,
	createCreateGroupTool,
	createDelegateBotTool,
	createDeleteBotTool,
	createDeleteGroupTool,
	createGroupTaskTool,
	createGroupTodoTool,
	createLeaveGroupTool,
	createListBotModelsTool,
	createListBotsTool,
	createListBotTemplatesTool,
	createPostToGroupTool,
	createReadGroupChatTool,
	createResumeWorkTool,
	createStopBotTool,
	createUpdateBotTool,
	createUpdateGroupTool,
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
			adminIds: ["chief"],
			responderKind: "member",
		},
	];
	const sections: BotTeamSection[] = [{ id: "studio", name: "Studio", botIds: ["writer"] }];
	const createdBots: Array<Record<string, unknown>> = [];
	const createdGroups: Array<Record<string, unknown>> = [];
	const posted: Array<Record<string, unknown>> = [];
	const updatedBots: Array<Record<string, unknown>> = [];
	const updatedGroups: Array<Record<string, unknown>> = [];
	const deletedBots: string[] = [];
	const deletedGroups: string[] = [];
	const works: BotTeamWork[] = [];
	const todoLists = new Map<string, Array<{ id: string; text: string; done?: boolean; createdAt: number }>>();
	const taskLists = new Map<
		string,
		Array<{
			id: string;
			title: string;
			botId?: string;
			status: "open" | "doing" | "done";
			progress?: string;
			byBotId?: string;
			createdAt: number;
			updatedAt: number;
		}>
	>();
	let taskSeq = 0;
	let workSeq = 0;
	let todoSeq = 0;
	const handle: BotTeamHandle = {
		sender: () => senderId,
		isMain: () => bots.find(bot => bot.id === senderId)?.main === true,
		mainBot: () => {
			const main = bots.find(bot => bot.main === true);
			return main ? { id: main.id, name: main.name } : null;
		},
		roster: () => ({
			bots: [...bots],
			groups: [...groups],
			sections: sections.map(section => ({ ...section, botIds: [...section.botIds] })),
		}),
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
		updateGroup: input => {
			updatedGroups.push({ ...input });
			const group = groups.find(row => row.id === input.groupId);
			if (!group) return { error: `no group "${input.groupId}" exists` };
			if (input.removeMemberIds)
				group.memberIds = group.memberIds.filter(id => !input.removeMemberIds!.includes(id));
			for (const id of input.addMemberIds ?? []) if (!group.memberIds.includes(id)) group.memberIds.push(id);
			if (input.adminIds) group.adminIds = [...input.adminIds];
			return { groupId: group.id, name: group.name, memberIds: [...group.memberIds], adminIds: [...group.adminIds] };
		},
		deleteBot: async input => {
			const index = bots.findIndex(bot => bot.id === input.botId);
			if (index === -1) return { error: `no bot "${input.botId}" exists` };
			const [bot] = bots.splice(index, 1);
			deletedBots.push(input.botId);
			return { botId: bot!.id, name: bot!.name };
		},
		deleteGroup: async input => {
			const index = groups.findIndex(group => group.id === input.groupId);
			if (index === -1) return { error: `no group "${input.groupId}" exists` };
			const [group] = groups.splice(index, 1);
			deletedGroups.push(input.groupId);
			return { groupId: group!.id, name: group!.name };
		},
		leaveGroup: input => {
			const group = groups.find(row => row.id === input.groupId);
			if (!group) return { error: `no group "${input.groupId}" exists` };
			group.memberIds = group.memberIds.filter(id => id !== input.fromBotId);
			return { groupId: group.id, name: group.name, memberIds: [...group.memberIds], adminIds: [...group.adminIds] };
		},
		groupTask: input => {
			const tasks = taskLists.get(input.groupId) ?? [];
			if (input.action === "add") {
				taskSeq += 1;
				tasks.push({
					id: `task-${taskSeq}`,
					title: input.title ?? "",
					...(input.botId ? { botId: input.botId } : {}),
					status: "open",
					...(input.byBotId ? { byBotId: input.byBotId } : {}),
					createdAt: taskSeq,
					updatedAt: taskSeq,
				});
			} else if (input.action === "update") {
				const task = tasks.find(entry => entry.id === input.taskId);
				if (task) {
					if (input.status) task.status = input.status;
					if (input.progress !== undefined) task.progress = input.progress || undefined;
					if (input.botId !== undefined) task.botId = input.botId || undefined;
				}
			} else if (input.action === "remove") {
				const index = tasks.findIndex(entry => entry.id === input.taskId);
				if (index >= 0) tasks.splice(index, 1);
			}
			taskLists.set(input.groupId, tasks);
			return { groupId: input.groupId, tasks: tasks.map(task => ({ ...task })) };
		},
		groupTodo: input => {
			const todos = todoLists.get(input.groupId) ?? [];
			if (input.action === "add") {
				todoSeq += 1;
				todos.push({ id: `todo-${todoSeq}`, text: input.text ?? "", createdAt: todoSeq });
			} else if (input.action === "check") {
				const item = todos.find(todo => todo.id === input.todoId);
				if (item) {
					if (input.done === true) item.done = true;
					else delete item.done;
				}
			} else if (input.action === "remove") {
				const index = todos.findIndex(todo => todo.id === input.todoId);
				if (index >= 0) todos.splice(index, 1);
			} else if (input.action === "clear") {
				for (let i = todos.length - 1; i >= 0; i -= 1) if (todos[i]!.done === true) todos.splice(i, 1);
			}
			todoLists.set(input.groupId, todos);
			return { groupId: input.groupId, todos: [...todos] };
		},
		readGroupChat: input => ({
			groupId: input.groupId,
			lines: [
				{ seq: 1, speaker: "person", text: "海报做 A 版" },
				{ seq: 2, speaker: "Writer", text: "收到，我做 A 版" },
				{ seq: 3, speaker: "Chief", text: "尺寸 1200×630" },
			].slice(-Math.min(100, Math.max(1, Math.floor(input.limit) || 30))),
			truncated: false,
		}),
		listBotTemplates: () => [
			{ id: "researcher", name: "Researcher", description: "Reads sources.", builtin: true },
			{ id: "mine", name: "Mine" },
		],
		postToGroup: async input => {
			posted.push({ ...input });
			return { spoke: [{ botId: "writer", text: "收到" }], failed: [] };
		},
		listBotModels: async () => [
			{
				ref: "mock/mock-model",
				name: "Mock Model",
				provider: "mock",
				providerLabel: "Mock",
				efforts: ["low", "high"],
			},
		],
		getBot: botId => {
			const bot = bots.find(row => row.id === botId);
			if (!bot) return { error: `no bot "${botId}" exists` };
			return {
				bot: { ...bot },
				persona: { identity: "测试人格", soul: "做事简短", user: "服务于团队" },
			};
		},
		updateBot: input => {
			updatedBots.push({ ...input });
			const bot = bots.find(row => row.id === input.botId);
			if (!bot) return { error: `no bot "${input.botId}" exists` };
			if (input.name) bot.name = input.name;
			if (input.model !== undefined) bot.model = input.model || undefined;
			return { botId: bot.id, name: bot.name };
		},
		delegateBot: input => {
			workSeq += 1;
			const work: BotTeamWork = {
				id: `w${workSeq}-aa`,
				...input,
				status: "running",
				createdAt: workSeq,
				updatedAt: workSeq,
			};
			works.push(work);
			return { workId: work.id, status: work.status };
		},
		listWorks: fromBotId => works.filter(work => work.fromBotId === fromBotId).reverse(),
		readWork: workId => works.find(work => work.id === workId) ?? null,
		cancelWork: async input => {
			const work = works.find(row => row.id === input.workId);
			if (!work) return { error: `no delegation "${input.workId}" exists` };
			if (work.fromBotId !== input.fromBotId) return { error: "not yours" };
			work.status = "cancelled";
			return { workId: work.id, status: work.status };
		},
		answerWork: input => {
			const work = works.find(row => row.id === input.workId);
			if (!work) return { error: `no delegation "${input.workId}" exists` };
			if (work.fromBotId !== input.fromBotId) return { error: "not handed out by this bot" };
			if (work.status !== "running") return { error: `delegation "${input.workId}" is ${work.status}` };
			if (!work.question) return { error: "no pending question" };
			if (work.questionAnswer) return { error: "already answered" };
			work.questionAnswer = input.answer;
			return { workId: work.id, status: work.status };
		},
		abandonWork: async input => {
			const work = works.find(row => row.id === input.workId);
			if (!work) return { error: `no delegation "${input.workId}" exists` };
			if (work.toBotId !== input.fromBotId) return { error: "not handed to this bot" };
			if (work.status === "running") work.status = "abandoned";
			return { workId: work.id, status: work.status };
		},
		resumeWork: input => {
			const work = works.find(row => row.id === input.workId);
			if (!work) return { error: `no delegation "${input.workId}" exists` };
			if (work.fromBotId !== input.fromBotId) return { error: "not handed out by this bot" };
			if (work.status !== "abandoned" && work.status !== "failed") {
				return {
					error: `delegation "${input.workId}" is ${work.status}; only abandoned or failed work can resume`,
				};
			}
			work.status = "running";
			return { workId: work.id, status: work.status };
		},
		stopBot: async input => {
			const bot = bots.find(row => row.id === input.botId);
			if (!bot) return { error: `no bot "${input.botId}" exists` };
			let stoppedWorks = 0;
			for (const work of works) {
				if (work.toBotId === input.botId && work.status === "running") {
					work.status = "cancelled";
					stoppedWorks += 1;
				}
			}
			return { botId: bot.id, name: bot.name, stoppedWorks };
		},
		askDelegator: async input => {
			const work = works.find(row => row.id === input.workId);
			if (!work || work.toBotId !== input.fromBotId) return { error: "not handed to this bot" };
			work.question = input.question;
			work.questionAnswer = "1200×630";
			return { reply: "1200×630" };
		},
	};
	return {
		handle,
		bots,
		groups,
		sections,
		createdBots,
		createdGroups,
		posted,
		updatedBots,
		updatedGroups,
		deletedBots,
		deletedGroups,
		works,
	};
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
		expect(result.sections).toEqual([{ id: "studio", name: "Studio", botIds: ["writer"] }]);
	});
});

describe("create_bot", () => {
	test("refuses a non-main bot and names the main bot to ask", async () => {
		const { handle, createdBots } = team("writer");
		const result = await run(createCreateBotTool(handle), { name: "Coder" });
		expect(result.ok).toBe(false);
		expect(String(result.error)).toContain("Chief");
		expect(String(result.error)).toContain("message_bot");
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

	test("a template id passes through to the host for expansion", async () => {
		const { handle, createdBots } = team("chief");
		const result = await run(createCreateBotTool(handle), { name: "Sci", template: "researcher" });
		expect(result.ok).toBe(true);
		expect(createdBots[0]).toMatchObject({ template: "researcher" });
		expect(createdBots[0]).not.toHaveProperty("section");
	});

	test("a section name/id passes through to the host (creating the section is the host's job)", async () => {
		const { handle, createdBots } = team("chief");
		const result = await run(createCreateBotTool(handle), { name: "Designer", section: "Design" });
		expect(result.ok).toBe(true);
		expect(createdBots[0]).toMatchObject({ name: "Designer", section: "Design" });
		const tool = createCreateBotTool(handle);
		const toJsonSchema = (tool.parameters as { toJsonSchema?: () => unknown }).toJsonSchema;
		const schema = toJsonSchema!.call(tool.parameters) as { properties?: Record<string, unknown> };
		expect(schema.properties).toHaveProperty("section");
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

describe("update_group", () => {
	test("a non-admin non-main bot is refused, naming the admins", async () => {
		const { handle, updatedGroups } = team("writer");
		const result = await run(createUpdateGroupTool(handle), { group: "Design", bulletin: "新公告" });
		expect(result.ok).toBe(false);
		expect(String(result.error)).toContain("Chief");
		expect(updatedGroups).toHaveLength(0);
	});

	test("an admin renames and sets admins; the main bot can too", async () => {
		const chief = team("chief");
		const result = await run(createUpdateGroupTool(chief.handle), {
			group: "Design",
			name: "Studio",
			admins: ["Writer"],
		});
		expect(result.ok).toBe(true);
		expect(chief.updatedGroups[0]).toMatchObject({ groupId: "design", name: "Studio", adminIds: ["writer"] });
		// The same roster with Writer as sender: the adminship the main bot just
		// granted is what lets this call through.
		const writer = team("writer");
		writer.groups[0]!.adminIds = ["writer"];
		const followUp = await run(createUpdateGroupTool(writer.handle), { group: "design", bulletin: "里程碑到了再说" });
		expect(followUp.ok).toBe(true);
	});

	test("a goal objective and status pass through to the host", async () => {
		const { handle, updatedGroups } = team("chief");
		const result = await run(createUpdateGroupTool(handle), {
			group: "Design",
			goal: "发布 0.8.0",
			goalStatus: "paused",
		});
		expect(result.ok).toBe(true);
		expect(updatedGroups[0]).toMatchObject({ goal: { objective: "发布 0.8.0", status: "paused" } });
	});

	test("refuses to empty the room or crown a non-member admin", async () => {
		const { handle } = team("chief");
		const empty = await run(createUpdateGroupTool(handle), {
			group: "Design",
			removeMembers: ["Chief", "Writer"],
		});
		expect(empty.ok).toBe(false);
		expect(String(empty.error)).toContain("at least one member");
		const outsider = await run(createUpdateGroupTool(handle), {
			group: "Design",
			removeMembers: ["Writer"],
			admins: ["Writer"],
		});
		expect(outsider.ok).toBe(false);
		expect(String(outsider.error)).toContain("not a member");
	});
});

describe("delete_bot", () => {
	test("only the main bot deletes, and never the main bot itself", async () => {
		const writer = team("writer");
		const refused = await run(createDeleteBotTool(writer.handle), { bot: "Chief" });
		expect(refused.ok).toBe(false);
		expect(String(refused.error)).toContain("Chief");
		expect(writer.deletedBots).toHaveLength(0);

		const chief = team("chief");
		const selfDelete = await run(createDeleteBotTool(chief.handle), { bot: "Chief" });
		expect(selfDelete.ok).toBe(false);
		expect(String(selfDelete.error)).toContain("main mark");
		expect(chief.deletedBots).toHaveLength(0);
	});

	test("the main bot deletes by name", async () => {
		const { handle, deletedBots } = team("chief");
		const deleted = await run(createDeleteBotTool(handle), { bot: "Writer" });
		expect(deleted.ok).toBe(true);
		expect(deletedBots).toEqual(["writer"]);
	});
});

describe("delete_group / leave_group / list_bot_templates", () => {
	test("a non-admin non-main bot cannot delete the group; an admin can; a member can leave", async () => {
		const writer = team("writer");
		// Writer is a member but not an admin (chief is), and not main.
		const refused = await run(createDeleteGroupTool(writer.handle), { group: "Design" });
		expect(refused.ok).toBe(false);
		expect(String(refused.error)).toContain("Chief");
		expect(writer.deletedGroups).toHaveLength(0);

		const left = await run(createLeaveGroupTool(writer.handle), { group: "Design" });
		expect(left.ok).toBe(true);

		const admin = team("writer");
		admin.groups[0]!.adminIds = ["writer"];
		const deleted = await run(createDeleteGroupTool(admin.handle), { group: "design" });
		expect(deleted.ok).toBe(true);
		expect(admin.deletedGroups).toEqual(["design"]);
	});

	test("templates list with builtin marks", async () => {
		const { handle } = team("writer");
		const result = await run(createListBotTemplatesTool(handle), {});
		expect(result.ok).toBe(true);
		const templates = result.templates as Array<Record<string, unknown>>;
		expect(templates[0]).toMatchObject({ id: "researcher", builtin: true });
		expect(templates[1]).toMatchObject({ id: "mine" });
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

describe("list_bot_models", () => {
	test("returns provider/id references with their efforts", async () => {
		const { handle } = team("writer");
		const result = await run(createListBotModelsTool(handle), {});
		expect(result.ok).toBe(true);
		const models = result.models as Array<Record<string, unknown>>;
		expect(models[0]).toMatchObject({ ref: "mock/mock-model", efforts: ["low", "high"] });
	});
});

describe("update_bot", () => {
	test("the main bot updates another bot's fields", async () => {
		const { handle, updatedBots } = team("chief");
		const result = await run(createUpdateBotTool(handle), { bot: "Writer", model: "mock/mock-model", title: "画师" });
		expect(result.ok).toBe(true);
		expect(updatedBots[0]).toMatchObject({ botId: "writer", model: "mock/mock-model", title: "画师" });
	});

	test("a non-main bot is redirected to the main bot", async () => {
		const { handle, updatedBots } = team("writer");
		const result = await run(createUpdateBotTool(handle), { bot: "Chief", name: "Boss" });
		expect(result.ok).toBe(false);
		expect(String(result.error)).toContain("Chief");
		expect(updatedBots).toHaveLength(0);
	});

	test("action get reads the full identity and persona without writing", async () => {
		const { handle, updatedBots } = team("chief");
		const result = await run(createUpdateBotTool(handle), { bot: "Writer", action: "get" });
		expect(result.ok).toBe(true);
		const bot = result.bot as Record<string, unknown>;
		expect(bot.id).toBe("writer");
		const persona = result.persona as Record<string, unknown>;
		expect(persona.identity).toBe("测试人格");
		expect(persona.soul).toBe("做事简短");
		expect(updatedBots).toHaveLength(0);
	});

	test("action get is main-only like update", async () => {
		const { handle } = team("writer");
		const result = await run(createUpdateBotTool(handle), { bot: "Chief", action: "get" });
		expect(result.ok).toBe(false);
		expect(String(result.error)).toContain("Chief");
	});

	test("the schema declares no preset or engine key for the main bot to write", () => {
		const { handle } = team("chief");
		const tool = createUpdateBotTool(handle);
		const toJsonSchema = (tool.parameters as { toJsonSchema?: () => unknown }).toJsonSchema;
		expect(typeof toJsonSchema).toBe("function");
		const schema = toJsonSchema!.call(tool.parameters) as { properties?: Record<string, unknown> };
		// agentPreset is the person's call alone (dsbot parity): update_bot
		// has never carried an engine binding either, and still must not.
		expect(schema.properties).not.toHaveProperty("preset");
		expect(schema.properties).not.toHaveProperty("engine");
		expect(schema.properties).toHaveProperty("title");
		expect(schema.properties).toHaveProperty("description");
		expect(schema.properties).toHaveProperty("section");
	});

	test("a section move passes through even when it is the only field, including the empty string that ungroups", async () => {
		const { handle, updatedBots } = team("chief");
		const moved = await run(createUpdateBotTool(handle), { bot: "Writer", section: "Studio" });
		expect(moved.ok).toBe(true);
		expect(updatedBots[0]).toMatchObject({ botId: "writer", section: "Studio" });
		const ungrouped = await run(createUpdateBotTool(handle), { bot: "Writer", section: "" });
		expect(ungrouped.ok).toBe(true);
		expect(updatedBots[1]).toMatchObject({ botId: "writer", section: "" });
	});

	test("a non-main bot cannot move a bot between sections", async () => {
		const { handle, updatedBots } = team("writer");
		const result = await run(createUpdateBotTool(handle), { bot: "Writer", section: "Studio" });
		expect(result.ok).toBe(false);
		expect(String(result.error)).toContain("Chief");
		expect(updatedBots).toHaveLength(0);
	});

	test("a preset-only patch writes nothing", async () => {
		const { handle, updatedBots } = team("chief");
		const result = await run(createUpdateBotTool(handle), { bot: "Writer", preset: "research" });
		expect(result.ok).toBe(false);
		expect(updatedBots).toHaveLength(0);
	});

	test("an empty patch is refused in the tool, not written", async () => {
		const { handle, updatedBots } = team("chief");
		const result = await run(createUpdateBotTool(handle), { bot: "Writer" });
		expect(result.ok).toBe(false);
		expect(updatedBots).toHaveLength(0);
	});
});

describe("delegate_bot / check_work / cancel_work / ask_delegator", () => {
	test("delegate returns a reference; check lists it; cancel marks it", async () => {
		const { handle, works } = team("chief");
		const delegated = await run(createDelegateBotTool(handle), { to: "Writer", task: "画图" });
		expect(delegated.ok).toBe(true);
		const work = delegated.work as Record<string, unknown>;
		expect(String(work.id)).toMatch(/^w1-/);

		const listed = await run(createCheckWorkTool(handle), {});
		const rows = listed.works as Array<Record<string, unknown>>;
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ workId: work.id, status: "running" });

		const cancelled = await run(createCancelWorkTool(handle), { workId: work.id });
		expect(cancelled.ok).toBe(true);
		expect(works[0]?.status).toBe("cancelled");
	});

	test("check_work refuses another bot's delegation", async () => {
		const mine = team("chief");
		await run(createDelegateBotTool(mine.handle), { to: "Writer", task: "画图" });
		const theirs = team("writer");
		theirs.works.push(...mine.works);
		const result = await run(createCheckWorkTool(theirs.handle), { workId: "w1-aa" });
		expect(result.ok).toBe(false);
		expect(String(result.error)).toContain("not handed out by this bot");
	});

	test("ask_delegator only works for the receiver and records the exchange", async () => {
		const { handle, works } = team("chief");
		await run(createDelegateBotTool(handle), { to: "Writer", task: "画图" });
		const asReceiver = { ...handle, sender: () => "writer" };
		const result = await run(createAskDelegatorTool(asReceiver), { workId: "w1-aa", question: "尺寸？" });
		expect(result.ok).toBe(true);
		expect(result.reply).toBe("1200×630");
		expect(works[0]).toMatchObject({ question: "尺寸？", questionAnswer: "1200×630" });
		// The delegator cannot ask_delegator its own delegation.
		const wrong = await run(createAskDelegatorTool(handle), { workId: "w1-aa", question: "？" });
		expect(wrong.ok).toBe(false);
	});

	test("delegating to yourself is refused", async () => {
		const { handle } = team("chief");
		const result = await run(createDelegateBotTool(handle), { to: "Chief", task: "自己干" });
		expect(result.ok).toBe(false);
		expect(String(result.error)).toContain("another one");
	});
});

describe("group_todo / read_group_chat", () => {
	test("a member adds, checks and lists the shared list", async () => {
		const { handle } = team("writer");
		const added = await run(createGroupTodoTool(handle), { group: "Design", action: "add", text: "做 A 版海报" });
		expect(added.ok).toBe(true);
		const todos = added.todos as Array<Record<string, unknown>>;
		expect(todos).toHaveLength(1);
		expect(todos[0]).toMatchObject({ text: "做 A 版海报" });

		const checked = await run(createGroupTodoTool(handle), {
			group: "Design",
			action: "check",
			todoId: todos[0]!.id,
			done: true,
		});
		expect(checked.ok).toBe(true);
		expect((checked.todos as Array<Record<string, unknown>>)[0]).toMatchObject({ done: true });

		const listed = await run(createGroupTodoTool(handle), { group: "Design", action: "list" });
		expect(listed.ok).toBe(true);
		expect(listed.todos).toHaveLength(1);
	});

	test("a non-member is refused and the refusal names the members", async () => {
		const { handle } = team("ghost");
		const result = await run(createGroupTodoTool(handle), { group: "Design", action: "list" });
		expect(result.ok).toBe(false);
		expect(String(result.error)).toContain("Chief");
		expect(String(result.error)).toContain("Writer");
	});

	test("a member reads the room timeline with speakers", async () => {
		const { handle } = team("writer");
		const result = await run(createReadGroupChatTool(handle), { group: "Design" });
		expect(result.ok).toBe(true);
		const lines = result.lines as Array<Record<string, unknown>>;
		expect(lines.map(line => line.speaker)).toEqual(["person", "Writer", "Chief"]);
	});

	test("a non-member cannot read the timeline either", async () => {
		const { handle } = team("ghost");
		const result = await run(createReadGroupChatTool(handle), { group: "Design" });
		expect(result.ok).toBe(false);
		expect(String(result.error)).toContain("members");
	});

	test("a member adds a task for another member and the assignee reports progress", async () => {
		const { handle } = team("chief");
		const added = await run(createGroupTaskTool(handle), {
			group: "Design",
			action: "add",
			title: "做 A 版海报",
			bot: "Writer",
		});
		expect(added.ok).toBe(true);
		const tasks = added.tasks as Array<Record<string, unknown>>;
		expect(tasks[0]).toMatchObject({ title: "做 A 版海报", botId: "writer", status: "open" });
		const taskId = String(tasks[0]!.id);

		// The assignee updates status+progress; the delegator-as-admin also may.
		const asWriter = { ...handle, sender: () => "writer", isMain: () => false };
		const progress = await run(createGroupTaskTool(asWriter), {
			group: "Design",
			action: "update",
			taskId,
			status: "doing",
			progress: "初稿完成",
		});
		expect(progress.ok).toBe(true);
		expect((progress.tasks as Array<Record<string, unknown>>)[0]).toMatchObject({
			status: "doing",
			progress: "初稿完成",
		});
	});

	test("a non-assignee non-admin cannot update progress; reassign is admin/main only", async () => {
		const mine = team("chief");
		const added = await run(createGroupTaskTool(mine.handle), {
			group: "Design",
			action: "add",
			title: "写文案",
			bot: "Writer",
		});
		const taskId = String((added.tasks as Array<Record<string, unknown>>)[0]!.id);
		// ghost is not a member at all.
		const ghost = await run(createGroupTaskTool(team("ghost").handle), {
			group: "Design",
			action: "update",
			taskId,
			progress: "x",
		});
		expect(ghost.ok).toBe(false);
		// The assignee cannot reassign their own task away.
		const asWriter = { ...mine.handle, sender: () => "writer", isMain: () => false };
		const reassign = await run(createGroupTaskTool(asWriter), {
			group: "Design",
			action: "update",
			taskId,
			bot: "Chief",
		});
		expect(reassign.ok).toBe(false);
		expect(String(reassign.error)).toContain("reassign");
	});

	test("assigning a non-member is refused by name", async () => {
		const { handle } = team("chief");
		const result = await run(createGroupTaskTool(handle), {
			group: "Design",
			action: "add",
			title: "x",
			bot: "Ghost",
		});
		// The fake roster has no Ghost bot at all, so resolution itself refuses.
		expect(result.ok).toBe(false);
	});
});

describe("answer_work / abandon_work / resume_work / stop_bot", () => {
	test("the delegator answers a pending question; the receiver cannot", async () => {
		const { handle, works } = team("chief");
		await run(createDelegateBotTool(handle), { to: "Writer", task: "画图" });
		works[0]!.question = "尺寸？";

		const wrong = await run(createAnswerWorkTool({ ...handle, sender: () => "writer" }), {
			workId: "w1-aa",
			answer: "1200×630",
		});
		expect(wrong.ok).toBe(false);

		const answered = await run(createAnswerWorkTool(handle), { workId: "w1-aa", answer: "1200×630" });
		expect(answered.ok).toBe(true);
		expect(works[0]).toMatchObject({ questionAnswer: "1200×630", status: "running" });

		// A second answer on the same question is refused, not overwritten.
		const again = await run(createAnswerWorkTool(handle), { workId: "w1-aa", answer: "改口" });
		expect(again.ok).toBe(false);
	});

	test("the receiver abandons; the delegator cannot abandon for them", async () => {
		const { handle, works } = team("chief");
		await run(createDelegateBotTool(handle), { to: "Writer", task: "画图" });
		const wrong = await run(createAbandonWorkTool(handle), { workId: "w1-aa" });
		expect(wrong.ok).toBe(false);

		const asReceiver = { ...handle, sender: () => "writer" };
		const abandoned = await run(createAbandonWorkTool(asReceiver), { workId: "w1-aa" });
		expect(abandoned.ok).toBe(true);
		expect(works[0]?.status).toBe("abandoned");
	});

	test("resume only moves abandoned/failed work back to running", async () => {
		const { handle, works } = team("chief");
		await run(createDelegateBotTool(handle), { to: "Writer", task: "画图" });
		const running = await run(createResumeWorkTool(handle), { workId: "w1-aa" });
		expect(running.ok).toBe(false);

		works[0]!.status = "failed";
		const resumed = await run(createResumeWorkTool(handle), { workId: "w1-aa" });
		expect(resumed.ok).toBe(true);
		expect(works[0]?.status).toBe("running");
	});

	test("stop_bot is main-only, refuses self, and cancels received works", async () => {
		const { handle, works } = team("chief");
		await run(createDelegateBotTool(handle), { to: "Writer", task: "画图" });

		const asWriter = team("writer");
		asWriter.works.push(...works);
		const notMain = await run(createStopBotTool(asWriter.handle), { bot: "Chief" });
		expect(notMain.ok).toBe(false);
		expect(String(notMain.error)).toContain("Chief");

		const self = await run(createStopBotTool(handle), { bot: "Chief" });
		expect(self.ok).toBe(false);
		expect(String(self.error)).toContain("yourself");

		const stopped = await run(createStopBotTool(handle), { bot: "Writer", reason: "方向错了" });
		expect(stopped.ok).toBe(true);
		expect(stopped.bot).toMatchObject({ name: "Writer", stoppedWorks: 1 });
		expect(works[0]?.status).toBe("cancelled");
	});
});
