import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import {
	externalEnvironment,
	externalExecutable,
	type ExternalJsonlEvent,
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

export const name = "musepi-subagent-dsh";
export const inject = ["subagents", "rpc"] as const;
export const provide = [] as const;

/** Parse one JSONL event emitted by `dsh --profile headless --json`. */
export function parseDshEvent(value: unknown): ExternalJsonlEvent | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const event = value as {
		type?: unknown;
		text?: unknown;
		tool?: unknown;
		error?: { message?: unknown } | string;
		message?: unknown;
	};
	if (event.type === "text" && typeof event.text === "string") {
		return { text: event.text };
	}
	if (event.type === "final" && typeof event.text === "string") {
		return { final: event.text };
	}
	if (event.type === "tool_call" && typeof event.tool === "string") {
		return { currentTool: event.tool };
	}
	if (event.type === "error") {
		const message =
			typeof event.error === "string"
				? event.error
				: typeof event.error?.message === "string"
					? event.error.message
					: typeof event.message === "string"
						? event.message
						: undefined;
		return { error: message && message.length > 0 ? `DeepSeek Harness: ${message}` : "DeepSeek Harness failed" };
	}
	return undefined;
}

/** Create a headless DeepSeek Harness CLI executor with non-interactive approval set to `never`. */
export function createDshExecutor(
	config: ExternalProductConfig = {},
	factory?: ExternalProcessFactory,
): ExternalSubagentExecutor {
	return context => {
		const permissionMode = config.permissionMode?.trim();
		const command = [
			externalExecutable(config.executable, "dsh"),
			"--profile",
			"headless",
			"--json",
			"--approval-policy",
			"never",
			...(permissionMode ? ["--permission-mode", permissionMode] : []),
			externalTask(context.options),
		];
		return runExternalJsonl(
			context,
			{
				product: "DeepSeek Harness",
				command,
				env: externalEnvironment(config.env),
				disposeGraceMs: config.disposeGraceMs,
				parse: parseDshEvent,
			},
			factory,
		);
	};
}

export function apply(ctx: PluginAPI, config?: Config): void {
	registerExternalExecutableProbe(ctx, "dsh");
	const executor = Promise.resolve(createDshExecutor(config));
	ctx.subagents.register({
		name: config?.providerName?.trim() || "dsh",
		description: "Experimental: delegate a one-shot coding task to the DeepSeek Harness headless CLI.",
		external: context => executor.then(run => run(context)),
		externalCapabilities: STANDARD_EXTERNAL_CLI_CAPABILITIES,
	});
}
