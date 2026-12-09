/**
 * The plugin record a fiber carries, and the lookup every service uses to find it.
 *
 * A Cordis service binds `this.ctx` to the RESOLVING fiber, so one service instance can
 * answer "which plugin is asking" without a wrapper object per plugin. The mount puts the
 * record on that fiber's context under {@link PLUGIN_KEY} before the entry runs; a service
 * reads it back here.
 *
 * This lives on its own, apart from any one service, because every seam needs it — tools,
 * commands, settings, systemPrompt. Each service keeping its own copy is how the facade
 * ended up with a dozen different ways to say "the calling plugin".
 */

import type { Context } from "@deepseek-ai/cordis";
import type { Extension } from "../../extensions/types";

/** Key under which the mount puts the plugin record on its fiber's context. */
export const PLUGIN_KEY = Symbol.for("musepi.plugin");

/** The plugin record a fiber carries, or undefined outside a plugin mount. */
export interface PluginCarrier {
	[PLUGIN_KEY]?: Extension;
}

/**
 * The record for the fiber making a service call.
 *
 * Throws rather than returning undefined: a caller holding `ctx.tools` outside a plugin
 * fiber is a mounting bug, and a silent `undefined` would turn it into "the registration
 * went nowhere". The seam name is in the message because the same lookup serves every
 * service, so "ctx.tools was used outside a plugin mount" is the only thing that tells a
 * reader which one mis-fired.
 */
export function pluginOf(ctx: Context, seam: string): Extension {
	const record = (ctx as Context & PluginCarrier)[PLUGIN_KEY];
	if (record === undefined) {
		throw new Error(
			`ctx.${seam} was used outside a plugin mount: the service resolves the calling plugin from its fiber context.`,
		);
	}
	return record;
}
