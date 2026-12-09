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

/** The `systemPrompt` service a plugin resolves. */
export class SystemPromptService extends Service {
	/** Plugins already warned about reading `host` outside a session; one warning each. */
	readonly #warnedOutsideSession = new Set<string>();

	constructor(ctx: Context) {
		super(ctx, "systemPrompt");
	}

	/**
	 * Contribute one prompt section.
	 *
	 * A section is data — a name, an order, and the text (or a function producing it). The
	 * plugin owns it for as long as its fiber lives, which is what makes unloading a plugin
	 * remove its words from the prompt rather than leaving them behind.
	 */
	section(section: ExtensionPromptSection): void {
		pluginOf(this.ctx, "systemPrompt").promptSections.push(section);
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
