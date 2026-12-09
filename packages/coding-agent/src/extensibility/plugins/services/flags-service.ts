/**
 * `flags` as a Cordis service — CLI flags a plugin declares.
 *
 * A flag is data on the plugin's record plus a default value in the runtime's flag table, which
 * is what `ctx.getFlag` answers from. The service writes both, reached through the plugin fiber.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import type { ExtensionRuntime } from "../../extensions/types";
import { PLUGIN_RUNTIME_KEY, pluginOf } from "./plugin-carrier";

function runtimeOf(ctx: Context): ExtensionRuntime {
	const runtime = (ctx as unknown as { [PLUGIN_RUNTIME_KEY]?: ExtensionRuntime })[PLUGIN_RUNTIME_KEY];
	if (!runtime) throw new Error("ctx.flags is only available inside a plugin mount");
	return runtime;
}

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
			runtimeOf(this.ctx).flagValues.set(name, options.default);
		}
	}
}
