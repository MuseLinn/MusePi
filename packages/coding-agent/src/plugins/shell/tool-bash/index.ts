/** Shell command execution. */
import { activateCapability } from "@musepi/pi-coding-agent/extensibility/capability-activation";
import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import { BashTool } from "@musepi/pi-coding-agent/tools/bash";
import type { SandboxSurface } from "@musepi/pi-coding-agent/tools/context";
import { registerToolProvider } from "@musepi/pi-coding-agent/tools/tool-ownership";
export const name = "musepi-tool-bash";

/**
 * Provides `bash`.
 *
 * The `sandbox` service is captured in this plugin's closure and handed to each tool
 * instance, which is how dsh does it: `tool-bash` declares
 * `inject = ['tools', 'shell', 'systemPrompt', …]` and its tool body reaches `ctx.shell`. The
 * capability belongs to the plugin, so a tool this plugin does not own never receives it.
 *
 * `sandbox` is an optional host seam: the daemon may mount a provider, but a host that does
 * not confine commands must still be able to load the tool. Reading it non-strictly keeps
 * absence an `undefined` handed to the tool (which then fails closed) instead of a mount
 * refusal. A provider that is required later gets its own `inject` entry.
 */
export const inject = [] as const;

export function apply(ctx: PluginAPI): void {
	// `undefined` when no provider is mounted — the tool then refuses to confine rather than
	// running commands loose, which is the same fail-closed rule `execCommand` follows.
	// `ctx.get` reads a service without the inject gate, so an absent provider is
	// `undefined` (handled below) rather than a throw.
	const sandbox = ctx.get("sandbox", false) as SandboxSurface | undefined;
	ctx.effect!(() => activateCapability("tool", "bash"), "tool-bash:bash");
	ctx.effect!(
		() =>
			registerToolProvider("bash", session => new BashTool(session, sandbox), {
				packageName: "musepi-tool-bash",
			}),
		"tool-bash:provide",
	);
}
