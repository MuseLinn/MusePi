/**
 * Host-scope HMR plugin: provides `hmr` (dsh's `ctx.hmr`) and owns the single
 * process-wide watcher. Other hosts — the daemon, TUI, ACP, SDK — read the
 * service back and decide what a batch means for their own caches.
 *
 * Written the way dsh writes plugins: a `Service` subclass whose constructor publishes the
 * name with `super(ctx, 'hmr')`, `static inject` for what it needs, and `static Config` for
 * the schema the loader validates against.
 *
 * The watcher starts in `[Service.init]`, not in the constructor: resolving the roots is
 * async, and a constructor cannot await. `init` is Cordis's "after construction" hook, so
 * the service is published first and ready second — exactly the ordering a consumer needs.
 */
import * as fsSync from "node:fs";
import * as path from "node:path";
import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import { resolveExtensionWatchRoots } from "@musepi/pi-coding-agent/extensibility/plugins/hmr/roots";
import { createHmrService, type HmrService } from "@musepi/pi-coding-agent/extensibility/plugins/hmr/service";
import { getPluginsDir } from "@musepi/pi-utils";

import { Config, type Config as ConfigShape } from "./config";

/** Accept the schema's arrays and the legacy comma-separated form for direct calls. */
type ConfigInput = Omit<ConfigShape, "root" | "ignored"> & {
	root?: string | string[];
	ignored?: string | string[];
};

export const name = "musepi-hmr";

/** `<pluginsDir>/cache` holds the generated marketplace clones and the
 *  version-keyed install copies. Watching it buys nothing, and on Windows it
 *  actively breaks installs: chokidar attaches a watch to every new staging
 *  directory inside the cache, and Windows cannot rename a directory that has
 *  an open handle — `marketplace.install` then fails with EPERM after copying
 *  the plugin. */
function installCacheIgnore(): RegExp {
	const cacheDir = path.join(getPluginsDir(), "cache").replace(/\\/g, "/");
	const escaped = cacheDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(`^${escaped}(?:[/\\\\]|$)`, process.platform === "win32" ? "i" : "");
}

/** Normalize a list-typed config value (array, or comma-separated string). */
function list(value: unknown): string[] {
	if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
	if (typeof value === "string") {
		return value
			.split(",")
			.map(item => item.trim())
			.filter(item => item.length > 0);
	}
	return [];
}

/** The HMR service. */
export class HmrPlugin extends Service {
	static inject = [] as const;

	/**
	 * The name this service publishes under.
	 *
	 * On the CONSTRUCTOR, which is where a class carries it: `super(ctx, "hmr")` registers the
	 * instance in Cordis, and this is what the host reads to know the name exists before
	 * mounting anything that declares `inject: ["hmr"]`.
	 */
	static provide = ["hmr"] as const;

	/** The schema the loader validates `musepi.config` against. */
	static Config = Config;

	readonly #config: ConfigInput | undefined;
	#service: HmrService | undefined;

	constructor(ctx: Context, config?: ConfigInput) {
		super(ctx, "hmr");
		this.#config = config;
	}

	/** Start the watcher once construction is done (Cordis's after-construction hook). */
	protected async [Service.init](): Promise<void> {
		const config = this.#config;
		// `base` anchors relative `root` entries; without a configured root the native roots
		// stand, because a hand-written list had drifted from what discovery actually loads.
		const base =
			typeof config?.base === "string" && config.base.trim() ? path.resolve(config.base) : process.cwd();
		const configuredRoots = list(config?.root).map(root => path.resolve(base, root));
		const candidates = configuredRoots.length > 0 ? configuredRoots : await resolveExtensionWatchRoots(base);
		const roots = candidates.filter(root => {
			try {
				// A root that does not exist yet is not an error: discovery's TTL scan still
				// picks the plugin up once it appears.
				fsSync.statSync(root);
				return true;
			} catch {
				return false;
			}
		});
		const debounce = config?.debounce;
		const debounceMs = typeof debounce === "number" ? debounce : 120;
		const service = createHmrService(roots, debounceMs, [...list(config?.ignored), installCacheIgnore()]);
		this.#service = service;
		// The fiber owns the watcher: unloading the plugin stops it, with nothing to remember.
		this.ctx.effect(() => () => service.dispose(), "hmr:watcher");
	}

	/** The watcher, once `init` has run. */
	get service(): HmrService | undefined {
		return this.#service;
	}
}

export default HmrPlugin;

export { Config };
