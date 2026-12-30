/**
 * TUI renderers for built-in tools.
 *
 * These provide rich visualization for tool calls and results in the TUI.
 */
import type { Component } from "@musepi/pi-tui";
import { editToolRenderer } from "../edit/renderer";
import type { RenderResultOptions } from "../extensibility/custom-tools/types";
import { goalToolRenderer } from "../goals/tools/goal-tool";
import { lspToolRenderer } from "../lsp/render";
import type { Theme } from "../render/theme/theme";
import { taskToolRenderer } from "../task/renderer";
import { webSearchToolRenderer } from "../web/search/render";
import { askToolRenderer } from "./ask";
import { astEditToolRenderer } from "./ast-edit";
import { astGrepToolRenderer } from "./ast-grep";
import { bashToolRenderer } from "./bash";
import { createBotTeamToolRenderer } from "./bot-team";
import { browserToolRenderer } from "./browser/render";
import { computerToolRenderer } from "./computer-renderer";
import {
	checkInboxToolRenderer,
	jobKillToolRenderer,
	jobListToolRenderer,
	jobOutputToolRenderer,
	listAgentsToolRenderer,
	processToolRenderer,
	sendMessageToolRenderer,
} from "./coordination";
import { debugToolRenderer } from "./debug";
import { evalToolRenderer } from "./eval-render";
import { githubToolRenderer } from "./gh-renderer";
import { globToolRenderer } from "./glob";
import { grepToolRenderer } from "./grep";
import { inspectImageToolRenderer } from "./inspect-image-renderer";
import { recallToolRenderer, reflectToolRenderer, retainToolRenderer } from "./memory-render";
import { orchestratorToolRenderer } from "./orchestrator";
import { readToolRenderer } from "./read";
import { resolveRenderer } from "./resolve";
import { runCodeToolRenderer, setRunCodeRendererLookup } from "./run-code-render";
import { thinkToolRenderer } from "./think";
import { todoToolRenderer } from "./todo";
import { createVibeToolRenderer } from "./vibe";
import { waitForScriptToolRenderer } from "./wait-for-script-render";
import { writeToolRenderer } from "./write";
import { setXdevRendererLookup } from "./xdev";

/**
 * Per-renderer opt-in for a full viewport replay when the first result
 * replaces a painted pending-call render. A predicate receives the painted
 * call args and render options so the repaint stays scoped to the pending
 * shapes that actually re-anchor (an over-eager replay wipes native
 * scrollback on direct terminals).
 */
export type FirstResultViewportRepaint = boolean | ((args: unknown, options: RenderResultOptions) => boolean);

/** Semantic activity text consumed by the transcript's generic compact card. */
export interface ToolActivitySummary {
	label: string;
	detail?: string;
}

/** Live execution fields that are safe for compact transcript presentation. */
export interface ToolActivityContext {
	readonly expanded: boolean;
	readonly isPartial: boolean;
	readonly spinnerFrame?: number;
	/** Tool-specific render context (same shape `renderCall` receives), when available. */
	readonly renderContext?: Record<string, unknown>;
}

export type ToolRenderer = {
	renderCall: (args: unknown, options: RenderResultOptions, theme: Theme) => Component;
	renderResult: (
		result: { content: Array<{ type: string; text?: string }>; details?: unknown; isError?: boolean },
		options: RenderResultOptions & { renderContext?: Record<string, unknown> },
		theme: Theme,
		args?: unknown,
	) => Component;
	mergeCallAndResult?: boolean;
	/** Describes current activity without coupling a renderer to terminal layout. */
	activitySummary?: (args: unknown, context: ToolActivityContext) => ToolActivitySummary;
	/** Render without background box, inline in the response flow */
	inline?: boolean;
	/**
	 * Whether the renderer's pending-call path visibly consumes
	 * `options.spinnerFrame`. Used to avoid scheduling repaint ticks for live
	 * partial calls whose bytes cannot change between spinner frames.
	 */
	animatedPendingPreview?: boolean | ((args: unknown) => boolean);
	/**
	 * Whether the renderer's partial-result path visibly consumes
	 * `options.spinnerFrame`.
	 */
	animatedPartialResult?: boolean | ((args: unknown) => boolean);
	/**
	 * Whether replacing a pending call render with the first result requires a
	 * full viewport repaint. Use for merged renderers whose pending rows can be
	 * re-anchored instead of preserved by the result render.
	 */
	forceFirstResultViewportRepaint?: FirstResultViewportRepaint;
	/**
	 * Whether settling a provisional partial result into the final render requires
	 * a full viewport repaint. Use when the result renderer changes chrome or
	 * frame topology at `options.isPartial: true -> false`.
	 */
	forceResultViewportRepaintOnSettle?: boolean;
};

