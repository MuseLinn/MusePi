/**
 * `subagents` as a Cordis service.
 *
 * A plugin contributes an agent definition ("kimi-code", "codex", …) and the task tool can
 * then spawn it. The definition belongs to the plugin's fiber, so unloading that plugin takes
 * its subagent away with it instead of leaving a provider the model can still select.
 *
 * The seam is deliberately this narrow: registering a definition is the whole of it. Spawning,
 * listing and cancelling are the host's task runtime, not something a provider should reach
 * into — widening this service would make every provider responsible for the runtime's
 * behaviour.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import { normalizeSubagentDefinition, type SubagentDefinition } from "../../../task/types";
import { pluginOf } from "./plugin-carrier";

/** The `subagents` service. */
export class SubagentsService extends Service {
	constructor(ctx: Context) {
		super(ctx, "subagents");
	}

	/**
	 * Contribute one agent definition for the calling plugin.
	 *
	 * Returns the normalized name and the exact disposer for this registration, the shape dsh's
	 * `registerProvider` uses; `unregister` stays for the flat legacy verb.
	 */
	register(def: SubagentDefinition): { name: string; dispose: () => void } {
		const plugin = pluginOf(this.ctx, "subagents");
		const agent = normalizeSubagentDefinition(def);
		plugin.subagents.set(agent.name, agent);
		let disposed = false;
		const dispose = () => {
			if (disposed) return;
			disposed = true;
			// A later registration of the same name owns the entry now; leave it alone.
			if (plugin.subagents.get(agent.name) === agent) plugin.subagents.delete(agent.name);
		};
		return { name: agent.name, dispose };
	}

	/** Retire one definition this plugin registered; false when it owned none by that name. */
	unregister(name: string): boolean {
		return pluginOf(this.ctx, "subagents").subagents.delete(name);
	}
}

export default SubagentsService;
