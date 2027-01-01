export const BUILTIN_TOOL_NAMES = [
	"read",
	"bash",
	"edit",
	"ast_grep",
	"ast_edit",
	"ask",
	"debug",
	"eval",
	"run_code",
	"wait_for_script",
	"github",
	"glob",
	"grep",
	"lsp",
	"inspect_image",
	"browser",
	"computer",
	"computer_handoff",
	"browser_handoff",
	"checkpoint",
	"rewind",
	"security_scan",
	"task",
	"list_workflows",
	"run_workflow",
	"process",
	"send_message",
	"list_agents",
	"check_inbox",
	"job_list",
	"job_kill",
	"job_output",
	"terminal_open",
	"terminal_send",
	"terminal_read",
	"terminal_list",
	"terminal_close",
	"terminal_signal",
	"user_terminal_list",
	"user_terminal_read",
	"todo",
	"knowledge",
	"library",
	"notify_user",
	"present",
	"office_render",
	"office_convert",
	"office_recalculate",
	"request_card",
	"request_contact",
	"request_login",
	"request_one_time_code",
	"request_secret",
	"list_secrets",
	"secret_request",
	"connector_catalog",
	"client_introspect",
	"settings",
	"web_search",
	"write",
	"memory_edit",
	"retain",
	"recall",
	"reflect",
	"learn",
	"manage_skill",
	"mail_list",
	"mail_search",
	"mail_read",
	"mail_draft",
	"mail_send",
	"mail_connect",
] as const;

export type BuiltinToolName = (typeof BUILTIN_TOOL_NAMES)[number];

/**
 * First-party tools that ship in bundled plugins rather than the built-in
 * factory table, but stay part of the built-in vocabulary: shell completion,
 * advisor config validation and docs coverage must still know their names.
 *
 * `widget` moved to the `musepi-visuals` plugin (registered and gated there);
 * it is deliberately NOT a key of `BUILTIN_TOOLS`.
 */
export const PLUGIN_TOOL_NAMES = ["widget", "board", "run_subagent"] as const;

/**
 * Bot-lane tools, injected into a bot's own session by the daemon host rather
 * than the built-in factory table. They are part of the nameable vocabulary
 * (a preset or `--tools` list may name them; outside a bot session they simply
 * never register), so the vocabulary must know them even though no factory
 * builds them.
 */
export const BOT_TOOL_NAMES = [
	"manage_bot_profile",
	"message_bot",
	"react",
	"list_bots",
	"create_bot",
	"create_group",
	"update_group",
	"delete_bot",
	"delete_group",
	"leave_group",
	"list_bot_templates",
	"post_to_group",
	"list_bot_models",
	"bot_history",
	"update_bot",
	"delegate_bot",
	"check_work",
	"cancel_work",
	"ask_delegator",
] as const;

/** Every tool name a user may name in `--tools`, an advisor config or a preset. */
export const KNOWN_BUILTIN_TOOL_NAMES = [...BUILTIN_TOOL_NAMES, ...PLUGIN_TOOL_NAMES, ...BOT_TOOL_NAMES] as const;

export const HIDDEN_TOOL_NAMES = ["yield", "goal", "think"] as const;

export type HiddenToolName = (typeof HIDDEN_TOOL_NAMES)[number];

const LEGACY_BUILTIN_TOOL_NAME_ALIASES: ReadonlyMap<string, BuiltinToolName> = new Map([
	["search", "grep"],
	["find", "glob"],
]);

/** Return the canonical tool name for current and legacy built-in tool IDs. */
export function normalizeToolName(name: string): string {
	const normalized = name.toLowerCase();
	return LEGACY_BUILTIN_TOOL_NAME_ALIASES.get(normalized) ?? normalized;
}

/** Normalize and deduplicate tool names while preserving first-seen order. */
export function normalizeToolNames(names: Iterable<string>): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const name of names) {
		const normalized = normalizeToolName(name);
		if (seen.has(normalized)) continue;
		seen.add(normalized);
		out.push(normalized);
	}
	return out;
}

/** MCP tool names carry the `mcp__<server>_<tool>` prefix minted by `createMCPToolName`. */
export function isMCPToolName(name: string): boolean {
	return name.startsWith("mcp__");
}
