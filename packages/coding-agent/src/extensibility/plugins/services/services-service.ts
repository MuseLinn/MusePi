/**
 * `services` as a Cordis service — a plugin's own background services.
 *
 * A background service is not a Cordis `Service`: it has `start`/`stop` and is
 * driven by the plugin lifecycle, not resolved by name. The façade exposed it as
 * `registerService(name, { start, stop })`; this seam keeps the same contract on
 * the Context. `disposePluginPrimitives` stops them on unload.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import type { ExtensionService } from "../../extensions/types";
import { pluginOf } from "./plugin-carrier";

/** The `services` service a plugin resolves. */
export class ServicesService extends Service {
	constructor(ctx: Context) {
		super(ctx, "services");
	}

	/** Declare a background service started with the plugin and stopped on unload. */
	register(name: string, service: ExtensionService): void {
		if (typeof name !== "string" || name.length === 0) {
			throw new TypeError("ctx.services.register: name must be a non-empty string");
		}
		if (typeof service !== "object" || service === null) {
			throw new TypeError(`ctx.services.register: service for "${name}" must be an object`);
		}
		const start = typeof service.start === "function" ? service.start : undefined;
		const stop = typeof service.stop === "function" ? service.stop : undefined;
		const entry: ExtensionService = { name, ...(start ? { start } : {}), ...(stop ? { stop } : {}) };
		pluginOf(this.ctx, "services").services.push(entry);
	}
}
