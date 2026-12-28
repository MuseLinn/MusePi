/**
 * Adapt active/enabled Cordis plugins declaring `musepi.fileViewers` into both:
 * 1. `registerPanelTabPattern` (`ext:<panelSlot>`, extension priority) so
 *    `resolvePanelTabForPath` routes `musepi-open-file`, chat links, search
 *    jumps, and file-tree double-clicks straight to the plugin's right-panel tab.
 * 2. Desktop `file-viewers` registry entries so `FilePane` shows a native
 *    "Open with <label>" context-menu action, preview toolbar button, and
 *    preview card for non-text/binary formats instead of bouncing to the OS.
 */

import type { RpcClient } from "@musepi/client-core";
import { registerPanelTabPattern } from "@musepi/client-core/src/lib/resource-tabs";
import type { PluginStaticFileViewer, PluginStaticInventory } from "@musepi/pi-wire";
import { type FileViewer, registerFileViewer, VIEWER_PRIORITY } from "./file-viewers";

/** Formats that still open cleanly as editable text/JSON in FilePane while exposing "Open with <label>". */
const TEXT_SOURCE_EXTENSIONS = new Set([".json", ".cir", ".scad", ".inp", ".raw", ".txt", ".md", ".xml", ".svg"]);

export interface PluginFileViewerSource {
	readonly name: string;
	readonly enabled: boolean;
	readonly declared?: PluginStaticInventory;
}

function matchesExtension(filePathOrName: string, extensions: readonly string[]): boolean {
	const lower = (filePathOrName || "").trim().toLowerCase();
	if (!lower) return false;
	return extensions.some(ext => {
		const norm = ext.startsWith(".") ? ext.toLowerCase() : `.${ext.toLowerCase()}`;
		return lower.endsWith(norm);
	});
}

function isTextFriendlyExtension(ext: string): boolean {
	const lower = ext.toLowerCase();
	if (TEXT_SOURCE_EXTENSIONS.has(lower)) return true;
	const lastDot = lower.lastIndexOf(".");
	return lastDot > 0 && TEXT_SOURCE_EXTENSIONS.has(lower.slice(lastDot));
}

function createPluginFileViewer(
	pluginName: string,
	fv: PluginStaticFileViewer,
	extensions: readonly string[],
	priority: number,
): FileViewer {
	return {
		id: `plugin-panel:${pluginName}:${fv.panelSlot}:${priority}`,
		label: fv.label,
		panelSlot: fv.panelSlot,
		pluginName,
		priority,
		matches(input) {
			return matchesExtension(input.path || input.name, extensions);
		},
		async render(input) {
			return {
				kind: "plugin-panel",
				label: fv.label,
				panelSlot: fv.panelSlot,
				pluginName,
				filePath: input.path,
				fileName: input.name,
			};
		},
	};
}

/**
 * Pure registration helper (also directly unit-testable without RPC).
 * Returns a disposer removing every viewer and panel-tab pattern it added.
 */
export function registerPluginFileViewers(sources: readonly PluginFileViewerSource[]): () => void {
	const disposers: Array<() => void> = [];
	const seen = new Set<string>();
	for (const source of sources) {
		if (!source.enabled) continue;
		const list = source.declared?.fileViewers;
		if (!list || list.length === 0) continue;
		for (const fv of list) {
			if (!fv.panelSlot.startsWith("panel.tab.") || fv.extensions.length === 0) continue;
			const key = `${fv.panelSlot}:${fv.extensions.join(",")}`;
			if (seen.has(key)) continue;
			seen.add(key);
			const binaryExts: string[] = [];
			const textExts: string[] = [];
			for (const ext of fv.extensions) {
				const pattern = ext.startsWith(".") ? `*${ext}` : `*.${ext}`;
				disposers.push(
					registerPanelTabPattern({
						pattern,
						surfaceId: `ext:${fv.panelSlot}`,
						priority: "extension",
					}),
				);
				if (isTextFriendlyExtension(ext)) textExts.push(ext);
				else binaryExts.push(ext);
			}
			if (binaryExts.length > 0) {
				disposers.push(
					registerFileViewer(createPluginFileViewer(source.name, fv, binaryExts, VIEWER_PRIORITY.override)),
				);
			}
			if (textExts.length > 0) {
				disposers.push(
					registerFileViewer(createPluginFileViewer(source.name, fv, textExts, VIEWER_PRIORITY.fallback)),
				);
			}
		}
	}
	return () => {
		for (const dispose of disposers) dispose();
	};
}

/** Query live enabled packages and active extension modules, then register their file viewers. */
export async function syncPluginFileViewers(rpc: RpcClient): Promise<() => void> {
	const sources: PluginFileViewerSource[] = [];
	const [pkgRes, extRes] = await Promise.allSettled([
		rpc.request<{ packages?: Array<{ name?: string; enabled?: boolean; declared?: PluginStaticInventory }> }>(
			"plugins.packages",
		),
		rpc.request<{ items?: Array<{ id?: string; name?: string; state?: string; declared?: PluginStaticInventory }> }>(
			"extensions.list",
		),
	]);
	if (pkgRes.status === "fulfilled" && Array.isArray(pkgRes.value?.packages)) {
		for (const pkg of pkgRes.value.packages) {
			if (pkg?.name && pkg.declared?.fileViewers?.length) {
				sources.push({ name: pkg.name, enabled: pkg.enabled === true, declared: pkg.declared });
			}
		}
	}
	if (extRes.status === "fulfilled" && Array.isArray(extRes.value?.items)) {
		for (const item of extRes.value.items) {
			const name = item?.name || item?.id;
			if (name && item.declared?.fileViewers?.length) {
				sources.push({ name, enabled: item.state === "active", declared: item.declared });
			}
		}
	}
	return registerPluginFileViewers(sources);
}
