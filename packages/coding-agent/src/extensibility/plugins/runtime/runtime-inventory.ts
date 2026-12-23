/**
 * Extract live Cordis Fiber registration inventory from a mounted Extension instance.
 *
 * Strictly reads already-populated maps/arrays; never invokes plugin code or mutates state.
 */

import type { PluginRuntimeInventory } from "@musepi/pi-wire";
import type { Extension } from "../../extensions/types";

export function extractRuntimeInventory(extension: Extension | undefined): PluginRuntimeInventory {
	const tools = extension ? [...extension.tools.keys()].sort() : [];
	const toolViews = extension ? [...new Set(extension.toolViews.map(v => v.tool || v.moduleUrl))].sort() : [];
	const commands = extension ? [...extension.commands.keys()].sort() : [];
	const settings = extension ? [...extension.settings.keys()].sort() : [];
	const slots = extension ? [...new Set(extension.components.map(c => c.slot))].sort() : [];
	const rpc = extension ? [...extension.rpcs.keys()].sort() : [];
	const systemPromptSections = extension ? [...new Set(extension.promptSections.map(s => s.name))].sort() : [];
	const subagents = extension ? [...extension.subagents.keys()].sort() : [];
	const widgets = extension ? [...new Set(extension.widgets.map(w => w.type || w.moduleUrl))].sort() : [];
	const services = extension ? [...new Set(extension.services.map(s => s.name))].sort() : [];

	return {
		tools,
		toolViews,
		commands,
		settings,
		slots,
		rpc,
		systemPromptSections,
		subagents,
		widgets,
		services,
		counts: {
			tools: tools.length,
			toolViews: toolViews.length,
			commands: commands.length,
			settings: settings.length,
			slots: slots.length,
			rpc: rpc.length,
			systemPromptSections: systemPromptSections.length,
			subagents: subagents.length,
			widgets: widgets.length,
			services: services.length,
		},
	};
}
