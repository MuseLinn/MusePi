/**
 * Six-field capability-seam declaration (docs/capability-seams.md):
 * - Name+ns: `musepi-ui-settings-overview` desktop Cordis plugin,
 *   `settings.section` settings page (id `overview`).
 * - Input: host-passed rpc + cwd; reads `memory.status`, `connectors.list`,
 *   `bot.list`, `models.listAvailable`, and the main-process updater state.
 * - Output: the settings landing page — attention items derived from those
 *   reads (update ready/failed, memory off, no models, no connected
 *   connectors) plus a status snapshot and quick links to sections.
 * - Lifecycle: page mounts with settings navigation, unmounts on leave;
 *   updater state pushes subscribe for the mount's lifetime only.
 * - Enable/disable: if the plugin is disabled the overview nav row
 *   disappears and the default-section fallback lands on the first builtin
 *   row (resolveActiveSection tolerates unknown ids).
 * - Conflict: exclusive claim on `settings.section` id `overview`; writes
 *   nothing itself — actions route through the existing update dialog and
 *   section navigation events.
 */
interface OverviewSettingsPluginApi {
	slots: {
		register(component: {
			slot: "settings.section";
			id: "overview";
			moduleUrl: "./page.tsx";
			label: string;
			icon?: string;
			order?: number;
			keywords?: readonly string[];
			availability: "always";
		}): void;
	};
}

export const name = "musepi-ui-settings-overview";
export const inject = ["slots"] as const;
export const provide = [] as const;

export function apply(ctx: OverviewSettingsPluginApi): void {
	ctx.slots.register({
		slot: "settings.section",
		id: "overview",
		moduleUrl: "./page.tsx",
		label: "总览",
		icon: "eye",
		order: -1,
		keywords: ["总览", "overview", "attention", "注意", "状态", "status"],
		availability: "always",
	});
}
