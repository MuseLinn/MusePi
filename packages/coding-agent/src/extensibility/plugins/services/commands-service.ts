/**
 * `commands` as a Cordis service.
 *
 * Same shape as `tools` and for the same reason: a slash command a plugin registers belongs
 * to that plugin's fiber, so unloading the plugin removes the command. `commands` is a
 * separate seam from `tools` because dsh keeps them separate — one is what the model calls,
 * the other is what the user types — and because the two registries have different keys,
 * different collision rules and different owners.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import type { RegisteredCommand } from "../../extensions/types";
import { pluginOf } from "./plugin-carrier";

/** The `commands` service. */
export class PluginCommandsService extends Service {
	constructor(ctx: Context) {
		super(ctx, "commands");
	}

	/** Register one slash command for the calling plugin. */
	register(
		name: string,
		options: {
			description?: string;
			getArgumentCompletions?: RegisteredCommand["getArgumentCompletions"];
			handler: RegisteredCommand["handler"];
		},
	): void {
		pluginOf(this.ctx, "commands").commands.set(name, { name, ...options });
	}
}

export default PluginCommandsService;
