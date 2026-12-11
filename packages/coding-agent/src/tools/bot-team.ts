/**
 * The bot team's verbs: `list_bots`, `create_bot`, `create_group`,
 * `post_to_group`.
 *
 * One tool per verb, the way the workbench splits its peer tools
 * (`send_message` / `list_agents` / `check_inbox`) and the way both reference
 * fleets name theirs (DS Bot's `list_bots` / `create_bot` / `create_group` /
 * `post_to_group`; OpenMausBot's agents bridge carries the same four). A bot
 * formerly had only `bot_message` — private messages to bots it could neither
 * discover nor create — and reached for the workbench's `list_agents`, whose
 * empty subagent roster read like "this team has nobody". Discovery, creation
 * and group posting are the three missing wires; this file is all of them.
 *
 * Two rules are enforced HERE, in the tool, rather than left to prompting:
 *
 * - **Only the main bot creates.** DS Bot gates `create_bot`/`create_group` to
 *   a Main Bot for the same reason MusePi has exactly one `main`: the default
 *   entry is the fleet's accountable head. A refusal names the main bot and
 *   says to ask it with `bot_message`, so the path forward is in the error.
 * - **A duplicate display name is refused.** Ids are minted free of collision,
 *   but two bots answering to one name make every name-based address ambiguous
 *   (`bot_message` already refuses those), so creation checks the name the way
 *   `list_bots` is expected to be checked first.
 *
 * The handle is injected by the daemon host, which owns the stores; these
 * tools contain no store access of their own, which is what lets the contract
 * be tested against a two-bot in-memory roster.
 */
import { type } from "@musepi/musepi-type";
import { BOT_PROFILE_NAME_MAX } from "../bots/look";
import type { AgentToolResult, CustomTool } from "../extensibility/custom-tools/types";
import createBotDescription from "../prompts/tools/create-bot.md" with { type: "text" };
import createGroupDescription from "../prompts/tools/create-group.md" with { type: "text" };
import listBotsDescription from "../prompts/tools/list-bots.md" with { type: "text" };
import postToGroupDescription from "../prompts/tools/post-to-group.md" with { type: "text" };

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
	archived?: boolean;
}

/** One group as `list_bots` reports it. */
export interface BotTeamGroup {
	id: string;
	name: string;
	memberIds: string[];
	memberNames: string[];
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
	/** Every bot and group on this machine, read fresh on each call. */
	roster(): { bots: BotTeamBot[]; groups: BotTeamGroup[] };
	/** Resolve a bot by id or unambiguous display name. */
	resolveBot(target: string): { botId: string; name: string } | { error: string };
	/** Resolve a group by id or unambiguous display name. */
	resolveGroup(target: string): { groupId: string; name: string; memberIds: string[] } | { error: string };
	/** Write one new identity (the id is minted by the host, collision-free). */
	createBot(input: {
		name: string;
		title?: string;
		description?: string;
		model?: string;
		preset?: string;
		workspace?: string;
		identity?: string;
		soul?: string;
		user?: string;
	}): { botId: string; name: string } | { error: string };
	/** Write one new room over already-resolved member ids. */
	createGroup(input: {
		name: string;
		memberIds: string[];
		bulletin?: string;
		responderKind?: "member" | "everyone" | "mentions" | "auto";
		responderBotId?: string;
	}): { groupId: string; name: string; memberIds: string[] } | { error: string };
	/** Post into a room as the sending bot and run the routed members' replies. */
	postToGroup(input: { groupId: string; fromBotId: string; text: string }): Promise<{
		spoke: Array<{ botId: string; text: string }>;
		failed: Array<{ botId: string; reason: string }>;
		skipped?: string;
	}>;
	/** Fired after a creation so the desktop lane refreshes without a poll. */
	onChanged?(): void;
}

function textResult(value: unknown): AgentToolResult<unknown, unknown> {
	return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

function refusal(handle: BotTeamHandle, verb: string): Record<string, unknown> {
	const main = handle.mainBot();
	return {
		ok: false,
		error: main
			? `only the main bot (${main.name}, id "${main.id}") can ${verb}; ask it with bot_message (mode "ask") and state exactly what to create`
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
			const { bots, groups } = handle.roster();
			return textResult({
				ok: true,
				self: sender,
				canCreate: handle.isMain(),
				bots: bots.map(bot => ({
					...bot,
					...(bot.id === sender ? { self: true } : {}),
				})),
				groups,
			});
		},
	};
}

const createBotSchema = type({
	name: type("string").describe("Display name for the new bot, 1–40 characters after trimming."),
	"title?": type("string").describe("Short role label, e.g. 画师 or Code reviewer."),
	"description?": type("string").describe(
		"One sentence saying what this bot is for; shown in the lane list and search.",
	),
	"identity?": type("string").describe("IDENTITY.md: who this bot is. Becomes part of its system prompt."),
	"soul?": type("string").describe("SOUL.md: how this bot behaves and what it should not do."),
	"user?": type("string").describe("USER.md: who this bot serves."),
	"model?": type("string").describe(
		"Optional provider/id model selector, optionally with a :level suffix. Leave unset to inherit.",
	),
	"preset?": type("string").describe("Optional agent preset id."),
	"workspace?": type("string").describe(
		"Optional absolute path of an existing folder. Leave unset for the bot's own folder.",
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
			const created = handle.createBot({
				name,
				...(params.title?.trim() ? { title: params.title.trim() } : {}),
				...(params.description?.trim() ? { description: params.description.trim() } : {}),
				...(params.model?.trim() ? { model: params.model.trim() } : {}),
				...(params.preset?.trim() ? { preset: params.preset.trim() } : {}),
				...(params.workspace?.trim() ? { workspace: params.workspace.trim() } : {}),
				...(params.identity ? { identity: params.identity } : {}),
				...(params.soul ? { soul: params.soul } : {}),
				...(params.user ? { user: params.user } : {}),
			});
			if ("error" in created) return textResult({ ok: false, error: created.error });
			handle.onChanged?.();
			return textResult({
				ok: true,
				bot: created,
				hint: "the bot exists but has not been spoken to yet; use bot_message to ask/tell/note it, or post_to_group once it shares a group with you",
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
			// The creator joins as the first member, DS Bot's admin rule without
			// the admin: a poster who is not a member cannot post_to_group, and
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
		async execute(_toolCallId: string, params: PostToGroupParams): Promise<AgentToolResult<unknown, unknown>> {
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
			const result = await handle.postToGroup({ groupId: group.groupId, fromBotId: sender, text: message });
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
