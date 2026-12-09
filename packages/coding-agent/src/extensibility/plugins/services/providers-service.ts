/**
 * `providers` as a Cordis service — model-provider contributions.
 *
 * A provider registration is a queue entry the loader drains after a factory returns. The
 * façade pushed into the shared runtime's `pendingProviderRegistrations`; the service writes the
 * same queue, reached through the plugin's own fiber context (`PLUGIN_RUNTIME_KEY`), so there is
 * one list and one drain point and the entry carries the calling plugin's path as its source.
 *
 * This seam is available at `apply` time — a provider is process-level, not session-level.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import type { ExtensionRuntime, ProviderConfig } from "../../extensions/types";
import { PLUGIN_RUNTIME_KEY, pluginOf } from "./plugin-carrier";

function runtimeOf(ctx: Context): ExtensionRuntime {
	const runtime = (ctx as unknown as { [PLUGIN_RUNTIME_KEY]?: ExtensionRuntime })[PLUGIN_RUNTIME_KEY];
	if (!runtime) throw new Error("ctx.providers is only available inside a plugin mount");
	return runtime;
}

/** The `providers` service a plugin resolves. */
export class ProvidersService extends Service {
	constructor(ctx: Context) {
		super(ctx, "providers");
	}

	/** Contribute one model provider; the loader drains the queue after mounting. */
	register(name: string, config: ProviderConfig): void {
		const plugin = pluginOf(this.ctx, "providers");
		const runtime = runtimeOf(this.ctx);
		runtime.pendingProviderRegistrations.push({ name, config, sourceId: plugin.path });
	}

	/** Drop a provider by name. */
	unregister(name: string): void {
		const runtime = runtimeOf(this.ctx);
		const remaining = runtime.pendingProviderRegistrations.filter(registration => registration.name !== name);
		runtime.pendingProviderRegistrations.splice(0, runtime.pendingProviderRegistrations.length, ...remaining);
	}
}
