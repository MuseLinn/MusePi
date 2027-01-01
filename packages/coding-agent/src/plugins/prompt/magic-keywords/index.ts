/**
 * First-party magic keywords as a plugin package.
 *
 * This is the built-in keyword trio (ultrathink / orchestrate / workflowz) in
 * its plugin form: the same notices, the same gradients, the same prose
 * boundaries — `src/modes/ultrathink.ts` and friends remain the
 * implementations, and this package only DECLARES them. Declaring rather than
 * re-implementing is deliberate: the compiled-in modules are unit-tested, carry
 * the gradient machinery, and render template notices with host context that a
 * bare `registerMagicKeyword` string cannot express (orchestrate needs the
 * active tool list, workflow the task batch setting).
 *
 * What the declaration changes is visibility and control: the three keywords
 * appear here as a package the plugin system owns — listed, versioned, and
 * toggleable through the same `magicKeywords.<name>` settings keys as before.
 * Nothing about their runtime behavior changes; their settings defaults live in
 * the settings schema and are untouched.
 *
 * The package also owns consumption: AgentSession builds notices through the
 * registry, and the editor paints only registered highlighters. Disabling or
 * unloading the package removes both effects; there is no static fallback.
 */
import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import { renderOrchestrateNotice } from "@musepi/pi-coding-agent/modes/orchestrate";
import { ULTRATHINK_NOTICE } from "@musepi/pi-coding-agent/modes/ultrathink";
import { renderWorkflowNotice } from "@musepi/pi-coding-agent/modes/workflow";

/** Plugin identity in the cordis runtime and the extension center. */
export const name = "musepi-magic-keywords";

/**
 * Declared, because the entry declares the cordis shape: a module that exports
 * `apply` is how a plugin states its identity, and that is what this is. It
 * requires nothing from the host (`inject` empty) and publishes nothing others
 * can consume (`provide` empty) — its whole effect is `registerMagicKeyword`
 * calls on the API it is handed.
 */
export const inject = ["tools", "magicKeywords"] as const;
export const provide = [] as const;

/**
 * Cordis entry point.
 *
 * The same registrations as {@link magicKeywords}, reached through the shape the
 * plugin system is built around. Kept as a thin wrapper rather than folding the
 * two together: the default export is still what the compiled-in loader calls
 * for the built-in keyword package, and turning it into a second copy of the
 * registration list is exactly the two-implementations drift this codebase
 * treats as a bug.
 */
export function apply(ctx: PluginAPI): void {
	magicKeywords(ctx);
}

function magicKeywords(ctx: PluginAPI): void {
	// ultrathink: full-spectrum rainbow (hue 0..330), matches the compiled-in
	// highlighter's sweep exactly.
	ctx.magicKeywords.register({
		name: "ultrathink",
		description: "Let standalone ultrathink request maximum automatic thinking and append its hidden notice",
		notice: ULTRATHINK_NOTICE,
		noticeType: "ultrathink-notice",
		highlight: { from: 0, to: 330 },
	});

	// orchestrate: cool teal→violet (hue 150..280). Its notice is a template
	// rendered per submission against the active tool list, and it DECLINES
	// when the task tool is absent — a notice demanding subagent dispatch would
	// ask for a capability the session does not have.
	ctx.magicKeywords.register({
		name: "orchestrate",
		description: "Let standalone orchestrate append its hidden multi-agent orchestration notice",
		notice: renderOrchestrateNotice({ tools: [] }),
		noticeType: "orchestrate-notice",
		renderNotice: ctx => (ctx.tools.includes("task") ? renderOrchestrateNotice({ tools: ctx.tools }) : undefined),
		highlight: { from: 150, to: 280 },
	});

	// workflowz: warm amber→green (hue 30..150). Merged alias for /run-workflow:
	// keeps the standalone keyword "workflowz" working (the extra z avoids
	// colliding with ordinary prose about workflows) while routing to both
	// project Dynamic Workflows (`list_workflows` / `run_workflow`) and ad-hoc
	// `eval` fan-out workflows.
	ctx.magicKeywords.register({
		name: "workflow",
		trigger: "workflowz",
		description: "Let standalone workflowz trigger the /run-workflow dynamic & eval workflow notice",
		notice: renderWorkflowNotice({ taskBatch: true }),
		noticeType: "workflow-notice",
		renderNotice: ctx =>
			ctx.tools.includes("run_workflow") || (ctx.tools.includes("task") && ctx.tools.includes("eval"))
				? renderWorkflowNotice({ taskBatch: ctx.taskBatch, scoutAvailable: ctx.scoutAvailable })
				: undefined,
		highlight: { from: 30, to: 150 },
	});

	ctx.logger.info("[magic-keywords] first-party keyword package loaded (3 keywords)");
}
