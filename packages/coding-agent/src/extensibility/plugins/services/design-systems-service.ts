/**
 * `designSystems` as a Cordis service — design-system catalogs a plugin ships.
 *
 * The registration lives on the plugin record (so unload retires the catalog)
 * **and** in the shared runtime queue the loader drains, exactly as the façade's
 * `registerDesignSystem` did. Both writes go through the calling fiber.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import type { DesignSystemConfig } from "../../extensions/types";
import { pluginOf, pluginRuntimeOf } from "./plugin-carrier";

/** The `designSystems` service a plugin resolves. */
export class DesignSystemsService extends Service {
	constructor(ctx: Context) {
		super(ctx, "designSystems");
	}

	/** Contribute one design-system catalog. */
	register(config: DesignSystemConfig): void {
		const plugin = pluginOf(this.ctx, "designSystems");
		const runtime = pluginRuntimeOf(this.ctx, "designSystems");
		plugin.designSystems.push({ config, sourceId: plugin.path });
		runtime.registerDesignSystem?.(config, plugin.path);
	}

	/** Retire a catalog this plugin registered. */
	unregister(id: string): void {
		const plugin = pluginOf(this.ctx, "designSystems");
		const runtime = pluginRuntimeOf(this.ctx, "designSystems");
		plugin.designSystems = plugin.designSystems.filter(entry => entry.config.id !== id);
		runtime.unregisterDesignSystem?.(id, plugin.path);
	}
}
