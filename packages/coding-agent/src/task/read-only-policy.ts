import { COORDINATION_READ_TOOL_NAMES } from "../tools/coordination/names";
import type { AgentDefinition } from "./types";

// Built-in tools whose approval tier is "read" (see tool classes' `approval`).
// An agent is read-only iff its declared tools are a non-empty subset of this set.
// Fail-safe: any unknown tool makes the agent not read-only.
//
// The coordination surface is listed by its read-tier members only. It used to be one
// the merged tool, which was `read` or `exec` depending on the op — so listing it let a
// "read-only" agent call `hub start`. `process` and `job_kill` are exec and stay out.
export const READ_ONLY_TOOL_NAMES: ReadonlySet<string> = new Set([
	"read",
	"grep",
	"glob",
	"web_search",
	"ast_grep",
	"yield",
	...COORDINATION_READ_TOOL_NAMES,
	"ask",
	"todo",
	"recall",
	"reflect",
	"retain",
	"memory_edit",
	"inspect_image",
	"checkpoint",
	"rewind",
]);

export function isReadOnlyAgent(agent: AgentDefinition): boolean {
	return !!agent.tools?.length && agent.tools.every(tool => READ_ONLY_TOOL_NAMES.has(tool));
}
