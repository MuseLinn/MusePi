/**
 * `systemPrompt` as a Cordis service — dsh's name and granularity for this seam.
 *
 * dsh registers it as a plugin row (`- id: system-prompt` /
 * `name: '@deepseek-ai/dsh-system-prompt'`) and exposes `section()`, `context()` and
 * `getSectionOrder()` on `ctx.systemPrompt`. MusePi's façade called the same capability
 * `prompts.register` and `promptHost`; those names are what is being retired.
 *
 * Two things a prompt contribution can be:
 *
 * - `section()` — a static block on the plugin record. Nothing renders at registration time;
 *   the prompt is assembled later from every mounted plugin's sections.
 * - `host` — the live session's prompt host, scoped to this plugin. This is what a
 *   tool-gated section needs, because what renders depends on the session's active tools.
 *
 * The session resolves through `currentSessionScope()`, the same mechanism the façade used:
 * prompt contributions register when the agent exists, which is what lets one plugin instance
 * serve several sessions.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import { type PromptHostSurface, scopePromptHostToOwner } from "../../../prompts/host";
import { currentSessionScope } from "../../extensions/session-dispatch";
import type { ExtensionPromptSection } from "../../extensions/types";
import { pluginHostOwner, pluginOf } from "./plugin-carrier";

/** Centrally allocated prompt-section order table for portable plugins. */
export const PROMPT_SECTION_ORDERS = {
	HARNESS_IDENTITY: -1000,
	DEPLOYMENT_PERSONA_PREFIX: 0,
	BEHAVIOR_PROGRESS_UPDATES: 100,
	PLAN_POLICY: 500,
	TEAM_POLICY: 600,
	PTC_ONLY: 800,
	FILE_REFERENCE: 900,
	TOOL_BASH: 1000,
	TOOL_PWSH: 1010,
	TOOL_READ: 1100,
	TOOL_WRITE: 1200,
	TOOL_EDIT: 1300,
	TOOL_APPLY_PATCH: 1350,
	TOOL_GLOB: 1400,
	TOOL_GREP: 1500,
	TOOL_JOBS: 1600,
	TOOL_PTY: 1700,
	TOOL_PTY_PANEL: 1710,
	TOOL_WEB_SEARCH: 2000,
	TOOL_WEB_FETCH: 2100,
	TOOL_LSP: 2200,
	TOOL_SESSION_QUERY: 2300,
	TOOL_GOAL: 2400,
	TOOL_SCHEDULE: 2500,
	TOOL_SUBAGENT: 2800,
	TOOL_REPORT: 2900,
	TOOL_COMPUTER_USE: 3000,
	MCP_SERVERS: 3100,
	TOOLS_SDK: 5000,
	DELIVERABLE_FILE_REFERENCES: 9000,
	HARNESS_SOURCE: 10000,
	WEB_SURFACE: 10100,
	DEPLOYMENT_PERSONA_SUFFIX: 10200,
} as const;

export type PromptSectionOrderName = keyof typeof PROMPT_SECTION_ORDERS;

/** Centrally allocated runtime-context order table for portable plugins. */
export const PROMPT_CONTEXT_ORDERS = {
	WORKING_DIRECTORY: 100,
	OTHER_DIRECTORIES: 105,
	SANDBOX_POLICY: 110,
	APPROVAL_POLICY: 115,
	SUBAGENT_DELEGATION: 120,
	HARNESS_SOURCE: 200,
	WEB_SURFACE: 210,
	PLUGIN_CLIS: 220,
} as const;

export type PromptContextOrderName = keyof typeof PROMPT_CONTEXT_ORDERS;

/** Dynamic runtime context contribution accepted by `ctx.systemPrompt.context()`. */
export interface PromptContextContribution {
	readonly name: string;
	readonly order: number;
	readonly text: ExtensionPromptSection["text"];
	readonly interpolate?: boolean;
	readonly required?: boolean;
}

/** Resolve either a named prompt section order or a numeric order value. */
export function resolvePromptSectionOrder(order: PromptSectionOrderName | number): number {
	if (typeof order === "number") return order;
	const resolved = PROMPT_SECTION_ORDERS[order];
	if (resolved === undefined) {
		throw new RangeError(`Unknown prompt section order: "${String(order)}"`);
	}
	return resolved;
}

/** The `systemPrompt` service a plugin resolves. */
export class SystemPromptService extends Service {
	/** Plugins already warned about reading `host` outside a session; one warning each. */
	readonly #warnedOutsideSession = new Set<string>();

	constructor(ctx: Context) {
		super(ctx, "systemPrompt");
	}

