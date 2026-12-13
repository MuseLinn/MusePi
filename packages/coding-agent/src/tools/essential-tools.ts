/**
 * Canonical set of built-in tools that must stay top-level.
 *
 * These are the coding essentials the model always needs directly in its
 * callable schema. `read`/`write` are additionally the `xd://` transport
 * (`read xd://` lists devices, `write xd://<tool>` executes them), so demoting
 * them under xdev makes every mounted device unreachable.
 *
 * Adapter boundaries (extension `registerTool`, SDK custom tools, RPC host
 * tools) default an omitted `loadMode` to `"discoverable"`. A UI-only
 * re-register of a built-in — e.g. wrapping `read`/`write`/`bash`/`edit`/`glob`
 * to customize rendering — would then silently demote it to `discoverable` and,
 * with `tools.xdev` on, unmount it from the top-level schema (issue #5764).
 * {@link defaultLoadModeForToolName} pins these names to `"essential"` when the
 * definition omits `loadMode`, so re-registering a built-in never demotes it.
 */
import type { ToolLoadMode } from "@musepi/pi-agent-core";

/**
 * Built-in tool names whose classes declare `loadMode = "essential"`. Kept in
 * sync with the tool classes by `essential-tools.test.ts` (drift guard).
 */
export const ESSENTIAL_BUILTIN_TOOL_NAMES: Record<string, true> = {
	read: true,
	write: true,
	bash: true,
	edit: true,
	glob: true,
	// `grep` is the file-layer retrieval primitive. Leaving it discoverable (and
	// relying on XDEV_KEEP_TOP_LEVEL to keep it callable) is not enough: models
	// that pick tools from the schema treat a top-level-but-discoverable tool as
	// second-class and route data exploration into `eval` instead, missing facts
	// that only exist as raw text in the source file (issue #22).
	grep: true,
	computer: true,
	eval: true,
	task: true,
	// The hub tool split into process + the peer verbs; all four classes
	// declare loadMode "essential".
	process: true,
	send_message: true,
	list_agents: true,
	check_inbox: true,
	learn: true,
	manage_skill: true,
	present: true,
	workflow: true,
	office_render: true,
	office_convert: true,
	office_recalculate: true,
};

/**
 * Resolve a tool's presentation mode at an adapter boundary. An explicit
 * `declared` mode always wins. When omitted, known essential built-in names
 * default to `"essential"` (so a re-register never demotes them); everything
 * else defaults to `"discoverable"`.
 */
export function defaultLoadModeForToolName(name: string, declared?: ToolLoadMode): ToolLoadMode {
	if (declared) return declared;
	return name in ESSENTIAL_BUILTIN_TOOL_NAMES ? "essential" : "discoverable";
}
