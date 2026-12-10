import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";

export const name = "musepi-compaction-summary";
export const inject = ["slots"] as const;
export const provide = [] as const;

export function apply(ctx: PluginAPI): void {
	ctx.slots.register({
		slot: "panel.tab.compaction",
		moduleUrl: "./ui/summary-panel.tsx",
		label: "压缩摘要",
		order: 20,
		availability: "on-demand",
	});
}
