/**
 * `flags` as a Cordis service — CLI flags a plugin declares.
 *
 * A flag is data on the plugin's record plus a default value in the runtime's
 * flag table. The service writes both and answers the effective value, all
 * reached through the calling fiber.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import { pluginOf, pluginRuntimeOf } from "./plugin-carrier";

/** The `flags` service a plugin resolves. */
export class FlagsService extends Service {
	constructor(ctx: Context) {
		super(ctx, "flags");
	}

	register(
		name: string,
		options: { description?: string; type: "boolean" | "string"; default?: boolean | string },
	): void {
		const plugin = pluginOf(this.ctx, "flags");
		plugin.flags.set(name, { name, extensionPath: plugin.path, ...options });
		if (options.default !== undefined) {
			pluginRuntimeOf(this.ctx, "flags").flagValues.set(name, options.default);
		}
	}

	/** The effective value of a flag this plugin declared; `undefined` for an undeclared name. */
	get(name: string): boolean | string | undefined {
		const plugin = pluginOf(this.ctx, "flags");
		if (!plugin.flags.has(name)) return undefined;
		return pluginRuntimeOf(this.ctx, "flags").flagValues.get(name);
	}
}
