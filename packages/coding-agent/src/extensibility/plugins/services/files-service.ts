/**
 * `files` as a Cordis service — the write/delete fallback hooks.
 *
 * A host asks the plugin set for a fallback when a file operation has no direct
 * implementation (a virtual or remote workspace). The two hooks were flat
 * façade verbs; this seam makes them a capability on the Context.
 *
 * Order is registration order, so a plugin that wants to run before another
 * registers first; the host's writer iterates the extension list in mount
 * order.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import type { Extension } from "../../extensions/types";
import { pluginOf } from "./plugin-carrier";

/** The two fallback hooks as the plugin record stores them. */
type FileWriteFallbackHandler = Extension["fileWriteFallbackHandlers"][number];
type FileDeleteFallbackHandler = Extension["fileDeleteFallbackHandlers"][number];

/** The `files` service a plugin resolves. */
export class FilesService extends Service {
	constructor(ctx: Context) {
		super(ctx, "files");
	}

	/** Handle a write the direct file layer could not perform. */
	onWrite(handler: FileWriteFallbackHandler): void {
		if (typeof handler !== "function") throw new TypeError("ctx.files.onWrite: handler must be a function");
		pluginOf(this.ctx, "files").fileWriteFallbackHandlers.push(handler);
	}

	/** Handle a delete the direct file layer could not perform. */
	onDelete(handler: FileDeleteFallbackHandler): void {
		if (typeof handler !== "function") throw new TypeError("ctx.files.onDelete: handler must be a function");
		pluginOf(this.ctx, "files").fileDeleteFallbackHandlers.push(handler);
	}
}
