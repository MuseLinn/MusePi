/**
 * Synthetic eval bridge names, one per host-side helper.
 *
 * Leaf module on purpose: the names are plain protocol strings, and the
 * bridge modules that implement the helpers sit in import cycles with the
 * JS tool bridge that dispatches to them. Keeping the names import-free
 * lets the dispatcher's internal-name set build at module init from every
 * entry order — building it over cyclically imported bindings reads them
 * before initialization (TDZ) from entry points that reach the dispatcher
 * through a bridge module first.
 */

/** Synthetic bridge name reserved for the `agent()` helper across both runtimes. */
export const EVAL_AGENT_BRIDGE_NAME = "__agent__";

/** Synthetic bridge name reserved for the `completion()` helper across both runtimes. */
export const EVAL_COMPLETION_BRIDGE_NAME = "__completion__";

/** Synthetic bridge name reserved for the `budget` helper across both runtimes. */
export const EVAL_BUDGET_BRIDGE_NAME = "__budget__";

/** Synthetic bridge name reserved for the parallel-pool ceiling across both runtimes. */
export const EVAL_CONCURRENCY_BRIDGE_NAME = "__concurrency__";

/**
 * Eval-internal bridge names: script machinery, never session tools. The
 * code-only channel still refuses these (a session tool they spawn, like
 * `task`, is reachable by its real name), and the run_code signature
 * declaration never lists them.
 */
export const EVAL_INTERNAL_BRIDGE_NAMES: ReadonlySet<string> = new Set([
	EVAL_COMPLETION_BRIDGE_NAME,
	EVAL_AGENT_BRIDGE_NAME,
	EVAL_BUDGET_BRIDGE_NAME,
	EVAL_CONCURRENCY_BRIDGE_NAME,
]);
