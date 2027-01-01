/**
 * What a bot session deliberately does without.
 *
 * A bot runs the standard harness — the same tools, presets and prompt
 * assembly as the workbench — minus a small set of tools whose meaning assumes
 * a *coding* session. This mirrors DS-Bot's documented bot preset, which keeps
 * `standard` and removes exactly the goal tool and delegation:
 *
 * - the goal tool: a bot does not run the workbench's persistent objective;
 * - delegation (`subagent`, `subagent_fork`): a subagent runs where
 *   the user cannot see or stop it and is cancelled when the conversation moves
 *   on, so its conclusion is lost. A bot that needs parallel work hands it to
 *   another bot.
 * - the workbench peer verbs (`send_message`, `list_agents`, `check_inbox`):
 *   they address subagents INSIDE this conversation, and a bot session spawns
 *   none (delegation is denied above), so the roster they report is empty by
 *   construction. Offering them made bots answer "no other agents" when asked
 *   about their team, because the tool named like discovery was describing a
 *   different set. The bot's peer surface is its own: `list_bots` discovery,
 *   `message_bot` private messages, `post_to_group` for rooms.
 *
 * `ask` is NOT on this list. The reference harness removes its own
 * `ask_user_question` only because bots get a different questionnaire tool in
 * its place (`ask_user`); MusePi has one question tool, and it already renders
 * the same card (options, multi-select, custom text). A bot asks its person
 * through that card like it does in the reference clients.
 *
 * The list is deliberately short. Anything not named here stays available in a
 * bot session: file tools, memory, knowledge, the question card, scheduled
 * tasks and the bot's own `manage_bot_profile` tool are the bot's working surface, not
 * workbench-only extras.
 *
 * Code mode (`resolveBotCodeMode`) is ONLY the call-shape tier (off /
 * hybrid / script / code-only: whether `run_code` is installed and which
 * tools stay direct — DS Bot evidence: bot-code-mode.js/code-mode.js gate
 * direct callability per tier and nothing else). It never lifts this
 * denylist or the advisor lock: in DS Bot the lane restrictions are
 * runtime refusals at the goal/task seams (tools.js GOAL_REFUSAL,
 * task-global masks), not a user-facing entitlement switch, and there is
 * no independent coding-surface toggle to mirror. The denylist below is
 * MusePi's own lane policy, applied unconditionally to every bot
 * session (bot chats offer no advisor either: a second voice in someone
 * else's conversation is cost without a control surface). Memory still
 * resolves to the identity-scoped store either way.
 */

import type { Settings } from "../config/settings";
import type { SettingPath } from "../config/settings-schema";
import {
	type BotCodeMode,
	type BotComputerLevel,
	type BotIdentity,
	type BotPermission,
	type BotWorkSurface,
	effectiveBotComputerLevel,
	effectiveBotWorkSurface,
	parseBotCodeMode,
} from "./store";

/**
 * Built-in tools a bot session never offers.
 *
 * Names are MusePi's own: `task` is the subagent spawner (its
 * `subagent`/`subagent_fork` counterpart). `goal` is hidden in ordinary sessions too;
 * denying it here keeps a bot from acquiring it through a preset or goal mode
 * that would otherwise force the tool back in.
 */
export const BOT_DENIED_TOOL_NAMES: readonly string[] = [
	"goal",
	"task",
	"run_workflow",
	"send_message",
	"list_agents",
	"check_inbox",
] as const;

/**
 * Tools a background helper (W514) never gets, on top of the bot-lane
 * denylist: it cannot start another helper or delegate/message bots, and it
 * cannot edit the bot's identity/profile. Bot-profile tools are also not
 * injected into a helper session at all; this list is the settings-layer
 * backstop so the same rule holds even if a preset names one.
 */
export const BOT_HELPER_DENIED_TOOL_NAMES: readonly string[] = [
	"run_subagent",
	"delegate_bot",
	"message_bot",
	"manage_bot_profile",
	"update_bot",
	"create_bot",
	"delete_bot",
	"create_group",
	"update_group",
	"delete_group",
	"leave_group",
	"post_to_group",
] as const;

/** Session settings a hidden helper runs under: the bot lane plus recursion and
 *  identity denials on top of the inherited denylist. */
export function botHelperLaneSettings(inherited: Pick<Settings, "get">): Array<[SettingPath, unknown]> {
	const denied = inherited.get("tools.disabled");
	const disabled = new Set<string>(Array.isArray(denied) ? (denied as string[]) : []);
	for (const name of BOT_DENIED_TOOL_NAMES) disabled.add(name);
	for (const name of BOT_HELPER_DENIED_TOOL_NAMES) disabled.add(name);
	return [["tools.disabled", [...disabled]]];
}

/**
 * Settings one bot session runs under, derived from the settings it inherits.
 *
 * Only values that must differ for a bot are returned; everything else keeps
 * whatever the person configured, so a bot stays on their model defaults,
 * approval mode and tool switches. Each key is a *session* override (the caller
 * applies it to a per-session clone, never to the shared cache), which is why
 * this is a function of the inherited settings rather than a constant.
 *
 * - `tools.disabled` gains {@link BOT_DENIED_TOOL_NAMES}, unioned with whatever
 *   the person already denies so their own denylist is never replaced.
 * - `advisor.enabled` is forced off. An advisor exists to review a coding run;
 *   in a bot conversation it would speak a second voice into someone else's
 *   chat, and the lane offers no control to turn it off.
 * - `memory.backend` is forced to `musemem`: bot-lane memory is the
 *   identity-scoped file store (auditable, portable, human-editable), and
 *   the selectable backends (hindsight/mnemopi/…) are workbench options.
 *   A global backend choice therefore never leaks into bot sessions —
 *   the separation is by lane, not a default that an explicit setting
 *   silently overrides.
 * - `autolearn.enabled`, `memory.idleEnqueueEnabled` and
 *   `compaction.idleEnabled` turn on so memory is followed up after a
 *   turn, tidied while the bot is idle, and the bot's context compacts
 *   while it is quiet — the bot-lane equivalents of the reference
 *   implementation's always-on steward. A global `compaction.enabled:
 *   false` still wins over the idle arm (its own gate checks both).
 */