export const toolRenderers: Record<string, ToolRenderer> = {
	ask: askToolRenderer as ToolRenderer,
	ast_grep: astGrepToolRenderer as ToolRenderer,
	ast_edit: astEditToolRenderer as ToolRenderer,
	bash: bashToolRenderer as ToolRenderer,
	browser: browserToolRenderer as ToolRenderer,
	computer: computerToolRenderer as ToolRenderer,
	debug: debugToolRenderer as ToolRenderer,
	eval: evalToolRenderer as ToolRenderer,
	run_code: runCodeToolRenderer as ToolRenderer,
	wait_for_script: waitForScriptToolRenderer as ToolRenderer,
	edit: editToolRenderer as ToolRenderer,
	apply_patch: editToolRenderer as ToolRenderer,
	glob: globToolRenderer as ToolRenderer,
	grep: grepToolRenderer as ToolRenderer,
	lsp: lspToolRenderer as ToolRenderer,
	inspect_image: inspectImageToolRenderer as ToolRenderer,
	// Lazy getters: these renderers live in a module whose deps (messaging →
	// persisted-agents → vibe/runtime → task/executor → sdk) close an import
	// cycle back here, so reading them at init time hits the temporal dead zone.
	get process(): ToolRenderer {
		return processToolRenderer as ToolRenderer;
	},
	get send_message(): ToolRenderer {
		return sendMessageToolRenderer as ToolRenderer;
	},
	get list_agents(): ToolRenderer {
		return listAgentsToolRenderer as ToolRenderer;
	},
	get check_inbox(): ToolRenderer {
		return checkInboxToolRenderer as ToolRenderer;
	},
	// `job_list`/`job_kill` are the job half of the coordination surface. They
	// reuse the job frame, and stay lazy for the same import-cycle reason.
	get job_list(): ToolRenderer {
		return jobListToolRenderer as ToolRenderer;
	},
	get job_kill(): ToolRenderer {
		return jobKillToolRenderer as ToolRenderer;
	},
	get job_output(): ToolRenderer {
		return jobOutputToolRenderer as ToolRenderer;
	},
	read: readToolRenderer as ToolRenderer,
	// Keyed by xd:// resolution-device names: the write dispatch delegates here
	// by dispatch tool, and historical `resolve` tool transcripts still render
	// through the `resolve` entry. Both devices carry the same ResolveDetails.
	resolve: resolveRenderer as ToolRenderer,
	reject: resolveRenderer as ToolRenderer,
	retain: retainToolRenderer as ToolRenderer,
	recall: recallToolRenderer as ToolRenderer,
	reflect: reflectToolRenderer as ToolRenderer,
	// Lazy getter: `taskToolRenderer` lives in a module that closes an import
	// cycle back here (task/renderer → task/render → … → tools/renderers), so
	// reading it at init order-dependently hits its temporal dead zone. Deferring
	// the read to first access (render time) sidesteps the cycle entirely.
	get task(): ToolRenderer {
		return taskToolRenderer as ToolRenderer;
	},
	think: thinkToolRenderer as ToolRenderer,
	todo: todoToolRenderer as ToolRenderer,
	github: githubToolRenderer as ToolRenderer,
	goal: goalToolRenderer as ToolRenderer,
	orchestrator_handoff: orchestratorToolRenderer as ToolRenderer,
	orchestrator_replan: orchestratorToolRenderer as ToolRenderer,
	web_search: webSearchToolRenderer as ToolRenderer,
	vibe_spawn: createVibeToolRenderer("spawn") as ToolRenderer,
	vibe_send: createVibeToolRenderer("send") as ToolRenderer,
	vibe_wait: createVibeToolRenderer("wait") as ToolRenderer,
	vibe_kill: createVibeToolRenderer("kill") as ToolRenderer,
	vibe_list: createVibeToolRenderer("list") as ToolRenderer,
	write: writeToolRenderer as ToolRenderer,
	// The bot team's verbs: one factory closes over the kind, same shaping as
	// the GUI cards (target in the title, parsed result lines in the body).
	manage_bot_profile: createBotTeamToolRenderer("manage_bot_profile") as ToolRenderer,
	message_bot: createBotTeamToolRenderer("message_bot") as ToolRenderer,
	list_bots: createBotTeamToolRenderer("list_bots") as ToolRenderer,
	create_bot: createBotTeamToolRenderer("create_bot") as ToolRenderer,
	create_group: createBotTeamToolRenderer("create_group") as ToolRenderer,
	update_group: createBotTeamToolRenderer("update_group") as ToolRenderer,
	delete_bot: createBotTeamToolRenderer("delete_bot") as ToolRenderer,
	delete_group: createBotTeamToolRenderer("delete_group") as ToolRenderer,
	leave_group: createBotTeamToolRenderer("leave_group") as ToolRenderer,
	list_bot_templates: createBotTeamToolRenderer("list_bot_templates") as ToolRenderer,
	post_to_group: createBotTeamToolRenderer("post_to_group") as ToolRenderer,
	list_bot_models: createBotTeamToolRenderer("list_bot_models") as ToolRenderer,
	update_bot: createBotTeamToolRenderer("update_bot") as ToolRenderer,
	delegate_bot: createBotTeamToolRenderer("delegate_bot") as ToolRenderer,
	check_work: createBotTeamToolRenderer("check_work") as ToolRenderer,
	cancel_work: createBotTeamToolRenderer("cancel_work") as ToolRenderer,
	ask_delegator: createBotTeamToolRenderer("ask_delegator") as ToolRenderer,
};

// Wire the xd:// render delegation. Injected (instead of the xdev module
// importing this module) to avoid the renderers → tool modules → sdk →
// tools/index → xdev import cycle.
setXdevRendererLookup(name => toolRenderers[name]);
setRunCodeRendererLookup(name => toolRenderers[name]);
