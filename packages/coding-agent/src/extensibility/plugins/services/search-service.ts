/**
 * `search` as a Cordis service — web-search providers a plugin contributes.
 *
 * The registry is process-wide (`registerSearchProvider`) and keys each entry by owner, so the
 * service only adds the calling plugin as that owner and hands back the id. Unloading the
 * plugin removes its provider through the same owner key.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import {
	registerSearchProvider,
	type SearchProviderDescriptor,
	unregisterSearchProvider,
} from "../../../web/search/registry";
import { pluginOf } from "./plugin-carrier";

/** The `search` service a plugin resolves. */
export class SearchService extends Service {
	constructor(ctx: Context) {
		super(ctx, "search");
	}

	/** Contribute one web-search provider; returns its id. */
	register(provider: SearchProviderDescriptor): { id: string } {
		const plugin = pluginOf(this.ctx, "search");
		const registered = registerSearchProvider(provider, { owner: plugin.path, generation: plugin });
		return { id: registered.id };
	}

	/** Drop a provider this plugin contributed. */
	unregister(id: string): boolean {
		return unregisterSearchProvider(id, { owner: pluginOf(this.ctx, "search").path });
	}
}