/**
 * Whether a bot session runs in code mode (DS-Bot parity). Priority:
 * identity pin > the session preset template's `bots.codeMode` setting >
 * the global `bots.codeMode` default ("off" when unset everywhere).
 * `presetSettings` is the already-resolved ModeDefinition's settings
 * fragment (the same object createAgentSession merges into the session
 * settings), so a template like `ptc` can pin code-only for every session
 * it mounts without touching the identity or the global default. Returns
 * the CALL-SHAPE tier only (W347/W349): it never lifts the lane denylist
 * or the advisor lock — those are unconditional lane policy (see header).
 * Legacy boolean values (identity files, settings or template fragments
 * written before the enum) parse through the same migration rule as the
 * store (`true` → hybrid, `false` → off).
 */
export function resolveBotCodeMode(
	identity: Pick<BotIdentity, "codeMode">,
	inherited: Pick<Settings, "get">,
	presetSettings?: Readonly<Record<string, unknown>>,
): BotCodeMode {
	return (
		parseBotCodeMode(identity.codeMode) ??
		parseBotCodeMode(presetSettings?.["bots.codeMode"]) ??
		parseBotCodeMode(inherited.get("bots.codeMode")) ??
		"off"
	);
}

export function botLaneSettings(inherited: Pick<Settings, "get">): Array<[SettingPath, unknown]> {
	// Unconditional lane policy (W349): no tier or entitlement lifts it.
	const denied = inherited.get("tools.disabled");
	const disabled = new Set<string>(Array.isArray(denied) ? (denied as string[]) : []);
	for (const name of BOT_DENIED_TOOL_NAMES) disabled.add(name);
	const overrides: Array<[SettingPath, unknown]> = [
		["tools.disabled", [...disabled]],
		["advisor.enabled", false],
		...laneMemorySettings(),
	];
	return overrides;
}

/** Memory/compaction overrides every identity-owned session (bot or room)
 *  runs under, regardless of the workbench's backend choice. */
export function laneMemorySettings(): Array<[SettingPath, unknown]> {
	return [
		["memory.backend", "musemem"],
		["autolearn.enabled", true],
		["memory.idleEnqueueEnabled", true],
		["compaction.idleEnabled", true],
	];
}

/**
 * 一个 bot 自己选定的权限档位折算成会话设置。
 *
 * 为什么在会话层生效而不是每次审批时去查 bot.json：审批在工具包装器里
 * 同步判定，那里没有 bot 存储；而一个会话属于哪个 bot 在创建时就定了，
 * 不会中途变。把档位折算成 `tools.approvalMode` 的会话覆盖，包装器读的
 * 就是同一份设置，不需要知道"bot"这个概念。
 *
 * 缺席时默认 `review`：bot 是长驻无人值守身份，未设权限不该继承全局
 * `yolo` 裸奔——与 ds-bot 本地 agent 的兜底（catalog 默认 preset，即
 * workspace-write 沙箱）在语义上对齐。显式 `--auto-approve` 仍在解析层
 * 压过会话覆盖，工作台会话不受此默认值影响。
 */
export function botPermissionSettings(permission: BotPermission | undefined): Array<[SettingPath, unknown]> {
	return [["tools.approvalMode", permission ?? "review"]];
}

/**
 * 一个 bot 的电脑操控档位折算成会话设置，口径同 {@link botPermissionSettings}：
 * 会话创建时定档，执行层（computer worker）只读设置、从不查身份库。
 *
 * 缺席按 background（dsbot 缺省）——这条只在 bot 自己的会话里被调用：
 * workbench 与群会话从不 append 本折算，`computer.level` 设置在普通会话里
 * 恒缺席，执行层按"未设 = 不设限"处理。全局 `computer.enabled` 关闭时工具
 * 根本不出现，本档在最外层短路、任何 pin 都绕不过去。
 */
export function botComputerLevelSettings(identity: Pick<BotIdentity, "computer">): Array<[SettingPath, unknown]> {
	const level: BotComputerLevel = effectiveBotComputerLevel(identity);
	return [["computer.level", level]];
}

/**
 * Per-bot execution surface ("Works on") folded into the bot session's settings
 * clone. Orthogonal to daemon host placement ("Lives on" / `activeTargetId`).
 * Workbench and group sessions never set `session.workSurface`.
 */
export function botWorkSurfaceSettings(identity: Pick<BotIdentity, "workSurface">): Array<[SettingPath, unknown]> {
	const surface: BotWorkSurface = effectiveBotWorkSurface(identity);
	return [["session.workSurface", surface]];
}

/**
 * Whether one bot may reach another at all.
 *
 * Privacy answers a bot-to-bot question only: a private bot is invisible in
 * other bots' rosters and unreachable by their messages, delegations and
 * group routing. Three viewers are exempt because they are not "other bots"
 * in the relevant sense: the bot itself, the main bot (the lane's accountable
 * head — it brokers creation for the team, so it must be able to reach
 * everyone), and the person, who never passes through this check.
 */
export function canBotReachBot(
	target: Pick<BotIdentity, "id" | "private">,
	viewer: Pick<BotIdentity, "id" | "main">,
): boolean {
	if (target.private !== true) return true;
	return viewer.id === target.id || viewer.main === true;
}