	/** Resolve a named section placement to its numeric order. */
	getSectionOrder(name: PromptSectionOrderName): number {
		return resolvePromptSectionOrder(name);
	}

	/** Resolve a named runtime-context placement to its numeric order. */
	getContextOrder(name: PromptContextOrderName): number {
		const resolved = PROMPT_CONTEXT_ORDERS[name];
		if (resolved === undefined) {
			throw new RangeError(`Unknown prompt context order: "${String(name)}"`);
		}
		return resolved;
	}

	/**
	 * Contribute one prompt section.
	 *
	 * A section is data — a name, an order, and the text (or a function producing it). The
	 * plugin owns it for as long as its fiber lives, which is what makes unloading a plugin
	 * remove its words from the prompt rather than leaving them behind.
	 */
	section(section: ExtensionPromptSection): () => void {
		const plugin = pluginOf(this.ctx, "systemPrompt");
		plugin.promptSections.push(section);
		let disposed = false;
		const cleanup = (): void => {
			if (disposed) return;
			disposed = true;
			const idx = plugin.promptSections.indexOf(section);
			if (idx >= 0) plugin.promptSections.splice(idx, 1);
		};
		const release = this.ctx.effect(() => cleanup, `systemPrompt.section(${section.name})`);
		return () => {
			cleanup();
			release();
		};
	}

	/**
	 * Contribute one dynamic runtime context block.
	 *
	 * Mapped onto the calling plugin's prompt sections (with a `context:` prefix when
	 * not already namespaced) and automatically reclaimed when the calling fiber disposes.
	 */
	context(entry: PromptContextContribution): () => void {
		const mapped: ExtensionPromptSection = {
			name: entry.name.startsWith("context:") ? entry.name : `context:${entry.name}`,
			order: entry.order,
			text: entry.text,
		};
		return this.section(mapped);
	}

	/**
	 * The live session's prompt host, scoped to this plugin.
	 *
	 * Undefined outside a session: reading it in `apply` returns nothing, so a contribution
	 * belongs in a `session_start` handler. Registrations without an explicit owner record
	 * under `ext:<id>`, so a session can release and replay this plugin's contributions on
	 * disable/enable/reload without re-running its factory.
	 */
	get host(): PromptHostSurface | undefined {
		const plugin = pluginOf(this.ctx, "systemPrompt");
		const scope = currentSessionScope();
		const sessionHost = scope?.promptHost;
		if (!scope || !sessionHost) {
			// The old contract let a plugin capture the host at apply time. That stops working
			// silently now, so name the plugin once instead of leaving an empty prompt section.
			if (!this.#warnedOutsideSession.has(plugin.path)) {
				this.#warnedOutsideSession.add(plugin.path);
				this.ctx
					.logger("systemPrompt")
					.warn("promptHost read outside a session; register contributions in session_start");
			}
			return undefined;
		}
		const owner = pluginHostOwner(plugin.path);
		let ledger = scope.promptHostLedgers.get(owner);
		if (!ledger) {
			ledger = { entries: [] };
			scope.promptHostLedgers.set(owner, ledger);
		}
		// dsh's rule: a prompt contribution lives exactly as long as the fiber that registered
		// it. Its `SystemPrompt.section()` returns a Cordis disposer, so a reload disposes the
		// old fiber and the old sections leave with it — there is no owner bookkeeping at all.
		//
		// MusePi's host predates that: contributions are keyed by `owner` and a separate ledger,
		// and a reload has to remove them explicitly. Binding each registration to this fiber's
		// `effect` gives the dsh lifetime without giving up the ledger the replay path reads.
		//
		// Capture the calling context HERE, while `this.ctx` still resolves to the plugin's
		// fiber. The retained registrations run a moment later — after this getter returned —
		// and `this.ctx` would then resolve to the service's own context; an effect bound
		// there never disposes, so a reloaded plugin would keep its old sections.
		const ownerCtx = this.ctx;
		const scoped = scopePromptHostToOwner(sessionHost, owner, ledger);
		const retained = <T extends (...args: never[]) => () => void>(register: T): T =>
			((...args: never[]) => {
				const dispose = register(...args);
				ownerCtx.effect(() => dispose, `promptHost:${owner}`);
				return dispose;
			}) as T;
		return {
			...scoped,
			registerSection: retained(scoped.registerSection),
			registerContext: retained(scoped.registerContext),
			registerVariable: retained(scoped.registerVariable),
			registerTool: retained(scoped.registerTool),
		};
	}
}

export default SystemPromptService;
