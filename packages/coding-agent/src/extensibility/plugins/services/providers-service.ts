/**
 * `providers` as a Cordis service — model-provider contributions.
 *
 * A provider registration is a queue entry the loader drains after a factory
 * returns. The service writes the same queue, reached through the plugin's own
 * fiber context, so there is one list and one drain point and the entry carries
 * the calling plugin's path as its source.
 *
 * This seam is available at `apply` time — a provider is process-level, not
 * session-level.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import type { ProviderConfig } from "../../extensions/types";
import { pluginOf, pluginRuntimeOf } from "./plugin-carrier";

/** The `providers` service a plugin resolves. */
export class ProvidersService extends Service {
	constructor(ctx: Context) {
		super(ctx, "providers");
	}

	/** Contribute one model provider; the loader drains the queue after mounting. */
	register(name: string, config: ProviderConfig): void {
		const plugin = pluginOf(this.ctx, "providers");
		pluginRuntimeOf(this.ctx, "providers").pendingProviderRegistrations.push({
			name,
			config,
			sourceId: plugin.path,
		});
	}

	/** Drop a provider by name. */
	unregister(name: string): void {
		const pending = pluginRuntimeOf(this.ctx, "providers").pendingProviderRegistrations;
		const remaining = pending.filter(registration => registration.name !== name);
		pending.splice(0, pending.length, ...remaining);
	}
}
