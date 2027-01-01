import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import {
	externalEnvironment,
	externalExecutable,
	externalModel,
	type ExternalProcessFactory,
	type ExternalProductConfig,
	externalTask,
	parseClaudeStyleEvent,
	runExternalJsonl,
	STANDARD_EXTERNAL_CLI_CAPABILITIES,
} from "@musepi/pi-coding-agent/task/external-cli";
import { registerExternalExecutableProbe } from "@musepi/pi-coding-agent/task/external-executable-probe";
import type { ExternalSubagentExecutor } from "@musepi/pi-coding-agent/task/types";
import type { Config } from "./config";

export { Config } from "./config";

export const name = "musepi-subagent-claude-code";
export const inject = ["subagents", "rpc"] as const;
export const provide = [] as const;

/** Create a strict Claude Code CLI executor without adding an SDK dependency. */
export function createClaudeCodeExecutor(
	config: ExternalProductConfig = {},
	factory?: ExternalProcessFactory,
): ExternalSubagentExecutor {
	return context => {
		const model = externalModel(config.model, context.options.modelOverride);
		const command = [
			externalExecutable(config.executable, "claude"),
			"-p",
			externalTask(context.options),
			"--output-format",
			"stream-json",
			"--verbose",
			"--permission-mode",
			config.permissionMode?.trim() || "dontAsk",
			...(model ? ["--model", model] : []),
		];
		return runExternalJsonl(
			context,
			{
				product: "Claude Code",
				command,
				env: externalEnvironment(config.env),
				disposeGraceMs: config.disposeGraceMs,
				requireFinal: true,
				parse: value => parseClaudeStyleEvent("Claude Code", value),
			},
			factory,
		);
	};
}

export function apply(ctx: PluginAPI, config?: Config): void {
	registerExternalExecutableProbe(ctx, "claude");
	const executor = Promise.resolve(createClaudeCodeExecutor(config));
	ctx.subagents.register({
		name: config?.providerName?.trim() || "claude-code",
		description: "Experimental: delegate a one-shot coding task to the native Claude Code CLI.",
		external: context => executor.then(run => run(context)),
		externalCapabilities: STANDARD_EXTERNAL_CLI_CAPABILITIES,
	});
}
