/**
 * `hmr` as a Cordis service — the host's hot-reload surface for plugins.
 *
 * The watcher is process-level: one per host, started by the `hmr` host plugin, and every
 * plugin subscribes to the same batches. The façade forwarded to the host service registry;
 * the service does the same, and a host that started no watcher answers `enabled: false` with
 * no-op disposers rather than forcing every caller to branch.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import type { HmrChange, HmrRestartRequirement, HmrService } from "../hmr/service";
import { getHostService } from "../runtime/host-services";

function host(): HmrService | undefined {
	return getHostService<HmrService>("hmr");
}

/** The `hmr` service a plugin resolves. */
export class PluginHmrService extends Service {
	constructor(ctx: Context) {
		super(ctx, "hmr");
	}

	get enabled(): boolean {
		return host()?.enabled ?? false;
	}

	get restartRequired(): HmrRestartRequirement | null {
		return host()?.restartRequired ?? null;
	}

	on(
		event: "hmr/change" | "hmr/reload",
		listener: (change: HmrChange) => void | Promise<void>,
		options?: { prepend?: boolean },
	): () => void {
		return host()?.on(event, listener, options) ?? (() => {});
	}

	onChange(listener: (change: HmrChange) => void | Promise<void>): () => void {
		return host()?.onChange(listener) ?? (() => {});
	}

	requestRestart(requirement: HmrRestartRequirement): void {
		host()?.requestRestart(requirement);
	}

	onRestartRequired(listener: (requirement: HmrRestartRequirement) => void): () => void {
		return host()?.onRestartRequired(listener) ?? (() => {});
	}

	async reload(): Promise<void> {
		await host()?.reload();
	}

	getLinked(file: string): readonly string[] {
		return host()?.getLinked(file) ?? [];
	}

	getOuterStack(file: string): readonly string[] {
		return host()?.getOuterStack(file) ?? [];
	}
}
