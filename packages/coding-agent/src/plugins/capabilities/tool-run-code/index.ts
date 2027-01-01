/** Code-mode sandbox script execution (`run_code`, `wait_for_script`). */
import { activateCapability } from "@musepi/pi-coding-agent/extensibility/capability-activation";
import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import { RunCodeTool } from "@musepi/pi-coding-agent/tools/run-code";
import { registerToolProvider } from "@musepi/pi-coding-agent/tools/tool-ownership";
import { WaitForScriptTool } from "@musepi/pi-coding-agent/tools/wait-for-script";

export const name = "musepi-tool-run-code";
export const inject = [] as const;

/** Provides `run_code` and `wait_for_script` for code-mode sessions. */
export function apply(ctx: PluginAPI): void {
	ctx.effect(() => activateCapability("tool", "run_code"), "tool-run-code:run_code");
	ctx.effect(
		() =>
			registerToolProvider(
				"run_code",
				session => (session.codeMode && session.codeMode !== "off" ? new RunCodeTool(session) : null),
				{ packageName: name },
			),
		"tool-run-code:provide:run_code",
	);

	ctx.effect(() => activateCapability("tool", "wait_for_script"), "tool-run-code:wait_for_script");
	ctx.effect(
		() =>
			registerToolProvider(
				"wait_for_script",
				session => (session.codeMode && session.codeMode !== "off" ? new WaitForScriptTool(session) : null),
				{ packageName: name },
			),
		"tool-run-code:provide:wait_for_script",
	);
}
