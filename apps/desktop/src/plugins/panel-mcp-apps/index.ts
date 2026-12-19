/**
 * Right-panel MCP Apps plugin (`panel.tab.mcp-apps`).
 * Mounts `McpAppHostPanel` with live discovery of `ui://` apps and
 * keep-alive single-tab-per-`(server, tool)` rendering.
 */
interface PanelMcpAppsPluginApi {
	readonly slots: {
		register(component: { slot: string; moduleUrl: string; label: string; availability?: string }): void;
	};
	setLabel(label: string): void;
}

export const name = "musepi-panel-mcp-apps";
export const inject = ["slots"] as const;
export const provide = [] as const;

export function apply(ctx: PanelMcpAppsPluginApi): void {
	ctx.slots.register({
		slot: "panel.tab.mcp-apps",
		moduleUrl: "./page.tsx",
		label: "MCP Apps",
		availability: "always",
	});
}
