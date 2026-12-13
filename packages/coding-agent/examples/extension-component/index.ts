/**
 * Example plugin: contributes a renderer-side component to the GUI
 * "settings.extensions" slot (the 设置 → 插件 page). The daemon compiles
 * ui/greeting.tsx to self-contained ESM and the GUI dynamically mounts it.
 *
 * A plugin is a named Cordis entry; structural UI comes from `ctx.slots`.
 *
 * Install: copy this directory to ~/.musepi/agent/extensions/extension-component/
 * (or symlink it), then open 设置 → 插件 in the desktop GUI.
 */
import type { PluginAPI } from "../../src/extensibility/extensions/types";

export const name = "extension-component";
export const inject = ["slots"] as const;

export function apply(ctx: PluginAPI): void {
	ctx.slots.register({
		slot: "settings.extensions",
		moduleUrl: "./ui/greeting.tsx",
		label: "Greeting card",
	});
}
