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
import { getExtensionNameFromPath } from "../../../discovery/helpers";
import type { Extension, ExtensionRuntime } from "../../extensions/types";
import { PLUGIN_SERVICE_NAMES } from "../runtime/service-names";

/** Key under which the mount puts the plugin record on its fiber's context. */
export const PLUGIN_KEY = Symbol.for("musepi.plugin");

/** Key under which the mount puts the shared runtime on its fiber's context.
 *
 *  Host capabilities that are registries rather than actions (model providers, CLI flags) live
 *  on the runtime; a service finds the same queue through the calling fiber instead of through
 *  a façade object. */
export const PLUGIN_RUNTIME_KEY = Symbol.for("musepi.pluginRuntime");

/** The plugin record a fiber carries, or undefined outside a plugin mount. */
export interface PluginCarrier {
	[PLUGIN_KEY]?: Extension;
	[PLUGIN_RUNTIME_KEY]?: ExtensionRuntime;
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

/**
 * The prompt-contribution owner id for a plugin.
 *
 * Prompt contributions are recorded per owner so a session can release and replay one plugin's
 * words without re-running its factory. The id comes from the plugin's path rather than from the
 * `Extension` object because replay happens in a later session, where that object no longer
 * exists — the path is the only durable identity.
 */
export function pluginHostOwner(extensionPath: string): string {
	return `ext:${getExtensionNameFromPath(extensionPath)}`;
}

/**
 * The runtime a plugin mount carries on its fiber.
 *
 * Host capabilities that are registries rather than actions (model providers,
 * CLI flags, notification delivery) live on the shared runtime; services find
 * the same object through the calling fiber instead of through a façade.
 */
export function pluginRuntimeOf(ctx: Context, seam: string): ExtensionRuntime {
	const runtime = (ctx as Context & PluginCarrier)[PLUGIN_RUNTIME_KEY];
	if (runtime === undefined) {
		throw new Error(
			`ctx.${seam} was used outside a plugin mount: the service resolves the shared runtime from its fiber context.`,
		);
	}
	return runtime;
}

/**
 * The services this host publishes for plugins, and therefore the ones every plugin fiber
 * injects.
 *
 * The list lives in `runtime/service-names.ts` beside the root/session split, so the names a
 * fiber injects and the names a bus mounts cannot be edited apart; this re-export keeps the
 * historical import path.
 */
export { PLUGIN_SERVICE_NAMES };
