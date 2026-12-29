/**
 * Extract live Cordis Fiber registration inventory from a mounted Extension instance.
 *
 * Strictly reads already-populated maps/arrays; never invokes plugin code or mutates state.
 */

import type {
	PluginRuntimeCommandSummary,
	PluginRuntimeInventory,
	PluginRuntimePromptSectionSummary,
	PluginRuntimeSlotSummary,
	PluginRuntimeToolSummary,
	PluginRuntimeToolViewSummary,
	PluginRuntimeWidgetSummary,
} from "@musepi/pi-wire";
import type { Extension } from "../../extensions/types";
import { estimateTextTokens } from "../../token-budget";

function estimateToolTokens(name: string, description: string | undefined, parameters: unknown): number {
	const base = description ? `${name}: ${description}` : name;
	let schemaText = "";
	if (parameters !== undefined) {
		try {
			schemaText = JSON.stringify(parameters);
		} catch {
			schemaText = "";
		}
	}
	return estimateTextTokens(schemaText ? `${base}\n${schemaText}` : base);
}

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

	const toolDetails: PluginRuntimeToolSummary[] = extension
		? tools.map(name => {
				const registered = extension.tools.get(name);
				const def = registered?.definition;
				const label = def?.label?.trim() || undefined;
				const description = def?.description?.trim() || undefined;
				const tokens = estimateToolTokens(name, description, def?.parameters);
				return {
					name,
					...(label ? { label } : {}),
					...(description ? { description } : {}),
					...(tokens > 0 ? { tokens } : {}),
				};
			})
		: [];

	const slotMap = new Map<string, PluginRuntimeSlotSummary>();
	if (extension) {
		for (const comp of extension.components) {
			if (!slotMap.has(comp.slot)) {
				slotMap.set(comp.slot, {
					slot: comp.slot,
					...(comp.label ? { label: comp.label } : {}),
					...(comp.availability ? { availability: comp.availability } : {}),
				});
			}
		}
	}
	const slotDetails = slots.map(slot => slotMap.get(slot) ?? { slot });

	const toolViewMap = new Map<string, PluginRuntimeToolViewSummary>();
	if (extension) {
		for (const view of extension.toolViews) {
			const key = view.tool || view.moduleUrl;
			if (!toolViewMap.has(key)) {
				toolViewMap.set(key, {
					tool: key,
					...(view.label ? { label: view.label } : {}),
				});
			}
		}
	}
	const toolViewDetails = toolViews.map(tool => toolViewMap.get(tool) ?? { tool });

	const widgetMap = new Map<string, PluginRuntimeWidgetSummary>();
	if (extension) {
		for (const w of extension.widgets) {
			const key = w.type || w.moduleUrl;
			if (!widgetMap.has(key)) {
				widgetMap.set(key, {
					type: key,
					...(w.label ? { label: w.label } : {}),
				});
			}
		}
	}
	const widgetDetails = widgets.map(type => widgetMap.get(type) ?? { type });

	const commandDetails: PluginRuntimeCommandSummary[] = extension
		? commands.map(name => {
				const cmd = extension.commands.get(name);
				const description = cmd?.description?.trim() || undefined;
				return { name, ...(description ? { description } : {}) };
			})
		: [];

	const promptTokens = new Map<string, number>();
	if (extension) {
		for (const sec of extension.promptSections) {
			// Never invoke dynamic PromptText callbacks during inspection.
			const text = typeof sec.text === "string" ? sec.text : "";
			if (text) promptTokens.set(sec.name, (promptTokens.get(sec.name) ?? 0) + estimateTextTokens(text));
		}
	}
	const promptSectionDetails: PluginRuntimePromptSectionSummary[] = systemPromptSections.map(name => ({
		name,
		...(promptTokens.get(name) ? { tokens: promptTokens.get(name) } : {}),
	}));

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
		...(toolDetails.length > 0 ? { toolDetails } : {}),
		...(slotDetails.length > 0 ? { slotDetails } : {}),
		...(toolViewDetails.length > 0 ? { toolViewDetails } : {}),
		...(widgetDetails.length > 0 ? { widgetDetails } : {}),
		...(commandDetails.length > 0 ? { commandDetails } : {}),
		...(promptSectionDetails.length > 0 ? { promptSectionDetails } : {}),
	};
}
