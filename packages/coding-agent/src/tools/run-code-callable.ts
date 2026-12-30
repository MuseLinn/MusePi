/**
 * Code-mode call-shape rules shared by the `run_code` tool, the eval bridge and
 * session tool assembly.
 *
 * Kept as a leaf module (types + bridge names only) so the JS bridge can import
 * the same predicate the declared signatures use without pulling in the tool
 * barrel.
 */

import type { BotCodeMode } from "../bots/store";
import { EVAL_INTERNAL_BRIDGE_NAMES } from "../eval/bridge-names";
import { isMCPToolName } from "./builtin-names";

/**
 * Tools callable from inside a `run_code` script in hybrid/script tiers (the
 * DS-Bot PROGRAM_TOOLS set, in MusePi names — `edit` presents on the wire as
 * `apply_patch` in patch mode, so both spellings are listed; the bridge
 * resolves by the name the script used). `mcp__*` tools pass alongside these.
 */
export const RUN_CODE_TOOL_ALLOWLIST: readonly string[] = [
	"bash",
	"pwsh",
	"read",
	"read_image",
	"write",
	"edit",
	"apply_patch",
	"glob",
	"grep",
	"working_directory",
	"web_fetch",
	"web_search",
];

export const RUN_CODE_ALLOWLIST_SET: ReadonlySet<string> = new Set(RUN_CODE_TOOL_ALLOWLIST);

/**
 * Ephemeral Orchestrator phase-control tools (leaf constants so `run-code-callable`
 * can exempt them without importing the tool barrel).
 */
export const ORCHESTRATOR_HANDOFF_TOOL_NAME = "orchestrator_handoff";
export const ORCHESTRATOR_REPLAN_TOOL_NAME = "orchestrator_replan";
export const CODE_ONLY_DIRECT_CONTROL_TOOLS: readonly string[] = [
	"run_code",
	"wait_for_script",
	ORCHESTRATOR_HANDOFF_TOOL_NAME,
	ORCHESTRATOR_REPLAN_TOOL_NAME,
];
export const CODE_ONLY_DIRECT_CONTROL_TOOL_SET: ReadonlySet<string> = new Set(CODE_ONLY_DIRECT_CONTROL_TOOLS);

/**
 * Whether `name` passes the run_code bridge's name gate for `mode`. Registry
 * lookup and the enabled-tool check happen separately.
 * - off: nothing is callable (the channel is not assembled).
 * - hybrid/script: the program-tools allowlist plus any `mcp__*` tool.
 * - code-only: every session tool except the eval-internal bridges.
 * `run_code`, `wait_for_script`, and Orchestrator phase-control tools are
 * direct-only and never callable from inside scripts.
 */
export function isRunCodeToolNameAllowed(name: string, mode: BotCodeMode | undefined): boolean {
	if (!mode || mode === "off") return false;
	if (CODE_ONLY_DIRECT_CONTROL_TOOL_SET.has(name)) return false;
	if (mode === "code-only") return !EVAL_INTERNAL_BRIDGE_NAMES.has(name);
	return RUN_CODE_ALLOWLIST_SET.has(name) || isMCPToolName(name);
}

/**
 * Tool names callable from a script in `mode`, drawn from the session's
 * enabled tool set. Keeps input order for callers that want selection order;
 * callers presenting signatures sort deterministically themselves.
 */
export function callableRunCodeToolNames(enabledToolNames: Iterable<string>, mode: BotCodeMode | undefined): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const name of enabledToolNames) {
		if (seen.has(name)) continue;
		if (!isRunCodeToolNameAllowed(name, mode)) continue;
		seen.add(name);
		out.push(name);
	}
	return out;
}

/**
 * The direct (model-facing) tool set for a code-mode tier — the single
 * source of the assembly split, applied by session/session-tools.ts:
 * - off/hybrid: untouched (hybrid = direct + script side by side).
 * - script: program tools leave the direct set; they remain callable
 *   inside run_code scripts, everything else stays direct.
 * - code-only: run_code (plus wait_for_script and active Orchestrator
 *   phase-control tools when present) stays direct.
 * `apply_patch` is edit's wire alias, never a registry name, so it never
 * appears in `allNames`; removing `edit` covers it.
 */
export function directToolNamesForMode(allNames: readonly string[], mode: BotCodeMode): string[] {
	if (mode === "code-only") {
		return allNames.filter(name => CODE_ONLY_DIRECT_CONTROL_TOOL_SET.has(name));
	}
	if (mode === "script") return allNames.filter(name => !RUN_CODE_ALLOWLIST_SET.has(name));
	return [...allNames];
}
