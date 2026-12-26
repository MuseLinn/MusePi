import type { RpcClient } from "@musepi/client-core";
import type { PluginPackageEntry } from "./UnifiedPluginsView";

export interface PluginManagementToggleResult {
	ok: boolean;
	enabled?: boolean;
	error?: string;
}

export interface InstalledPluginUpdate {
	readonly name: string;
	readonly source: "npm" | "git";
	readonly spec: string;
	readonly installedVersion: string;
	readonly latestVersion?: string;
	readonly currentCommit?: string;
	readonly latestCommit?: string;
	readonly updateAvailable: boolean;
	readonly pinned?: boolean;
	readonly targetSpec: string;
	readonly error?: string;
}

export function formatUpdateRange(update: InstalledPluginUpdate): { from: string; to: string } {
	if (update.source === "git") {
		return {
			from: update.currentCommit ?? (update.installedVersion || "—"),
			to: update.latestCommit ?? "HEAD",
		};
	}
	return {
		from: update.installedVersion || "—",
		to: update.latestVersion || "latest",
	};
}

/** Check remote updates for npm- and Git-installed plugins (marketplace & local skipped). */
export async function checkPluginUpdates(
	rpc: RpcClient,
): Promise<{ checkedAt: string; updates: InstalledPluginUpdate[] }> {
	const res = await rpc.request<{ checkedAt?: string; updates?: InstalledPluginUpdate[] }>("plugins.checkUpdates", {});
	return { checkedAt: res?.checkedAt ?? "", updates: res?.updates ?? [] };
}

/** Upgrade one npm- or Git-installed plugin along its recorded source. */
export async function upgradePlugin(
	rpc: RpcClient,
	name: string,
	targetVersion?: string,
): Promise<{ ok: true; plugin: unknown; updates: InstalledPluginUpdate[] }> {
	const res = await rpc.request<{ ok: true; plugin: unknown; updates?: InstalledPluginUpdate[] }>("plugins.upgrade", {
		name,
		...(targetVersion ? { targetVersion } : {}),
	});
	return { ok: true, plugin: res?.plugin, updates: res?.updates ?? [] };
}

/**
 * Read the installed plugin package list.
 *
 * `plugins.packages` answers `{ plugins }`, and its caller in this view read
 * `{ packages }` — so a refresh after an install or uninstall received
 * `undefined`, fell back to `[]`, and replaced a populated list with nothing.
 * The shape lives here so every reader shares one answer instead of each
 * spelling the envelope from memory.
 */
export async function readPluginPackages(rpc: RpcClient): Promise<PluginPackageEntry[]> {
	const res = await rpc.request<{ plugins?: PluginPackageEntry[] }>("plugins.packages", {});
	return res?.plugins ?? [];
}

/** Package and bundle cards use one gesture while each owner persists its own enablement. */
export async function setPluginManagementEnabled(
	rpc: RpcClient,
	row: Pick<PluginPackageEntry, "name" | "management">,
	enabled: boolean,
): Promise<PluginManagementToggleResult> {
	const method = row.management === "bundle" ? "bundles.setEnabled" : "plugins.setEnabled";
	return (await rpc.request(method, { name: row.name, enabled })) as PluginManagementToggleResult;
}
