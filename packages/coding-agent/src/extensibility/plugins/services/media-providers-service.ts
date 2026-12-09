/**
 * `mediaProviders` as a Cordis service — media/asset providers a plugin ships.
 *
 * Same two-write contract as `designSystems`: the plugin record is the durable
 * source, the shared runtime queue is what the loader drains after the factory.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import type { MediaProviderConfig } from "../../extensions/types";
import { pluginOf, pluginRuntimeOf } from "./plugin-carrier";

/** The `mediaProviders` service a plugin resolves. */
export class MediaProvidersService extends Service {
	constructor(ctx: Context) {
		super(ctx, "mediaProviders");
	}

	/** Contribute one media provider. */
	register(config: MediaProviderConfig): void {
		const plugin = pluginOf(this.ctx, "mediaProviders");
		const runtime = pluginRuntimeOf(this.ctx, "mediaProviders");
		plugin.mediaProviders.push({ config, sourceId: plugin.path });
		runtime.registerMediaProvider?.(config, plugin.path);
	}

	/** Retire a provider this plugin registered. */
	unregister(id: string): void {
		const plugin = pluginOf(this.ctx, "mediaProviders");
		const runtime = pluginRuntimeOf(this.ctx, "mediaProviders");
		plugin.mediaProviders = plugin.mediaProviders.filter(entry => entry.config.id !== id);
		runtime.unregisterMediaProvider?.(id, plugin.path);
	}
}
