/**
 * The bot team's verbs: `list_bots`, `create_bot`, `create_group`,
 * `post_to_group`.
 *
 * One tool per verb, like the workbench's peer tools. A bot formerly had
 * only `message_bot` — private messages to bots it could neither discover nor
 * create — and reached for `list_agents`, whose empty subagent roster read
 * like "this team has nobody". Discovery, creation and group posting are the
 * three missing wires; this file is all of them.
 *
 * Two rules are enforced HERE, in the tool, rather than left to prompting:
 *
 * - **Only the main bot creates**: the lane's one `main` is its accountable
 *   head. A refusal names the main bot and says to ask it with `message_bot`,
 *   so the path forward is in the error.
 * - **A duplicate display name is refused.** Ids are minted free of collision,
 *   but two bots answering to one name make every name-based address ambiguous
 *   (`message_bot` already refuses those), so creation checks the name the way
 *   `list_bots` is expected to be checked first.
 *
 * The handle is injected by the daemon host, which owns the stores; these
 * tools contain no store access of their own, which is what lets the contract
 * be tested against a two-bot in-memory roster.
 */
import { type } from "@musepi/musepi-type";
import type { Component } from "@musepi/pi-tui";
import { Text } from "@musepi/pi-tui";
import { BOT_PROFILE_NAME_MAX } from "../bots/look";
import type { AgentToolResult, CustomTool, RenderResultOptions } from "../extensibility/custom-tools/types";
import abandonWorkDescription from "../prompts/tools/abandon-work.md" with { type: "text" };
import answerWorkDescription from "../prompts/tools/answer-work.md" with { type: "text" };
import askDelegatorDescription from "../prompts/tools/ask-delegator.md" with { type: "text" };
import cancelWorkDescription from "../prompts/tools/cancel-work.md" with { type: "text" };
import checkWorkDescription from "../prompts/tools/check-work.md" with { type: "text" };
import createBotDescription from "../prompts/tools/create-bot.md" with { type: "text" };
import createGroupDescription from "../prompts/tools/create-group.md" with { type: "text" };
import delegateBotDescription from "../prompts/tools/delegate-bot.md" with { type: "text" };
import deleteBotDescription from "../prompts/tools/delete-bot.md" with { type: "text" };
import deleteGroupDescription from "../prompts/tools/delete-group.md" with { type: "text" };
import groupTaskDescription from "../prompts/tools/group-task.md" with { type: "text" };
import groupTodoDescription from "../prompts/tools/group-todo.md" with { type: "text" };
import leaveGroupDescription from "../prompts/tools/leave-group.md" with { type: "text" };
import listBotModelsDescription from "../prompts/tools/list-bot-models.md" with { type: "text" };
import listBotTemplatesDescription from "../prompts/tools/list-bot-templates.md" with { type: "text" };
import listBotsDescription from "../prompts/tools/list-bots.md" with { type: "text" };
import postToGroupDescription from "../prompts/tools/post-to-group.md" with { type: "text" };
import readGroupChatDescription from "../prompts/tools/read-group-chat.md" with { type: "text" };
import resumeWorkDescription from "../prompts/tools/resume-work.md" with { type: "text" };
import stopBotDescription from "../prompts/tools/stop-bot.md" with { type: "text" };
import updateBotDescription from "../prompts/tools/update-bot.md" with { type: "text" };
import updateGroupDescription from "../prompts/tools/update-group.md" with { type: "text" };
import { replaceTabs } from "../render/render-utils";
import type { Theme } from "../render/theme/theme";
import { oneLineLabel } from "../task/types";
import { renderStatusLine } from "../tui";

/** One bot as `list_bots` reports it: identity facts only, never persona text. */
export interface BotTeamBot {
	id: string;
	name: string;
	title?: string;
	description?: string;
	model?: string;
	main?: boolean;
	pinned?: boolean;
	hidden?: boolean;
	/** Reachable only by itself, the main bot and the person. Absent from
	 *  other bots' rosters entirely (see the host's roster filter). */
	private?: boolean;
	archived?: boolean;
}

/** One custom sidebar section as `list_bots` reports it (id, name, member ids). */
export interface BotTeamSection {
	id: string;
	name: string;
	botIds: string[];
}

/** One group as `list_bots` reports it. */
export interface BotTeamGroup {
	id: string;
	name: string;
	memberIds: string[];
	memberNames: string[];
	/** The room's admins (ids), resolved: never empty for a readable room. */
	adminIds: string[];
	responderKind?: string;
	dm?: boolean;
}

/** What the daemon injects: the team this session's bot belongs to. */
export interface BotTeamHandle {
	/** This session's bot id, or null outside a bot's own session. */
	sender(): string | null;
	/** Whether this session's bot is the lane's main bot. */
	isMain(): boolean;
	/** The main bot, for refusals that redirect to it; null when there is none. */
	mainBot(): { id: string; name: string } | null;
	/** Every bot and group on this machine, read fresh on each call, plus the
	 *  custom sidebar sections (visible bots only). */
	roster(): { bots: BotTeamBot[]; groups: BotTeamGroup[]; sections: BotTeamSection[] };
	/** Resolve a bot by id or unambiguous display name. */
	resolveBot(target: string): { botId: string; name: string } | { error: string };
	/** Resolve a group by id or unambiguous display name. */
	resolveGroup(target: string): { groupId: string; name: string; memberIds: string[] } | { error: string };
	/** Write one new identity (the id is minted by the host, collision-free). */
	createBot(input: {
		name: string;
		template?: string;
		title?: string;
		description?: string;
		model?: string;
		engine?: string;
		workspace?: string;
		extraWorkspaces?: string[];
		avatar?: string;
		color?: string;
		identity?: string;
		soul?: string;
		user?: string;
		/** Optional sidebar section name/id; a new name creates the section.
		 *  Empty string leaves the new bot ungrouped. */
		section?: string;
	}):
		| Promise<{ botId: string; name: string; engine?: string; warning?: string } | { error: string }>
		| { botId: string; name: string; engine?: string; warning?: string }
		| { error: string };
	/** Write one new room over already-resolved member ids. */
	createGroup(input: {
		name: string;
		memberIds: string[];
		bulletin?: string;
		responderKind?: "member" | "everyone" | "mentions" | "auto";
		responderBotId?: string;
	}): { groupId: string; name: string; memberIds: string[] } | { error: string };
	/** Merge changes over one room (main bot or a room admin, enforced here). */
	updateGroup(input: {
		groupId: string;
		name?: string;
		bulletin?: string;
		responderKind?: "member" | "everyone" | "mentions" | "auto";
		responderBotId?: string;
		addMemberIds?: string[];
		removeMemberIds?: string[];
		adminIds?: string[];
		goal?: { objective?: string; status?: "active" | "paused" | "done" };
		hold?: boolean;
	}): { groupId: string; name: string; memberIds: string[]; adminIds: string[] } | { error: string };
	/** Apply one action to a room's shared to-do list (members or the main
	 *  bot; the membership gate lives at the tool layer). */
	groupTodo(input: {
		groupId: string;
		action: "add" | "check" | "remove" | "clear" | "list";
		text?: string;
		todoId?: string;
		done?: boolean;
	}): { groupId: string; todos: BotTeamTodo[] } | { error: string };
	/** Apply one action to a room's task board (gates at the tool layer). */
	groupTask(input: {
		groupId: string;
		action: "add" | "update" | "remove" | "list";
		title?: string;
		taskId?: string;
		botId?: string;
		status?: "open" | "doing" | "done";
		progress?: string;
		byBotId?: string;
	}): { groupId: string; tasks: BotTeamTask[] } | { error: string };
	/** Recent lines of a room's timeline, oldest first (members or main). */
	readGroupChat(input: {
		groupId: string;
		limit: number;
		before?: number;
	}): { groupId: string; lines: BotTeamRoomLine[]; truncated: boolean } | { error: string };
	/** Permanently delete another bot and its conversation (main bot only,
	 *  enforced here and at the tool layer). A streaming receiver refuses. */
	deleteBot(input: { botId: string }): Promise<{ botId: string; name: string } | { error: string }>;
	/** Permanently delete a room and its shared timeline (main bot or a room
	 *  admin). A streaming member turn refuses. */
	deleteGroup(input: { groupId: string }): Promise<{ groupId: string; name: string } | { error: string }>;
	/** Remove the sending bot itself from a room. No adminship required —
	 *  leaving is every member's own right; the last member cannot leave. */
	leaveGroup(input: {
		groupId: string;
		fromBotId: string;
	}): { groupId: string; name: string; memberIds: string[]; adminIds: string[] } | { error: string };
	/** The creation templates a `create_bot` call can start from. */
	listBotTemplates(): Array<{ id: string; name: string; description?: string; builtin?: boolean }>;
	/** Post into a room as the sending bot and run the routed members' replies. */
	postToGroup(input: { groupId: string; fromBotId: string; text: string }): Promise<{
		spoke: Array<{ botId: string; text: string }>;
		failed: Array<{ botId: string; reason: string }>;
		skipped?: string;
	}>;
	/** The model catalog as `provider/id` references, for create/update. */
	listBotModels(): Promise<
		Array<{ ref: string; name: string; provider: string; providerLabel: string; efforts: string[] }>
	>;
	/** Detected, drivable local third-party agent CLIs (`local:<engineId>`) for create_bot. */
	listLocalEngines?():
		| Promise<Array<{ route: string; id: string; name: string; kind: string }>>
		| Array<{ route: string; id: string; name: string; kind: string }>;
	/** Read one bot's full identity + persona notes (main bot only, enforced
	 *  at the tool layer like updateBot). The roster deliberately carries
	 *  identity facts only; this is the read half of update_bot. */
	getBot(
		botId: string,
	): { bot: Record<string, unknown>; persona: { identity: string; soul: string; user: string } } | { error: string };
	/** Merge a patch over another bot's identity (main bot only, enforced here).
	 *  No `preset`: the agent preset is the person's call alone (dsbot parity),
	 *  and no `engine` binding either — both stay off every bot-facing schema. */
	updateBot(input: {
		botId: string;
		name?: string;
		title?: string;
		description?: string;
		avatar?: string;
		color?: string;
		model?: string;
		workspace?: string;
		extraWorkspaces?: string[];
		identity?: string;
		soul?: string;
		user?: string;
		/** Move the bot into a sidebar section by name or id (creates the
		 *  section for a new name); empty string removes it from its section. */
		section?: string;
	}):
		| Promise<{ botId: string; name: string; warning?: string } | { error: string }>
		| { botId: string; name: string; warning?: string }
		| { error: string };
	/** Hand out one tracked delegation and wake the receiver (non-blocking). */
	delegateBot(input: {
		fromBotId: string;
		toBotId: string;
		task: string;
		context?: string;
		/** Busy-lane choice (W340): now = steer into the receiver's current
		 *  turn (default, unchanged), queue = its own turn after. */
		when?: "now" | "queue";
	}): { workId: string; status: string } | { error: string };
	/** Delegations this bot handed out, newest first. */
	listWorks(fromBotId: string): BotTeamWork[];
	/** One delegation by reference, or null when it does not exist. */
	readWork(workId: string): BotTeamWork | null;
	/** Cancel a running delegation of the caller's; finished ones answer as-is. */
	cancelWork(input: {
		workId: string;
		fromBotId: string;
	}): Promise<{ workId: string; status: string } | { error: string }>;
	/** A receiver's blocking question back to the delegator; awaits its answer. */
	askDelegator(input: {
		workId: string;
		fromBotId: string;
		question: string;
	}): Promise<{ reply: string } | { error: string }>;
	/** The delegator answers a receiver's pending question on its work. */
	answerWork(input: {
		workId: string;
		fromBotId: string;
		answer: string;
	}): { workId: string; status: string } | { error: string };
	/** The receiver gives up a delegation handed to it; its turn stops. */
	abandonWork(input: {
		workId: string;
		fromBotId: string;
	}): Promise<{ workId: string; status: string } | { error: string }>;
	/** Re-wake an abandoned/failed delegation's receiver (delegator or main). */
	resumeWork(input: { workId: string; fromBotId: string }): { workId: string; status: string } | { error: string };
	/** Stop another bot's running turn and its received works (main only). */
	stopBot(input: {
		botId: string;
		fromBotId: string;
		reason?: string;
	}): Promise<{ botId: string; name: string; stoppedWorks: number } | { error: string }>;
	/** Fired after a creation so the desktop lane refreshes without a poll. */
	onChanged?(): void;
}

