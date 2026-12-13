/**
 * `modes` as a Cordis service — agent modes a plugin contributes.
 *
 * A mode is a preset row the model can run under (`plan`, `review`, …). The
 * façade's `registerMode` appended to the plugin record; presets resolve the
 * union of file, profile and extension rows, so the record is the durable
 * source and unloading the plugin retires its rows.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import { logger } from "@musepi/pi-utils";
import type { ExtensionModeDefinition } from "../../extensions/types";
import { pluginOf } from "./plugin-carrier";

/** The `modes` service a plugin resolves. */
export class ModesService extends Service {
	constructor(ctx: Context) {
		super(ctx, "modes");
	}

	/** Contribute one agent mode. */
	register(mode: ExtensionModeDefinition): void {
		// Record even a malformed row (missing id) with a warning: the
		// collectors filter such rows per-mode instead of losing the whole
		// extension load to one bad registration.
		if (typeof mode?.id !== "string" || mode.id.length === 0) {
			logger.warn("ctx.modes.register: mode without a string id recorded and skipped by collectors", { mode });
		}
		pluginOf(this.ctx, "modes").modes.push(mode);
	}
}
