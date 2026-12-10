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

	/** Contribute one agent definition for the calling plugin. Returns its normalized name. */
	register(def: SubagentDefinition): { name: string } {
		const agent = normalizeSubagentDefinition(def);
		pluginOf(this.ctx, "subagents").subagents.set(agent.name, agent);
		return { name: agent.name };
	}

	/** Retire one definition this plugin registered; false when it owned none by that name. */
	unregister(name: string): boolean {
		return pluginOf(this.ctx, "subagents").subagents.delete(name);
	}
}

export default SubagentsService;
