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
 * The plugin record itself rides on that context under {@link PLUGIN_KEY}, put there by the
 * mount before the entry runs.
 */

import { Service } from "@deepseek-ai/cordis";
import type { Context } from "@deepseek-ai/cordis";
import type { Extension, ExtensionSetting, RegisteredCommand } from "../../extensions/types";

/** Key under which the mount puts the plugin record on its fiber's context. */
export const PLUGIN_KEY = Symbol.for("musepi.plugin");

/** The plugin record a fiber carries, or undefined outside a plugin mount. */
export interface PluginCarrier {
	[PLUGIN_KEY]?: Extension;
}

/** The record for the fiber making this call. Throws outside a plugin mount. */
function pluginOf(ctx: Context): Extension {
	const record = (ctx as Context & PluginCarrier)[PLUGIN_KEY];
	if (record === undefined) {
		throw new Error(
			"ctx.tools was used outside a plugin mount: the service resolves the calling plugin from its fiber context.",
		);
	}
	return record;
}

/** Provider registration body a tool definition carries. */
export interface ToolDefinitionLike {
	readonly name: string;
}

/**
 * The `tools` service.
 *
 * Only registration lives here. Execution, listing and selection stay on the host's tool
 * registry, which this service writes into — a service that owned both would be the
 * "everything module" this split exists to avoid.
 */
export class PluginToolsService extends Service {
	constructor(ctx: Context) {
		super(ctx, "tools");
	}

	/** Register one tool for the calling plugin. */
	register<T extends ToolDefinitionLike>(tool: T): void {
		const plugin = pluginOf(this.ctx);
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
		pluginOf(this.ctx).toolViews.push({
			tool,
			moduleUrl: options.moduleUrl,
			...(options.label ? { label: options.label } : {}),
		});
	}
}

export default PluginToolsService;

/** The `commands` surface, kept beside `tools` because a plugin registers both the same way. */
export class PluginCommandsService extends Service {
	constructor(ctx: Context) {
		super(ctx, "commands");
	}

	register(
		name: string,
		options: {
			description?: string;
			getArgumentCompletions?: RegisteredCommand["getArgumentCompletions"];
			handler: RegisteredCommand["handler"];
		},
	): void {
		pluginOf(this.ctx).commands.set(name, { name, ...options });
	}
}

/** The `settings` surface: one declared setting per plugin. */
export class PluginSettingsService extends Service {
	constructor(ctx: Context) {
		super(ctx, "settings");
	}

	register(setting: ExtensionSetting): void {
		pluginOf(this.ctx).settings.set(setting.key, setting);
	}
}