/** One room to-do item as `group_todo` reports it. */
export interface BotTeamTodo {
	id: string;
	text: string;
	done?: boolean;
	createdAt: number;
}

/** One line of a room timeline as `read_group_chat` reports it. */
export interface BotTeamRoomLine {
	seq: number;
	/** Display name of the speaker; "person" for the human's own lines. */
	speaker: string;
	text: string;
}

/** One task-board item as `group_task` reports it. */
export interface BotTeamTask {
	id: string;
	title: string;
	botId?: string;
	status: "open" | "doing" | "done";
	progress?: string;
	byBotId?: string;
	createdAt: number;
	updatedAt: number;
}

/** One tracked delegation as the work tools report it. */
export interface BotTeamWork {
	id: string;
	fromBotId: string;
	fromSessionId?: string;
	toBotId: string;
	toName?: string;
	task: string;
	context?: string;
	status: string;
	reply?: string;
	error?: string;
	resultDeliveredAt?: number;
	resultDeliveryError?: string;
	question?: string;
	questionAnswer?: string;
	createdAt: number;
	updatedAt: number;
}

function textResult(value: unknown): AgentToolResult<unknown, unknown> {
	return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

function refusal(handle: BotTeamHandle, verb: string): Record<string, unknown> {
	const main = handle.mainBot();
	return {
		ok: false,
		error: main
			? `only the main bot (${main.name}, id "${main.id}") can ${verb}; ask it with message_bot (mode "ask") and state exactly what you need`
			: `only the main bot can ${verb}, and this team has no main bot right now; tell the person to set one in the bot lane`,
	};
}

const listBotsSchema = type({});

export function createListBotsTool(handle: BotTeamHandle): CustomTool<typeof listBotsSchema> {
	return {
		name: "list_bots",
		label: "List bots",
		loadMode: "essential",
		description: listBotsDescription.trim(),
		parameters: listBotsSchema,
		approval: () => "read",
		async execute(): Promise<AgentToolResult<unknown, unknown>> {
			const sender = handle.sender();
			if (!sender)
				return textResult({
					ok: false,
					error: "this session is not a bot conversation, so it has no team to list",
				});
			const { bots, groups, sections } = handle.roster();
			return textResult({
				ok: true,
				self: sender,
				canCreate: handle.isMain(),
				bots: bots.map(bot => ({
					...bot,
					...(bot.id === sender ? { self: true } : {}),
				})),
				groups,
				sections,
			});
		},
	};
}

const createBotSchema = type({
	name: type("string").describe("Display name for the new bot, 1–40 characters after trimming."),
	"template?": type("string").describe(
		"Optional bot template id to start from (researcher, coder, writer, assistant, or a user template). Explicit fields override it, per persona part too.",
	),
	"title?": type("string").describe("Short role label, e.g. 画师 or Code reviewer."),
	"description?": type("string").describe(
		"One sentence saying what this bot is for; shown in the lane list and search.",
	),
	"avatar?": type("string").describe(
		"Optional face token from the manage_bot_profile catalogue, or a photo as a data URL, raw <svg> markup, or local image/SVG file path (relative paths start in your workspace; oversized images are auto-resized and SVGs are rasterized to PNG).",
	),
	"color?": type("string").describe("Optional theme colour: one of the twelve catalogue hex values."),
	"identity?": type("string").describe("IDENTITY.md: who this bot is. Becomes part of its system prompt."),
	"soul?": type("string").describe("SOUL.md: how this bot behaves and what it should not do."),
	"user?": type("string").describe("USER.md: who this bot serves."),
	"model?": type("string").describe(
		"Optional provider/id model selector, optionally with a :level suffix. Leave unset to inherit, or omit when binding a local engine.",
	),
	"engine?": type("string").describe(
		"Optional local third-party agent runtime to bind at creation (e.g. local:opencode, local:claude, local:codex, or local:<id>/<model>; see list_bot_models engines). Leave unset for built-in MusePi models.",
	),
	"workspace?": type("string").describe(
		"Optional absolute path of an existing folder. Leave unset for the bot's own folder.",
	),
	"extraWorkspaces?": type("string[]").describe(
		"Optional additional absolute paths of existing folders. The primary workspace remains the session cwd.",
	),
	"section?": type("string").describe(
		"Optional sidebar section name or id to group this bot under; a new name creates the section. Empty/omitted leaves it ungrouped.",
	),
});

export type CreateBotParams = typeof createBotSchema.infer;

export function createCreateBotTool(handle: BotTeamHandle): CustomTool<typeof createBotSchema> {
	return {
		name: "create_bot",
		label: "Create a bot",
		loadMode: "essential",
		description: createBotDescription.trim(),
		parameters: createBotSchema,
		approval: () => ({ tier: "write", policy: "allow" }),
		async execute(_toolCallId: string, params: CreateBotParams): Promise<AgentToolResult<unknown, unknown>> {
			if (!handle.sender()) return textResult({ ok: false, error: "this session is not a bot conversation" });
			if (!handle.isMain()) return textResult(refusal(handle, "create bots"));
			const name = params.name.trim();
			if (!name) return textResult({ ok: false, error: "name must not be empty" });
			if (name.length > BOT_PROFILE_NAME_MAX) {
				return textResult({ ok: false, error: `name must be at most ${BOT_PROFILE_NAME_MAX} characters` });
			}
			const clash = handle.roster().bots.find(bot => bot.name.trim().toLowerCase() === name.toLowerCase());
			if (clash) {
				return textResult({
					ok: false,
					error: `a bot named "${clash.name}" already exists (id "${clash.id}"); message it, or pick a different name`,
				});
			}
			const created = await handle.createBot({
				name,
				...(params.template?.trim() ? { template: params.template.trim() } : {}),
				...(params.title?.trim() ? { title: params.title.trim() } : {}),
				...(params.description?.trim() ? { description: params.description.trim() } : {}),
				...(params.avatar?.trim() ? { avatar: params.avatar.trim() } : {}),
				...(params.color?.trim() ? { color: params.color.trim() } : {}),
				...(params.model?.trim() ? { model: params.model.trim() } : {}),
				...(params.engine?.trim() ? { engine: params.engine.trim() } : {}),
				...(params.workspace?.trim() ? { workspace: params.workspace.trim() } : {}),
				...(params.extraWorkspaces ? { extraWorkspaces: params.extraWorkspaces } : {}),
				...(params.identity ? { identity: params.identity } : {}),
				...(params.soul ? { soul: params.soul } : {}),
				...(params.user ? { user: params.user } : {}),
				...(params.section !== undefined ? { section: params.section } : {}),
			});
			if ("error" in created) return textResult({ ok: false, error: created.error });
			handle.onChanged?.();
			return textResult({
				ok: true,
				bot: {
					botId: created.botId,
					name: created.name,
					...(created.engine ? { engine: created.engine } : {}),
				},
				...(created.warning ? { warning: created.warning } : {}),
				hint: "the bot exists but has not been spoken to yet; use message_bot to ask/tell/note it, or post_to_group once it shares a group with you",
			});
		},
	};
}

const createGroupSchema = type({
	members: type("string[]").describe(
		"Bots to put in the group, by id or unambiguous display name from list_bots. You join automatically; name at least one other bot.",
	),
	"name?": type("string").describe("Group name. Leave unset to name the group after its members."),
	"bulletin?": type("string").describe("Shared notice every member reads before speaking in the group."),
	"responder?": type
		.enumerated("member", "everyone", "mentions", "auto")
		.describe("Who answers when nobody is named. Default: member."),
	"responderBot?": type("string").describe(
		"The member the member/auto rule points at, by id or name. Must be in the group.",
	),
});

export type CreateGroupParams = typeof createGroupSchema.infer;

export function createCreateGroupTool(handle: BotTeamHandle): CustomTool<typeof createGroupSchema> {
	return {
		name: "create_group",
		label: "Create a group",
		loadMode: "essential",
		description: createGroupDescription.trim(),
		parameters: createGroupSchema,
		approval: () => ({ tier: "write", policy: "allow" }),
		async execute(_toolCallId: string, params: CreateGroupParams): Promise<AgentToolResult<unknown, unknown>> {
			const sender = handle.sender();
			if (!sender) return textResult({ ok: false, error: "this session is not a bot conversation" });
			if (!handle.isMain()) return textResult(refusal(handle, "create groups"));
			const memberIds: string[] = [];
			const memberNames = new Map<string, string>();
			for (const raw of params.members) {
				const target = raw.trim();
				if (!target) continue;
				const resolved = handle.resolveBot(target);
				if ("error" in resolved) return textResult({ ok: false, error: `member "${target}": ${resolved.error}` });
				if (!memberIds.includes(resolved.botId)) {
					memberIds.push(resolved.botId);
					memberNames.set(resolved.botId, resolved.name);
				}
			}
			// The creator joins as the first member: a poster who is not a
			// member cannot post_to_group, and
			// the room the person asked for usually includes the bot they asked.
			if (!memberIds.includes(sender)) {
				const self = handle.roster().bots.find(bot => bot.id === sender);
				memberIds.unshift(sender);
				if (self) memberNames.set(sender, self.name);
			}
			if (memberIds.length < 2) {
				return textResult({
					ok: false,
					error: "a group needs at least two bots; name at least one other bot besides yourself (see list_bots)",
				});
			}
			let responderBotId: string | undefined;
			if (params.responderBot?.trim()) {
				const resolved = handle.resolveBot(params.responderBot.trim());
				if ("error" in resolved) return textResult({ ok: false, error: `responderBot: ${resolved.error}` });
				if (!memberIds.includes(resolved.botId)) {
					return textResult({
						ok: false,
						error: `responderBot "${resolved.name}" is not a member of this group; add it to members or pick a member`,
					});
				}
				responderBotId = resolved.botId;
			}
			const name =
				params.name?.trim() ||
				memberIds
					.map(id => memberNames.get(id) ?? id)
					.join("、")
					.slice(0, 60);
			const created = handle.createGroup({
				name,
				memberIds,
				...(params.bulletin ? { bulletin: params.bulletin } : {}),
				...(params.responder ? { responderKind: params.responder } : {}),
				...(responderBotId ? { responderBotId } : {}),
			});
			if ("error" in created) return textResult({ ok: false, error: created.error });
			handle.onChanged?.();
			return textResult({
				ok: true,
				group: created,
				hint: "nothing has been posted yet; use post_to_group to start the conversation",
			});
		},
	};
}

const updateGroupSchema = type({
	group: type("string").describe(
		"Group id, or its display name when unambiguous among this team's groups (from list_bots).",
	),
	"name?": type("string").describe("New group name."),
	"bulletin?": type("string").describe("Replace the shared notice. An empty string clears it."),
	"responder?": type
		.enumerated("member", "everyone", "mentions", "auto")
		.describe("Who answers when nobody is named."),
	"responderBot?": type("string").describe(
		"The member the member/auto rule points at, by id or name. Must be a member after this change.",
	),
	"addMembers?": type("string[]").describe("Bots to add, by id or unambiguous display name."),
	"removeMembers?": type("string[]").describe("Bots to remove, by id or unambiguous display name."),
	"admins?": type("string[]").describe(
		"Replace the admin list wholesale: member bots only, at least one. Leave unset to keep the current admins.",
	),
	"goal?": type("string").describe(
		"Set the room's shared goal objective (one sentence the members work toward). Replaces any existing goal and marks it active.",
	),
	"goalStatus?": type
		.enumerated("active", "paused", "done")
		.describe("Change the goal's status without touching its objective. The group must already have a goal."),
	"hold?": type("boolean").describe(
		"true holds the room (nobody can post, the goal loop stops); false resumes it. Leave unset to keep the current state.",
	),
});

export type UpdateGroupParams = typeof updateGroupSchema.infer;

export function createUpdateGroupTool(handle: BotTeamHandle): CustomTool<typeof updateGroupSchema> {
	return {
		name: "update_group",
		label: "Update a group",
		loadMode: "essential",
		description: updateGroupDescription.trim(),
		parameters: updateGroupSchema,
		approval: () => ({ tier: "write", policy: "allow" }),
		async execute(_toolCallId: string, params: UpdateGroupParams): Promise<AgentToolResult<unknown, unknown>> {
			const sender = handle.sender();
			if (!sender) return textResult({ ok: false, error: "this session is not a bot conversation" });
			const resolved = handle.resolveGroup(params.group.trim());
			if ("error" in resolved) return textResult({ ok: false, error: resolved.error });
			const group = handle.roster().groups.find(entry => entry.id === resolved.groupId);
			if (!group) return textResult({ ok: false, error: `group "${params.group}" is no longer available` });
			if (!handle.isMain() && !group.adminIds.includes(sender)) {
				const adminNames = group.adminIds
					.map(id => group.memberNames[group.memberIds.indexOf(id)] ?? id)
					.join(", ");
				const main = handle.mainBot();
				return textResult({
					ok: false,
					error: `only this group's admins (${adminNames})${main ? ` or the main bot (${main.name})` : ""} can change its setup; ask one of them with message_bot`,
				});
			}
			const touchesRoster =
				params.responder !== undefined ||
				params.responderBot !== undefined ||
				(params.addMembers?.length ?? 0) > 0 ||
				(params.removeMembers?.length ?? 0) > 0;
			if (group.dm === true && touchesRoster) {
				return textResult({
					ok: false,
					error: "a direct room is just the pair: its membership and responder are fixed, only name and bulletin can change",
				});
			}
			const resolveList = (label: string, raw: string[] | undefined): { ids: string[] } | { error: string } => {
				const ids: string[] = [];
				for (const entry of raw ?? []) {
					const target = entry.trim();
					if (!target) continue;
					const hit = handle.resolveBot(target);
					if ("error" in hit) return { error: `${label} "${target}": ${hit.error}` };
					if (!ids.includes(hit.botId)) ids.push(hit.botId);
				}
				return { ids };
			};
			const adds = resolveList("addMembers", params.addMembers);
			if ("error" in adds) return textResult({ ok: false, error: adds.error });
			const removes = resolveList("removeMembers", params.removeMembers);
			if ("error" in removes) return textResult({ ok: false, error: removes.error });
			const resulting = group.memberIds.filter(id => !removes.ids.includes(id));
			for (const id of adds.ids) if (!resulting.includes(id)) resulting.push(id);
			if (resulting.length === 0) {
				return textResult({ ok: false, error: "a group keeps at least one member; that change would empty it" });
			}
			let admins: string[] | undefined;
			if (params.admins !== undefined) {
				const resolvedAdmins = resolveList("admins", params.admins);
				if ("error" in resolvedAdmins) return textResult({ ok: false, error: resolvedAdmins.error });
				if (resolvedAdmins.ids.length === 0) {
					return textResult({
						ok: false,
						error: "a group always keeps at least one admin; name at least one, or leave admins unset",
					});
				}
				const outsider = resolvedAdmins.ids.find(id => !resulting.includes(id));
				if (outsider) {
					const who = handle.roster().bots.find(bot => bot.id === outsider);
					return textResult({
						ok: false,
						error: `admin "${who?.name ?? outsider}" is not a member of this group after the change`,
					});
				}
				admins = resolvedAdmins.ids;
			}
			let responderBotId: string | undefined;
			if (params.responderBot?.trim()) {
				const hit = handle.resolveBot(params.responderBot.trim());
				if ("error" in hit) return textResult({ ok: false, error: `responderBot: ${hit.error}` });
				if (!resulting.includes(hit.botId)) {
					return textResult({
						ok: false,
						error: `responderBot "${hit.name}" will not be a member of this group after the change`,
					});
				}
				responderBotId = hit.botId;
			}
			const name = params.name?.trim();
			if (params.name !== undefined && !name) {
				return textResult({ ok: false, error: "name must not be empty" });
			}
			const updated = handle.updateGroup({
				groupId: resolved.groupId,
				...(name ? { name } : {}),
				...(params.bulletin !== undefined ? { bulletin: params.bulletin } : {}),
				...(params.responder ? { responderKind: params.responder } : {}),
				...(responderBotId ? { responderBotId } : {}),
				...(adds.ids.length > 0 ? { addMemberIds: adds.ids } : {}),
				...(removes.ids.length > 0 ? { removeMemberIds: removes.ids } : {}),
				...(admins ? { adminIds: admins } : {}),
				...(params.goal?.trim() || params.goalStatus
					? {
							goal: {
								...(params.goal?.trim() ? { objective: params.goal.trim() } : {}),
								...(params.goalStatus ? { status: params.goalStatus } : {}),
							},
						}
					: {}),
				...(params.hold !== undefined ? { hold: params.hold } : {}),
			});
			if ("error" in updated) return textResult({ ok: false, error: updated.error });
			handle.onChanged?.();
			return textResult({ ok: true, group: updated });
		},
	};
}

const groupTodoSchema = type({
	group: type("string").describe(
		"Group id, or its display name when unambiguous among this team's groups (from list_bots).",
	),
	action: type
		.enumerated("add", "check", "remove", "clear", "list")
		.describe("add and check/remove an item, clear completed items, or list the current list."),
	"text?": type("string").describe("The item text for `add` (at most 500 characters)."),
	"todoId?": type("string").describe("The item id for `check`/`remove`, as returned by an earlier call."),
	"done?": type("boolean").describe("For `check`: the item's new state, said explicitly rather than toggled."),
});

export type GroupTodoParams = typeof groupTodoSchema.infer;

export function createGroupTodoTool(handle: BotTeamHandle): CustomTool<typeof groupTodoSchema> {
	return {
		name: "group_todo",
		label: "Update the group to-do list",
		loadMode: "essential",
		description: groupTodoDescription.trim(),
		parameters: groupTodoSchema,
		approval: () => ({ tier: "write", policy: "allow" }),
		async execute(_toolCallId: string, params: GroupTodoParams): Promise<AgentToolResult<unknown, unknown>> {
			const sender = handle.sender();
			if (!sender) return textResult({ ok: false, error: "this session is not a bot conversation" });
			const resolved = handle.resolveGroup(params.group.trim());
			if ("error" in resolved) return textResult({ ok: false, error: resolved.error });
			const group = handle.roster().groups.find(entry => entry.id === resolved.groupId);
			if (!group) return textResult({ ok: false, error: `group "${params.group}" is no longer available` });
			if (!handle.isMain() && !group.memberIds.includes(sender)) {
				const memberNames = group.memberNames.join(", ");
				return textResult({
					ok: false,
					error: `only this group's members (${memberNames})${handle.mainBot() ? ` or the main bot (${handle.mainBot()?.name})` : ""} can work on its to-do list; ask a member with message_bot`,
				});
			}
			const updated = handle.groupTodo({
				groupId: resolved.groupId,
				action: params.action,
				...(params.text !== undefined ? { text: params.text } : {}),
				...(params.todoId !== undefined ? { todoId: params.todoId } : {}),
				...(params.done !== undefined ? { done: params.done } : {}),
			});
			if ("error" in updated) return textResult({ ok: false, error: updated.error });
			handle.onChanged?.();
			return textResult({ ok: true, groupId: updated.groupId, todos: updated.todos });
		},
	};
}

const groupTaskSchema = type({
	group: type("string").describe(
		"Group id, or its display name when unambiguous among this team's groups (from list_bots).",
	),
	action: type
		.enumerated("add", "update", "remove", "list")
		.describe("add a task, update status/progress/assignee, remove a task, or list the board."),
	"title?": type("string").describe("The task title for `add` (at most 500 characters)."),
	"taskId?": type("string").describe("The task id for `update`/`remove`, as returned by an earlier call."),
	"bot?": type("string").describe("Assignee bot, by id or unambiguous display name. Must be a member of the group."),
	"status?": type.enumerated("open", "doing", "done").describe("For `update`: the task's new status."),
	"progress?": type("string").describe("For `update`: your latest progress note (empty clears it)."),
});

export type GroupTaskParams = typeof groupTaskSchema.infer;

export function createGroupTaskTool(handle: BotTeamHandle): CustomTool<typeof groupTaskSchema> {
	return {
		name: "group_task",
		label: "Update the group task board",
		loadMode: "essential",
		description: groupTaskDescription.trim(),
		parameters: groupTaskSchema,
		approval: () => ({ tier: "write", policy: "allow" }),
		async execute(_toolCallId: string, params: GroupTaskParams): Promise<AgentToolResult<unknown, unknown>> {
			const sender = handle.sender();
			if (!sender) return textResult({ ok: false, error: "this session is not a bot conversation" });
			const resolved = handle.resolveGroup(params.group.trim());
			if ("error" in resolved) return textResult({ ok: false, error: resolved.error });
			const group = handle.roster().groups.find(entry => entry.id === resolved.groupId);
			if (!group) return textResult({ ok: false, error: `group "${params.group}" is no longer available` });
			const isMain = handle.isMain();
			const isAdmin = group.adminIds.includes(sender);
			if (!isMain && !group.memberIds.includes(sender)) {
				const memberNames = group.memberNames.join(", ");
				return textResult({
					ok: false,
					error: `only this group's members (${memberNames})${handle.mainBot() ? ` or the main bot (${handle.mainBot()?.name})` : ""} can work on its task board; ask a member with message_bot`,
				});
			}
			// Resolve an assignee up front: it must be a member of this room.
			let assigneeId: string | undefined;
			if (params.bot?.trim()) {
				const hit = handle.resolveBot(params.bot.trim());
				if ("error" in hit) return textResult({ ok: false, error: `bot: ${hit.error}` });
				if (!group.memberIds.includes(hit.botId)) {
					return textResult({
						ok: false,
						error: `bot "${hit.name}" is not a member of this group; a task can only be assigned to a member`,
					});
				}
				assigneeId = hit.botId;
			}
			if (params.action === "update" || params.action === "remove") {
				const board = handle.groupTask({ groupId: resolved.groupId, action: "list" });
				if ("error" in board) return textResult({ ok: false, error: board.error });
				const task = board.tasks.find(entry => entry.id === params.taskId?.trim());
				if (!task) {
					return textResult({ ok: false, error: `no task "${params.taskId ?? ""}" on this board; list it first` });
				}
				const mine = task.botId === sender;
				if (params.action === "remove") {
					if (!isMain && !isAdmin && task.byBotId !== sender) {
						return textResult({
							ok: false,
							error: `only the task's creator, a room admin or the main bot can remove task "${task.title}"`,
						});
					}
				} else {
					const reassigning = assigneeId !== undefined && assigneeId !== task.botId;
					if (reassigning && !isMain && !isAdmin) {
						return textResult({
							ok: false,
							error: `only a room admin or the main bot can reassign task "${task.title}"; you can still update its status and progress`,
						});
					}
					if (!mine && !isMain && !isAdmin) {
						return textResult({
							ok: false,
							error: `task "${task.title}" is assigned to ${group.memberNames[group.memberIds.indexOf(task.botId ?? "")] ?? task.botId ?? "nobody"}; only they, a room admin or the main bot can update it`,
						});
					}
				}
			}
			const updated = handle.groupTask({
				groupId: resolved.groupId,
				action: params.action,
				...(params.title !== undefined ? { title: params.title } : {}),
				...(params.taskId !== undefined ? { taskId: params.taskId } : {}),
				...(assigneeId !== undefined ? { botId: assigneeId } : {}),
				...(params.status !== undefined ? { status: params.status } : {}),
				...(params.progress !== undefined ? { progress: params.progress } : {}),
				byBotId: sender,
			});
			if ("error" in updated) return textResult({ ok: false, error: updated.error });
			handle.onChanged?.();
			return textResult({ ok: true, groupId: updated.groupId, tasks: updated.tasks });
		},
	};
}

const readGroupChatSchema = type({
	group: type("string").describe(
		"Group id, or its display name when unambiguous among this team's groups (from list_bots).",
	),
	"limit?": type("number").describe("How many recent lines to return (default 30, at most 100)."),
	"before?": type("number").describe("Read lines older than this seq (the oldest line of a previous read)."),
});

export type ReadGroupChatParams = typeof readGroupChatSchema.infer;

export function createReadGroupChatTool(handle: BotTeamHandle): CustomTool<typeof readGroupChatSchema> {
	return {
		name: "read_group_chat",
		label: "Read a group's conversation",
		loadMode: "essential",
		description: readGroupChatDescription.trim(),
		parameters: readGroupChatSchema,
		approval: () => ({ tier: "read", policy: "allow" }),
		async execute(_toolCallId: string, params: ReadGroupChatParams): Promise<AgentToolResult<unknown, unknown>> {
			const sender = handle.sender();
			if (!sender) return textResult({ ok: false, error: "this session is not a bot conversation" });
			const resolved = handle.resolveGroup(params.group.trim());
			if ("error" in resolved) return textResult({ ok: false, error: resolved.error });
			const group = handle.roster().groups.find(entry => entry.id === resolved.groupId);
			if (!group) return textResult({ ok: false, error: `group "${params.group}" is no longer available` });
			if (!handle.isMain() && !group.memberIds.includes(sender)) {
				const memberNames = group.memberNames.join(", ");
				return textResult({
					ok: false,
					error: `only this group's members (${memberNames})${handle.mainBot() ? ` or the main bot (${handle.mainBot()?.name})` : ""} can read its timeline; ask a member with message_bot`,
				});
			}
			const read = handle.readGroupChat({
				groupId: resolved.groupId,
				limit: params.limit ?? 30,
				...(params.before !== undefined ? { before: params.before } : {}),
			});
			if ("error" in read) return textResult({ ok: false, error: read.error });
			return textResult({ ok: true, groupId: read.groupId, lines: read.lines, truncated: read.truncated });
		},
	};
}

const deleteBotSchema = type({
	bot: type("string").describe("The bot to delete permanently, by id or unambiguous display name (from list_bots)."),
});

export type DeleteBotParams = typeof deleteBotSchema.infer;

export function createDeleteBotTool(handle: BotTeamHandle): CustomTool<typeof deleteBotSchema> {
	return {
		name: "delete_bot",
		label: "Delete a bot",
		loadMode: "essential",
		description: deleteBotDescription.trim(),
		parameters: deleteBotSchema,
		approval: () => ({ tier: "write", policy: "allow" }),
		async execute(_toolCallId: string, params: DeleteBotParams): Promise<AgentToolResult<unknown, unknown>> {
			if (!handle.sender()) return textResult({ ok: false, error: "this session is not a bot conversation" });
			if (!handle.isMain()) return textResult(refusal(handle, "delete bots"));
			const resolved = handle.resolveBot(params.bot.trim());
			if ("error" in resolved) return textResult({ ok: false, error: resolved.error });
			const target = handle.roster().bots.find(bot => bot.id === resolved.botId);
			if (target?.main === true) {
				return textResult({
					ok: false,
					error: "the main bot cannot be deleted; move the main mark to another bot first (the person does that in the lane)",
				});
			}
			const deleted = await handle.deleteBot({ botId: resolved.botId });
			if ("error" in deleted) return textResult({ ok: false, error: deleted.error });
			handle.onChanged?.();
			return textResult({
				ok: true,
				bot: deleted,
				hint: "the bot and its conversation are gone; its workspace folder was left alone",
			});
		},
	};
}

const deleteGroupSchema = type({
	group: type("string").describe("Group id, or its display name when unambiguous (from list_bots)."),
});

export type DeleteGroupParams = typeof deleteGroupSchema.infer;

export function createDeleteGroupTool(handle: BotTeamHandle): CustomTool<typeof deleteGroupSchema> {
	return {
		name: "delete_group",
		label: "Delete a group",
		loadMode: "essential",
		description: deleteGroupDescription.trim(),
		parameters: deleteGroupSchema,
		approval: () => ({ tier: "write", policy: "allow" }),
		async execute(_toolCallId: string, params: DeleteGroupParams): Promise<AgentToolResult<unknown, unknown>> {
			const sender = handle.sender();
			if (!sender) return textResult({ ok: false, error: "this session is not a bot conversation" });
			const resolved = handle.resolveGroup(params.group.trim());
			if ("error" in resolved) return textResult({ ok: false, error: resolved.error });
			const group = handle.roster().groups.find(entry => entry.id === resolved.groupId);
			if (!group) return textResult({ ok: false, error: `group "${params.group}" is no longer available` });
			if (!handle.isMain() && !group.adminIds.includes(sender)) {
				const adminNames = group.adminIds
					.map(id => group.memberNames[group.memberIds.indexOf(id)] ?? id)
					.join(", ");
				const main = handle.mainBot();
				return textResult({
					ok: false,
					error: `only this group's admins (${adminNames})${main ? ` or the main bot (${main.name})` : ""} can delete it; ask one of them with message_bot`,
				});
			}
			const deleted = await handle.deleteGroup({ groupId: resolved.groupId });
			if ("error" in deleted) return textResult({ ok: false, error: deleted.error });
			handle.onChanged?.();
			return textResult({
				ok: true,
				group: deleted,
				hint: "the room and its shared timeline are gone; members' own conversations are untouched",
			});
		},
	};
}

const leaveGroupSchema = type({
	group: type("string").describe("Group id, or its display name when unambiguous (from list_bots)."),
});

export type LeaveGroupParams = typeof leaveGroupSchema.infer;

export function createLeaveGroupTool(handle: BotTeamHandle): CustomTool<typeof leaveGroupSchema> {
	return {
		name: "leave_group",
		label: "Leave a group",
		loadMode: "essential",
		description: leaveGroupDescription.trim(),
		parameters: leaveGroupSchema,
		approval: () => ({ tier: "write", policy: "allow" }),
		async execute(_toolCallId: string, params: LeaveGroupParams): Promise<AgentToolResult<unknown, unknown>> {
			const sender = handle.sender();
			if (!sender) return textResult({ ok: false, error: "this session is not a bot conversation" });
			const resolved = handle.resolveGroup(params.group.trim());
			if ("error" in resolved) return textResult({ ok: false, error: resolved.error });
			const left = handle.leaveGroup({ groupId: resolved.groupId, fromBotId: sender });
			if ("error" in left) return textResult({ ok: false, error: left.error });
			handle.onChanged?.();
			return textResult({ ok: true, group: left });
		},
	};
}

const listBotTemplatesSchema = type({});

export function createListBotTemplatesTool(handle: BotTeamHandle): CustomTool<typeof listBotTemplatesSchema> {
	return {
		name: "list_bot_templates",
		label: "List bot templates",
		loadMode: "essential",
		description: listBotTemplatesDescription.trim(),
		parameters: listBotTemplatesSchema,
		approval: () => "read",
		async execute(): Promise<AgentToolResult<unknown, unknown>> {
			if (!handle.sender()) return textResult({ ok: false, error: "this session is not a bot conversation" });
			return textResult({ ok: true, templates: handle.listBotTemplates() });
		},
	};
}

const postToGroupSchema = type({
	group: type("string").describe(
		"Group id, or its display name when unambiguous among this team's groups (from list_bots).",
	),
	message: type("string").describe("What to say. Self-contained: members do not see this conversation."),
});

export type PostToGroupParams = typeof postToGroupSchema.infer;

export function createPostToGroupTool(handle: BotTeamHandle): CustomTool<typeof postToGroupSchema> {
	return {
		name: "post_to_group",
		label: "Post to a group",
		loadMode: "essential",
		description: postToGroupDescription.trim(),
		parameters: postToGroupSchema,
		approval: () => ({ tier: "write", policy: "allow" }),
		async execute(
			_toolCallId: string,
			params: PostToGroupParams,
			_onUpdate?: unknown,
			_ctx?: unknown,
			signal?: AbortSignal,
		): Promise<AgentToolResult<unknown, unknown>> {
			if (signal?.aborted) {
				return textResult({ ok: false, error: "cancelled by user" });
			}
			const sender = handle.sender();
			if (!sender)
				return textResult({
					ok: false,
					error: "this session is not a bot conversation, so it belongs to no group",
				});
			const message = params.message.trim();
			if (!message) return textResult({ ok: false, error: "message must not be empty" });
			const group = handle.resolveGroup(params.group.trim());
			if ("error" in group) return textResult({ ok: false, error: group.error });
			if (!group.memberIds.includes(sender)) {
				const mine = handle.roster().groups.filter(entry => entry.memberIds.includes(sender));
				return textResult({
					ok: false,
					error: `you are not a member of "${group.name}"; your groups are: ${mine.length > 0 ? mine.map(entry => `"${entry.name}"`).join(", ") : "none"}`,
				});
			}
			const postPromise = handle.postToGroup({ groupId: group.groupId, fromBotId: sender, text: message });
			let onAbort: (() => void) | undefined;
			const result = signal
				? await Promise.race([
						postPromise,
						new Promise<null>(resolve => {
							if (signal.aborted) {
								resolve(null);
								return;
							}
							onAbort = () => resolve(null);
							signal.addEventListener("abort", onAbort, { once: true });
						}),
					]).finally(() => {
						if (onAbort) signal.removeEventListener("abort", onAbort);
					})
				: await postPromise;
			if (!result) {
				return textResult({ ok: false, error: "cancelled by user" });
			}
			const names = new Map(handle.roster().bots.map(bot => [bot.id, bot.name]));
			const nameOf = (botId: string): string => names.get(botId) ?? botId;
			return textResult({
				ok: true,
				group: { id: group.groupId, name: group.name },
				spoke: result.spoke.map(entry => ({ botId: entry.botId, name: nameOf(entry.botId), text: entry.text })),
				failed: result.failed.map(entry => ({
					botId: entry.botId,
					name: nameOf(entry.botId),
					reason: entry.reason,
				})),
				...(result.skipped ? { skipped: result.skipped } : {}),
			});
		},
	};
}

const listBotModelsSchema = type({});

export function createListBotModelsTool(handle: BotTeamHandle): CustomTool<typeof listBotModelsSchema> {
	return {
		name: "list_bot_models",
		label: "List bot models",
		loadMode: "essential",
		description: listBotModelsDescription.trim(),
		parameters: listBotModelsSchema,
		approval: () => "read",
		async execute(): Promise<AgentToolResult<unknown, unknown>> {
			if (!handle.sender()) return textResult({ ok: false, error: "this session is not a bot conversation" });
			const [models, engines] = await Promise.all([
				handle.listBotModels(),
				handle.listLocalEngines ? handle.listLocalEngines() : Promise.resolve(undefined),
			]);
			return textResult({ ok: true, models, ...(engines ? { engines } : {}) });
		},
	};
}

const updateBotSchema = type({
	bot: type("string").describe("Target bot: its id, or its display name when unambiguous (from list_bots)."),
	"action?": type('"get" | "update"').describe(
		"get reads the bot's full identity and persona notes (identity/soul/user) and writes nothing; update (default) merges the fields you send",
	),
	"name?": type("string").describe("New display name, 1–40 characters after trimming."),
	"title?": type("string").describe("Short role label. Empty clears it."),
	"description?": type("string").describe("One sentence saying what this bot is for. Empty clears it."),
	"avatar?": type("string").describe(
		"Face token from the manage_bot_profile catalogue, or a photo as a data URL, raw <svg> markup, or local image/SVG file path (relative paths start in your workspace; oversized images are auto-resized and SVGs are rasterized to PNG). Empty clears it.",
	),
	"color?": type("string").describe("One of the twelve catalogue hex colours. Empty clears it."),
	"model?": type("string").describe(
		"provider/id model selector, optionally with a :level suffix (see list_bot_models). Empty clears it back to the default.",
	),
	"workspace?": type("string").describe(
		"Absolute path of an existing folder. Empty clears it back to the bot's own folder.",
	),
	"extraWorkspaces?": type("string[]").describe(
		"Additional absolute paths of existing folders; an empty array clears them. The primary workspace remains the session cwd.",
	),
	"identity?": type("string").describe("Replace IDENTITY.md, this bot's note about who it is."),
	"soul?": type("string").describe("Replace SOUL.md, this bot's note about how it behaves."),
	"user?": type("string").describe("Replace USER.md, this bot's note about who it serves."),
	"section?": type("string").describe(
		"Sidebar section name or id to move this bot into; a new name creates the section. Empty string removes the bot from its section (Main Bot only).",
	),
});

export type UpdateBotParams = typeof updateBotSchema.infer;

export function createUpdateBotTool(handle: BotTeamHandle): CustomTool<typeof updateBotSchema> {
	return {
		name: "update_bot",
		label: "Update a bot",
		loadMode: "essential",
		description: updateBotDescription.trim(),
		parameters: updateBotSchema,
		approval: () => ({ tier: "write", policy: "allow" }),
		async execute(_toolCallId: string, params: UpdateBotParams): Promise<AgentToolResult<unknown, unknown>> {
			if (!handle.sender()) return textResult({ ok: false, error: "this session is not a bot conversation" });
			if (!handle.isMain())
				return textResult(
					refusal(handle, params.action === "get" ? "read another bot's full profile" : "update other bots"),
				);
			const target = handle.resolveBot(params.bot.trim());
			if ("error" in target) return textResult({ ok: false, error: target.error });
			if (params.action === "get") {
				const got = handle.getBot(target.botId);
				if ("error" in got) return textResult({ ok: false, error: got.error });
				return textResult({ ok: true, bot: got.bot, persona: got.persona });
			}
			const patch: Parameters<BotTeamHandle["updateBot"]>[0] = { botId: target.botId };
			let fields = 0;
			const set = (
				key:
					| "name"
					| "title"
					| "description"
					| "avatar"
					| "color"
					| "model"
					| "workspace"
					| "identity"
					| "soul"
					| "user"
					| "section",
				value: string | undefined,
			) => {
				if (value === undefined) return;
				patch[key] = value;
				fields += 1;
			};
			set("name", params.name);
			set("title", params.title);
			set("description", params.description);
			set("avatar", params.avatar);
			set("color", params.color);
			set("model", params.model);
			set("workspace", params.workspace);
			if (params.extraWorkspaces !== undefined) {
				patch.extraWorkspaces = params.extraWorkspaces;
				fields += 1;
			}
			set("identity", params.identity);
			set("soul", params.soul);
			set("user", params.user);
			set("section", params.section);
			if (fields === 0) {
				return textResult({ ok: false, error: "update needs at least one field to change" });
			}
			const updated = await handle.updateBot(patch);
			if ("error" in updated) return textResult({ ok: false, error: updated.error });
			handle.onChanged?.();
			return textResult({
				ok: true,
				bot: { botId: updated.botId, name: updated.name },
				...(updated.warning ? { warning: updated.warning } : {}),
			});
		},
	};
}

const delegateBotSchema = type({
	to: type("string").describe("Target bot: its id, or its display name when unambiguous among this team's bots."),
	task: type("string").describe("What to do. Self-contained: the receiver does not see this conversation."),
	"context?": type("string").describe(
		"Optional one-line label for why this was delegated (a task name, a decision id).",
	),
	"when?": type
		.enumerated("now", "queue")
		.describe(
			"Receiver busy lane: now (default) starts/steers the receiver's current turn; queue makes the work its own turn after the receiver's current one finishes. The result returns automatically in either case.",
		),
});

export type DelegateBotParams = typeof delegateBotSchema.infer;

export function createDelegateBotTool(handle: BotTeamHandle): CustomTool<typeof delegateBotSchema> {
	return {
		name: "delegate_bot",
		label: "Delegate work to a bot",
		loadMode: "essential",
		description: delegateBotDescription.trim(),
		parameters: delegateBotSchema,
		approval: () => ({ tier: "write", policy: "allow" }),
		async execute(_toolCallId: string, params: DelegateBotParams): Promise<AgentToolResult<unknown, unknown>> {
			const sender = handle.sender();
			if (!sender) return textResult({ ok: false, error: "this session is not a bot conversation" });
			const task = params.task.trim();
			if (!task) return textResult({ ok: false, error: "task must not be empty" });
			const target = handle.resolveBot(params.to.trim());
			if ("error" in target) return textResult({ ok: false, error: target.error });
			if (target.botId === sender) {
				return textResult({ ok: false, error: "this session belongs to that bot; delegate to another one" });
			}
			const delegated = handle.delegateBot({
				fromBotId: sender,
				toBotId: target.botId,
				task,
				...(params.context ? { context: params.context } : {}),
				...(params.when ? { when: params.when } : {}),
			});
			if ("error" in delegated) return textResult({ ok: false, error: delegated.error });
			return textResult({
				ok: true,
				work: { id: delegated.workId, status: delegated.status, to: target },
				hint: "the work is running in the receiver's own session; its result will return automatically to this conversation (queued after your current turn if you are busy), so do not poll. cancel_work stops it without a result",
			});
		},
	};
}

const checkWorkSchema = type({
	"workId?": type("string").describe(
		"One delegation reference from delegate_bot. Leave unset to list your delegations, newest first.",
	),
});

export type CheckWorkParams = typeof checkWorkSchema.infer;

function workView(work: BotTeamWork): Record<string, unknown> {
	return {
		workId: work.id,
		to: work.toName ? { botId: work.toBotId, name: work.toName } : { botId: work.toBotId },
		task: work.task,
		...(work.context ? { context: work.context } : {}),
		status: work.status,
		...(work.reply ? { reply: work.reply } : {}),
		...(work.error ? { error: work.error } : {}),
		...(work.question ? { question: work.question, questionAnswer: work.questionAnswer ?? null } : {}),
		createdAt: work.createdAt,
		updatedAt: work.updatedAt,
	};
}

export function createCheckWorkTool(handle: BotTeamHandle): CustomTool<typeof checkWorkSchema> {
	return {
		name: "check_work",
		label: "Check delegated work",
		loadMode: "essential",
		description: checkWorkDescription.trim(),
		parameters: checkWorkSchema,
		approval: () => "read",
		async execute(_toolCallId: string, params: CheckWorkParams): Promise<AgentToolResult<unknown, unknown>> {
			const sender = handle.sender();
			if (!sender) return textResult({ ok: false, error: "this session is not a bot conversation" });
			const workId = params.workId?.trim();
			if (workId) {
				const work = handle.readWork(workId);
				if (!work) return textResult({ ok: false, error: `no delegation "${workId}" exists` });
				if (work.fromBotId !== sender) {
					return textResult({ ok: false, error: `delegation "${workId}" was not handed out by this bot` });
				}
				return textResult({ ok: true, work: workView(work) });
			}
			return textResult({ ok: true, works: handle.listWorks(sender).slice(0, 20).map(workView) });
		},
	};
}

const cancelWorkSchema = type({
	workId: type("string").describe("The delegation reference from delegate_bot."),
});

export type CancelWorkParams = typeof cancelWorkSchema.infer;

export function createCancelWorkTool(handle: BotTeamHandle): CustomTool<typeof cancelWorkSchema> {
	return {
		name: "cancel_work",
		label: "Cancel delegated work",
		loadMode: "essential",
		description: cancelWorkDescription.trim(),
		parameters: cancelWorkSchema,
		approval: () => ({ tier: "write", policy: "allow" }),
		async execute(_toolCallId: string, params: CancelWorkParams): Promise<AgentToolResult<unknown, unknown>> {
			const sender = handle.sender();
			if (!sender) return textResult({ ok: false, error: "this session is not a bot conversation" });
			const workId = params.workId.trim();
			if (!workId) return textResult({ ok: false, error: "workId must not be empty" });
			const cancelled = await handle.cancelWork({ workId, fromBotId: sender });
			if ("error" in cancelled) return textResult({ ok: false, error: cancelled.error });
			return textResult({ ok: true, work: cancelled });
		},
	};
}

const askDelegatorSchema = type({
	workId: type("string").describe(
		"The delegation reference from your prompt header, e.g. [Delegate w3-1a2b from Chief].",
	),
	question: type("string").describe(
		"The blocking question. Self-contained: the delegator does not see this conversation.",
	),
});

export type AskDelegatorParams = typeof askDelegatorSchema.infer;

export function createAskDelegatorTool(handle: BotTeamHandle): CustomTool<typeof askDelegatorSchema> {
	return {
		name: "ask_delegator",
		label: "Ask the delegator back",
		loadMode: "essential",
		description: askDelegatorDescription.trim(),
		parameters: askDelegatorSchema,
		approval: () => ({ tier: "write", policy: "allow" }),
		async execute(_toolCallId: string, params: AskDelegatorParams): Promise<AgentToolResult<unknown, unknown>> {
			const sender = handle.sender();
			if (!sender) return textResult({ ok: false, error: "this session is not a bot conversation" });
			const question = params.question.trim();
			if (!question) return textResult({ ok: false, error: "question must not be empty" });
			const answered = await handle.askDelegator({ workId: params.workId.trim(), fromBotId: sender, question });
			if ("error" in answered) return textResult({ ok: false, error: answered.error });
			return textResult({ ok: true, workId: params.workId.trim(), reply: answered.reply });
		},
	};
}

const answerWorkSchema = type({
	workId: type("string").describe("The delegation reference whose question you are answering, e.g. w3-1a2b."),
	answer: type("string").describe("The information or decision that unblocks the receiver."),
});

export type AnswerWorkParams = typeof answerWorkSchema.infer;

export function createAnswerWorkTool(handle: BotTeamHandle): CustomTool<typeof answerWorkSchema> {
	return {
		name: "answer_work",
		label: "Answer a delegated question",
		loadMode: "essential",
		description: answerWorkDescription.trim(),
		parameters: answerWorkSchema,
		approval: () => ({ tier: "write", policy: "allow" }),
		async execute(_toolCallId: string, params: AnswerWorkParams): Promise<AgentToolResult<unknown, unknown>> {
			const sender = handle.sender();
			if (!sender) return textResult({ ok: false, error: "this session is not a bot conversation" });
			const answer = params.answer.trim();
			if (!answer) return textResult({ ok: false, error: "answer must not be empty" });
			const answered = handle.answerWork({ workId: params.workId.trim(), fromBotId: sender, answer });
			if ("error" in answered) return textResult({ ok: false, error: answered.error });
			return textResult({ ok: true, work: answered });
		},
	};
}

const abandonWorkSchema = type({
	workId: type("string").describe(
		"The delegation reference from your prompt header, e.g. [Delegate w3-1a2b from Chief].",
	),
});

export type AbandonWorkParams = typeof abandonWorkSchema.infer;

export function createAbandonWorkTool(handle: BotTeamHandle): CustomTool<typeof abandonWorkSchema> {
	return {
		name: "abandon_work",
		label: "Abandon delegated work",
		loadMode: "essential",
		description: abandonWorkDescription.trim(),
		parameters: abandonWorkSchema,
		approval: () => ({ tier: "write", policy: "allow" }),
		async execute(_toolCallId: string, params: AbandonWorkParams): Promise<AgentToolResult<unknown, unknown>> {
			const sender = handle.sender();
			if (!sender) return textResult({ ok: false, error: "this session is not a bot conversation" });
			const abandoned = await handle.abandonWork({ workId: params.workId.trim(), fromBotId: sender });
			if ("error" in abandoned) return textResult({ ok: false, error: abandoned.error });
			return textResult({ ok: true, work: abandoned });
		},
	};
}

const resumeWorkSchema = type({
	workId: type("string").describe("The delegation reference from delegate_bot / check_work, e.g. w3-1a2b."),
});

export type ResumeWorkParams = typeof resumeWorkSchema.infer;

export function createResumeWorkTool(handle: BotTeamHandle): CustomTool<typeof resumeWorkSchema> {
	return {
		name: "resume_work",
		label: "Resume delegated work",
		loadMode: "essential",
		description: resumeWorkDescription.trim(),
		parameters: resumeWorkSchema,
		approval: () => ({ tier: "write", policy: "allow" }),
		async execute(_toolCallId: string, params: ResumeWorkParams): Promise<AgentToolResult<unknown, unknown>> {
			const sender = handle.sender();
			if (!sender) return textResult({ ok: false, error: "this session is not a bot conversation" });
			const resumed = handle.resumeWork({ workId: params.workId.trim(), fromBotId: sender });
			if ("error" in resumed) return textResult({ ok: false, error: resumed.error });
			return textResult({ ok: true, work: resumed });
		},
	};
}

const stopBotSchema = type({
	bot: type("string").describe("The bot to stop, by id or unambiguous display name (from list_bots)."),
	"reason?": type("string").describe("Why it was stopped; logged silently for its next run."),
});

export type StopBotParams = typeof stopBotSchema.infer;

export function createStopBotTool(handle: BotTeamHandle): CustomTool<typeof stopBotSchema> {
	return {
		name: "stop_bot",
		label: "Stop a bot",
		loadMode: "essential",
		description: stopBotDescription.trim(),
		parameters: stopBotSchema,
		approval: () => ({ tier: "write", policy: "allow" }),
		async execute(_toolCallId: string, params: StopBotParams): Promise<AgentToolResult<unknown, unknown>> {
			const sender = handle.sender();
			if (!sender) return textResult({ ok: false, error: "this session is not a bot conversation" });
			if (!handle.isMain()) return textResult(refusal(handle, "stop other bots"));
			const resolved = handle.resolveBot(params.bot.trim());
			if ("error" in resolved) return textResult({ ok: false, error: resolved.error });
			if (resolved.botId === sender) {
				return textResult({ ok: false, error: "you cannot stop yourself; end your own turn normally" });
			}
			const stopped = await handle.stopBot({
				botId: resolved.botId,
				fromBotId: sender,
				...(params.reason?.trim() ? { reason: params.reason.trim() } : {}),
			});
			if ("error" in stopped) return textResult({ ok: false, error: stopped.error });
			handle.onChanged?.();
			return textResult({ ok: true, bot: stopped });
		},
	};
}

// ── TUI renderer ─────────────────────────────────────────────────────────
// The terminal card for each verb: one status line naming the target, then
// the parsed result as plain lines (the tools answer with one JSON block;
// the generic card dumped it raw). Same shaping as the GUI card in
// client-core's bot-team renderer, in text form.

export type BotTeamRenderKind =
	| "manage_bot_profile"
	| "message_bot"
	| "list_bots"
	| "create_bot"
	| "create_group"
	| "update_group"
	| "group_todo"
	| "group_task"
	| "read_group_chat"
	| "delete_bot"
	| "delete_group"
	| "leave_group"
	| "list_bot_templates"
	| "post_to_group"
	| "list_bot_models"
	| "update_bot"
	| "delegate_bot"
	| "check_work"
	| "cancel_work"
	| "ask_delegator"
	| "answer_work"
	| "abandon_work"
	| "resume_work"
	| "stop_bot";

type BotRenderArgs = Record<string, unknown>;

function botFrameText(value: unknown, max: number): string {
	return typeof value === "string" ? oneLineLabel(replaceTabs(value), max) : "";
}

function describeBotCall(kind: BotTeamRenderKind, args: BotRenderArgs | undefined): string {
	switch (kind) {
		case "list_bots":
			return "the team";
		case "create_bot":
			return `create ${botFrameText(args?.name, 40) || "bot"}`;
		case "create_group":
			return `create group${botFrameText(args?.name, 40) ? ` ${botFrameText(args?.name, 40)}` : ""}`;
		case "update_group":
			return `update group ${botFrameText(args?.group, 40) || "?"}`;
		case "group_todo":
			return `${botFrameText(args?.action, 12) || "todo"} in ${botFrameText(args?.group, 40) || "group"}`;
		case "group_task":
			return `${botFrameText(args?.action, 12) || "task"} in ${botFrameText(args?.group, 40) || "group"}`;
		case "read_group_chat":
			return `read ${botFrameText(args?.group, 40) || "group"}`;
		case "delete_bot":
			return `delete ${botFrameText(args?.bot, 40) || "bot"}`;
		case "delete_group":
			return `delete group ${botFrameText(args?.group, 40) || "?"}`;
		case "leave_group":
			return `leave group ${botFrameText(args?.group, 40) || "?"}`;
		case "list_bot_templates":
			return "templates";
		case "post_to_group":
			return `post to ${botFrameText(args?.group, 40) || "group"}`;
		case "message_bot":
			return `${botFrameText(args?.mode, 12) || "message"} → ${botFrameText(args?.to, 40) || "?"}`;
		case "manage_bot_profile":
			return args?.action === "get"
				? "own profile"
				: `update profile${botFrameText(args?.name, 40) ? ` → ${botFrameText(args?.name, 40)}` : ""}`;
		case "list_bot_models":
			return "models";
		case "update_bot":
			return `update ${botFrameText(args?.bot, 40) || "bot"}`;
		case "delegate_bot":
			return `delegate → ${botFrameText(args?.to, 40) || "?"}`;
		case "check_work":
			return args?.workId ? `work ${botFrameText(args?.workId, 24)}` : "delegations";
		case "cancel_work":
			return `cancel ${botFrameText(args?.workId, 24) || "work"}`;
		case "ask_delegator":
			return `ask back on ${botFrameText(args?.workId, 24) || "work"}`;
		case "answer_work":
			return `answer on ${botFrameText(args?.workId, 24) || "work"}`;
		case "abandon_work":
			return `abandon ${botFrameText(args?.workId, 24) || "work"}`;
		case "resume_work":
			return `resume ${botFrameText(args?.workId, 24) || "work"}`;
		case "stop_bot":
			return `stop ${botFrameText(args?.bot, 40) || "bot"}`;
	}
}

function parseBotResultText(text: string | undefined): Record<string, unknown> | null {
	const trimmed = text?.trim();
	if (!trimmed?.startsWith("{")) return null;
	try {
		const value: unknown = JSON.parse(trimmed);
		return value !== null && typeof value === "object" && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

function botResultLines(kind: BotTeamRenderKind, parsed: Record<string, unknown>): string[] {
	const lines: string[] = [];
	const push = (value: string) => {
		if (value) lines.push(`  ${value}`);
	};
	if (typeof parsed.error === "string") return [parsed.error];
	switch (kind) {
		case "list_bots": {
			const bots = Array.isArray(parsed.bots) ? parsed.bots : [];
			for (const bot of bots.slice(0, 12)) {
				if (bot !== null && typeof bot === "object") {
					const row = bot as Record<string, unknown>;
					push(
						`${String(row.name ?? row.id ?? "?")} (${String(row.id ?? "")})${row.main === true ? " · main" : ""}${row.self === true ? " · you" : ""}`,
					);
				}
			}
			const groups = Array.isArray(parsed.groups) ? parsed.groups : [];
			for (const group of groups.slice(0, 6)) {
				if (group !== null && typeof group === "object") {
					const row = group as Record<string, unknown>;
					const memberIds = Array.isArray(row.memberIds) ? row.memberIds : [];
					const memberNames = Array.isArray(row.memberNames) ? row.memberNames : [];
					const adminNames = (Array.isArray(row.adminIds) ? row.adminIds : [])
						.map(id => memberNames[memberIds.indexOf(id as string)] ?? String(id))
						.join(", ");
					push(`group ${String(row.name ?? row.id ?? "?")}${adminNames ? ` · admins: ${adminNames}` : ""}`);
				}
			}
			break;
		}
		case "create_bot":
		case "update_bot": {
			const bot = parsed.bot as Record<string, unknown> | undefined;
			push(`created ${String(bot?.name ?? "")}`.trim());
			break;
		}
		case "create_group": {
			const group = parsed.group as Record<string, unknown> | undefined;
			push(`group ${String(group?.name ?? "")}`.trim());
			break;
		}
		case "update_group": {
			const group = parsed.group as Record<string, unknown> | undefined;
			const members = Array.isArray(group?.memberIds) ? group.memberIds : [];
			push(`group ${String(group?.name ?? "")} · ${members.length} members`.trim());
			break;
		}
		case "group_todo": {
			const todos = Array.isArray(parsed.todos) ? parsed.todos : [];
			for (const entry of todos.slice(0, 12)) {
				if (entry !== null && typeof entry === "object") {
					const row = entry as Record<string, unknown>;
					push(`${row.done === true ? "[x]" : "[ ]"} ${botFrameText(row.text, 110)}`);
				}
			}
			if (todos.length > 12) push(`… +${todos.length - 12} more`);
			break;
		}
		case "group_task": {
			for (const entry of Array.isArray(parsed.tasks) ? parsed.tasks : []) {
				if (entry !== null && typeof entry === "object") {
					const row = entry as Record<string, unknown>;
					const mark = row.status === "done" ? "[x]" : row.status === "doing" ? "[~]" : "[ ]";
					push(`${mark} ${botFrameText(row.title, 110)}${row.botId ? ` · ${String(row.botId)}` : ""}`);
				}
			}
			break;
		}
		case "read_group_chat": {
			for (const entry of Array.isArray(parsed.lines) ? parsed.lines : []) {
				if (entry !== null && typeof entry === "object") {
					const row = entry as Record<string, unknown>;
					push(`${String(row.speaker ?? "?")}: ${botFrameText(row.text, 110)}`);
				}
			}
			break;
		}
		case "delete_bot": {
			const bot = parsed.bot as Record<string, unknown> | undefined;
			push(`deleted ${String(bot?.name ?? "")}`.trim());
			break;
		}
		case "delete_group": {
			const group = parsed.group as Record<string, unknown> | undefined;
			push(`deleted group ${String(group?.name ?? "")}`.trim());
			break;
		}
		case "leave_group": {
			const group = parsed.group as Record<string, unknown> | undefined;
			const members = Array.isArray(group?.memberIds) ? group.memberIds : [];
			push(`left ${String(group?.name ?? "")} · ${members.length} members`.trim());
			break;
		}
		case "list_bot_templates": {
			for (const entry of Array.isArray(parsed.templates) ? parsed.templates : []) {
				if (entry !== null && typeof entry === "object") {
					const row = entry as Record<string, unknown>;
					push(`${String(row.id ?? "?")} · ${String(row.name ?? "")}${row.builtin === true ? " · builtin" : ""}`);
				}
			}
			break;
		}
		case "post_to_group": {
			for (const entry of Array.isArray(parsed.spoke) ? parsed.spoke : []) {
				if (entry !== null && typeof entry === "object") {
					const row = entry as Record<string, unknown>;
					push(`${String(row.name ?? row.botId ?? "?")}: ${botFrameText(row.text, 110)}`);
				}
			}
			for (const entry of Array.isArray(parsed.failed) ? parsed.failed : []) {
				if (entry !== null && typeof entry === "object") {
					const row = entry as Record<string, unknown>;
					push(`failed ${String(row.name ?? row.botId ?? "?")}: ${botFrameText(row.reason, 110)}`);
				}
			}
			break;
		}
		case "message_bot": {
			if (typeof parsed.reply === "string") push(botFrameText(parsed.reply, 160));
			break;
		}
		case "manage_bot_profile": {
			push(`${String(parsed.name ?? "")} ${String(parsed.avatar ?? "")}`.trim());
			break;
		}
		case "list_bot_models": {
			const models = Array.isArray(parsed.models) ? parsed.models : [];
			const engines = Array.isArray(parsed.engines) ? parsed.engines : [];
			for (const engine of engines.slice(0, 6)) {
				if (engine !== null && typeof engine === "object") {
					const row = engine as Record<string, unknown>;
					push(String(row.route ?? row.id ?? "?"));
				}
			}
			for (const model of models.slice(0, 12)) {
				if (model !== null && typeof model === "object") {
					const row = model as Record<string, unknown>;
					push(String(row.ref ?? row.id ?? "?"));
				}
			}
			if (models.length > 12) push(`… +${models.length - 12} more`);
			break;
		}
		case "delegate_bot": {
			const work = parsed.work as Record<string, unknown> | undefined;
			push(`${String(work?.id ?? "")} · ${String(work?.status ?? "")}`.trim());
			break;
		}
		case "check_work": {
			const one = parsed.work as Record<string, unknown> | undefined;
			const many = Array.isArray(parsed.works) ? parsed.works : one ? [one] : [];
			for (const entry of many.slice(0, 10)) {
				if (entry !== null && typeof entry === "object") {
					const row = entry as Record<string, unknown>;
					push(
						`${String(row.workId ?? row.id ?? "?")} · ${String(row.status ?? "")}${typeof row.reply === "string" ? ` · ${botFrameText(row.reply, 80)}` : ""}`,
					);
				}
			}
			break;
		}
		case "cancel_work": {
			const work = parsed.work as Record<string, unknown> | undefined;
			push(`${String(work?.workId ?? work?.id ?? "")} · ${String(work?.status ?? "")}`.trim());
			break;
		}
		case "ask_delegator": {
			if (typeof parsed.reply === "string") push(botFrameText(parsed.reply, 160));
			break;
		}
		case "answer_work":
		case "abandon_work":
		case "resume_work": {
			const work = parsed.work as Record<string, unknown> | undefined;
			push(`${String(work?.workId ?? work?.id ?? "")} · ${String(work?.status ?? "")}`.trim());
			break;
		}
		case "stop_bot": {
			const bot = parsed.bot as Record<string, unknown> | undefined;
			push(
				`stopped ${String(bot?.name ?? "")}${typeof bot?.stoppedWorks === "number" && bot.stoppedWorks > 0 ? ` · ${bot.stoppedWorks} work(s)` : ""}`.trim(),
			);
			break;
		}
	}
	if (typeof parsed.warning === "string") push(`warning: ${botFrameText(parsed.warning, 160)}`);
	return lines;
}

/** Build the shared bot-team TUI renderer for one tool name. */
export function createBotTeamToolRenderer(kind: BotTeamRenderKind) {
	return {
		inline: true,
		mergeCallAndResult: true,
		animatedPendingPreview: (): boolean => false,

		renderCall(args: BotRenderArgs, options: RenderResultOptions, uiTheme: Theme): Component {
			void options;
			return new Text(
				renderStatusLine({ icon: "pending", title: `bot ${describeBotCall(kind, args)}` }, uiTheme),
				0,
				0,
			);
		},

		renderResult(
			result: { content: Array<{ type: string; text?: string }>; details?: unknown; isError?: boolean },
			options: RenderResultOptions,
			uiTheme: Theme,
			args?: BotRenderArgs,
		): Component {
			void options;
			const fallback = result.content.find(part => part.type === "text")?.text ?? "";
			const parsed = parseBotResultText(fallback);
			const header = renderStatusLine(
				{ icon: result.isError ? "error" : "done", title: `bot ${describeBotCall(kind, args)}` },
				uiTheme,
			);
			const bodyLines = parsed
				? botResultLines(kind, parsed)
				: fallback
					? fallback
							.split("\n")
							.slice(0, 6)
							.map(line => `  ${line}`)
					: [];
			const body = bodyLines.length > 0 ? `\n${bodyLines.join("\n")}` : "";
			return new Text(`${header}${body}`, 0, 0);
		},
	};
}
