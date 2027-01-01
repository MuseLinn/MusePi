import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import {
	externalEnvironment,
	externalExecutable,
	type ExternalJsonlEvent,
	externalModel,
	type ExternalProcessFactory,
	type ExternalProductConfig,
	externalTask,
	runExternalJsonl,
	STANDARD_EXTERNAL_CLI_CAPABILITIES,
} from "@musepi/pi-coding-agent/task/external-cli";
import { registerExternalExecutableProbe } from "@musepi/pi-coding-agent/task/external-executable-probe";
import type { ExternalSubagentExecutor } from "@musepi/pi-coding-agent/task/types";
import type { Config } from "./config";

export { Config } from "./config";

export const name = "musepi-subagent-kimi-code";
export const inject = ["subagents", "rpc"] as const;
export const provide = [] as const;

function parseKimiEvent(value: unknown): ExternalJsonlEvent | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const event = value as { role?: unknown; content?: unknown; tool_calls?: unknown };
	if (event.role !== "assistant") return undefined;
	const toolCalls = Array.isArray(event.tool_calls) ? event.tool_calls : [];
	const firstTool = toolCalls[0] as { function?: { name?: unknown; arguments?: unknown } } | undefined;
	return {
		...(typeof event.content === "string" ? { text: event.content } : {}),
		...(typeof firstTool?.function?.name === "string" ? { currentTool: firstTool.function.name } : {}),
		...(typeof firstTool?.function?.arguments === "string" ? { currentToolArgs: firstTool.function.arguments } : {}),
	};
}

/** Create a Kimi Code CLI executor without starting a process at plugin load. */
export function createKimiCodeExecutor(
	config: ExternalProductConfig = {},
	factory?: ExternalProcessFactory,
): ExternalSubagentExecutor {
	return context => {
		const model = externalModel(config.model, context.options.modelOverride);
		const command = [
			externalExecutable(config.executable, "kimi"),
			"-p",
			externalTask(context.options),
			"--output-format",
			"stream-json",
			...(model ? ["-m", model] : []),
		];
		return runExternalJsonl(
			context,
			{
				product: "Kimi Code",
				command,
				env: externalEnvironment(config.env),
				disposeGraceMs: config.disposeGraceMs,
				parse: parseKimiEvent,
			},
			factory,
		);
	};
}

export function apply(ctx: PluginAPI, config?: Config): void {
	registerExternalExecutableProbe(ctx, "kimi");
	const executor = Promise.resolve(createKimiCodeExecutor(config));
	ctx.subagents.register({
		name: config?.providerName?.trim() || "kimi-code",
		description: "Experimental: delegate a one-shot coding task to the native Kimi Code CLI.",
		external: context => executor.then(run => run(context)),
		externalCapabilities: STANDARD_EXTERNAL_CLI_CAPABILITIES,
	});
}
