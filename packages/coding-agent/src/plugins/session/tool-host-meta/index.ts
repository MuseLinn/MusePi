/** Session host inspection, settings, and library access (`library`, `client_introspect`, `settings`). */
import { activateCapability } from "@musepi/pi-coding-agent/extensibility/capability-activation";
import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import { ClientIntrospectTool } from "@musepi/pi-coding-agent/tools/client-introspect";
import { LibraryTool } from "@musepi/pi-coding-agent/tools/library";
import { SettingsTool } from "@musepi/pi-coding-agent/tools/settings";
import { registerToolProvider } from "@musepi/pi-coding-agent/tools/tool-ownership";

export const name = "musepi-tool-host-meta";
export const inject = [] as const;

/** Provides `library`, `client_introspect`, and `settings`. */
export function apply(ctx: PluginAPI): void {
	ctx.effect(() => activateCapability("tool", "library"), "tool-host-meta:library");
	ctx.effect(
		() =>
			registerToolProvider("library", session => new LibraryTool(session), {
				packageName: name,
			}),
		"tool-host-meta:provide:library",
	);

	ctx.effect(() => activateCapability("tool", "client_introspect"), "tool-host-meta:client_introspect");
	ctx.effect(
		() =>
			registerToolProvider("client_introspect", () => new ClientIntrospectTool(), {
				packageName: name,
			}),
		"tool-host-meta:provide:client_introspect",
	);

	ctx.effect(() => activateCapability("tool", "settings"), "tool-host-meta:settings");
	ctx.effect(
		() =>
			registerToolProvider("settings", session => new SettingsTool(session), {
				packageName: name,
			}),
		"tool-host-meta:provide:settings",
	);
}
