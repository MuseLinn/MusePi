import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import {
	type ExternalProcessFactory,
	type ExternalProductConfig,
	externalEnvironment,
	externalExecutable,
	externalModel,
	externalTask,
} from "@musepi/pi-coding-agent/task/external-cli";
import { registerExternalExecutableProbe } from "@musepi/pi-coding-agent/task/external-executable-probe";
import type { ExternalSubagentExecutor } from "@musepi/pi-coding-agent/task/types";
import { runCodexAppServer } from "./app-server";

import type { Config } from "./config";

export { Config } from "./config";

export const name = "musepi-subagent-codex";
export const inject = ["subagents", "rpc"] as const;
export const provide = [] as const;

/** Create a one-shot executor for the official Codex app-server protocol. */
export function createCodexExecutor(
	config: ExternalProductConfig = {},
	factory?: ExternalProcessFactory,
): ExternalSubagentExecutor {
	return context =>
		runCodexAppServer(
			context,
			{
				command: [externalExecutable(config.executable, "codex"), "app-server", "--stdio"],
				cwd: context.options.cwd,
				task: externalTask(context.options),
				env: externalEnvironment(config.env),
				model: externalModel(config.model),
				permissionMode: config.permissionMode?.trim() || "never",
				disposeGraceMs: config.disposeGraceMs,
			},
			factory,
		);
}

export function apply(ctx: PluginAPI, config?: Config): void {
	registerExternalExecutableProbe(ctx, "codex");
	const executor = Promise.resolve(createCodexExecutor(config));
	ctx.subagents.register({
		name: config?.providerName?.trim() || "codex",
		description: "Experimental: delegate a one-shot coding task to the native Codex app-server.",
		external: context => executor.then(run => run(context)),
	});
}
