/**
 * `tools` as a Cordis service.
 *
 * dsh's plugins reach `ctx.tools.register(…)` on the Cordis context, and so will MusePi's:
 * `tools` becomes a service rather than a facade property. The point is not the spelling —
 * it is that a registration then belongs to the fiber that made it, so `ctx.effect` reclaims
 * it when that plugin unloads, and a registration cannot outlive the plugin that made it.
 *
 * **One instance serves every plugin.** Cordis binds `this.ctx` to the RESOLVING fiber when a
 * service is injected, so `this.ctx` names the caller. That is what makes a single service
 * able to say "this tool belongs to that plugin" without a wrapper object per plugin — the
 * mechanism the facade used `bind(this)` to imitate.
 *
 * Only registration lives here. Execution, listing and selection stay on the host's tool
 * registry, which this service writes into — a service that owned both would be the
 * "everything module" the seam split exists to avoid.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import type { TSchema } from "@musepi/pi-ai";
import type { ToolDefinition } from "../../extensions/types";
import { pluginOf } from "./plugin-carrier";

/** Provider registration body a tool definition carries. */
export interface ToolDefinitionLike {
	readonly name: string;
}

/** The `tools` service. */
export class PluginToolsService extends Service {
	constructor(ctx: Context) {
		super(ctx, "tools");
	}

	/**
	 * Register one tool for the calling plugin.
	 *
	 * The generic parameters stay on the service method: a plugin's `parameters` schema and
	 * result details are inferred from the argument, exactly as they are through the flat
	 * `registerTool`. Widening this to a structural `{ name }` would accept a malformed tool
	 * and then fail at execution instead of at compile time.
	 */
	register<TParams extends TSchema = TSchema, TDetails = unknown>(tool: ToolDefinition<TParams, TDetails>): void {
		const plugin = pluginOf(this.ctx, "tools");
		plugin.tools.set(tool.name, { definition: tool, extensionPath: plugin.path } as never);
		for (const listener of plugin.toolRegistrationListeners ?? []) listener(tool.name);
	}

	/** Register the view a tool's result renders with. */
	registerView(tool: string, options: { moduleUrl: string; label?: string }): void {
		if (typeof tool !== "string" || tool.length === 0) {
			throw new TypeError("registerView: tool name is required");
		}
		if (!options?.moduleUrl || typeof options.moduleUrl !== "string") {
			throw new TypeError(`registerView: moduleUrl required for tool "${tool}"`);
		}
		pluginOf(this.ctx, "tools").toolViews.push({
			tool,
			moduleUrl: options.moduleUrl,
			...(options.label ? { label: options.label } : {}),
		});
	}
}

export default PluginToolsService;
