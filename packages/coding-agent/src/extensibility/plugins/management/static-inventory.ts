/**
 * Pure filesystem/JSON static declaration inventory for an installed plugin.
 *
 * NEVER imports or executes plugin code. Safe to run during install, link,
 * list, doctor, and Capability Center browsing.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import * as path from "node:path";
import type { PluginStaticFileViewer, PluginStaticInventory } from "@musepi/pi-wire";
import type { SlotScanResult } from "./slot-static-scanner";

export interface BuildStaticInventoryInput {
	readonly pluginPath: string;
	readonly packageJson?: Record<string, unknown>;
	readonly extensionEntries?: readonly string[];
	readonly slotScan?: SlotScanResult;
	readonly isHostedSlot: (slot: string) => boolean;
}

function safeReadJson(filePath: string): Record<string, unknown> | undefined {
	if (!existsSync(filePath)) return undefined;
	try {
		const parsed = JSON.parse(readFileSync(filePath, "utf8"));
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: undefined;
	} catch {
		return undefined;
	}
}

function listDirSafe(dir: string): string[] {
	if (!existsSync(dir)) return [];
	try {
		return readdirSync(dir);
	} catch {
		return [];
	}
}

function isFile(p: string): boolean {
	try {
		return existsSync(p) && statSync(p).isFile();
	} catch {
		return false;
	}
}

function isDir(p: string): boolean {
	try {
		return existsSync(p) && statSync(p).isDirectory();
	} catch {
		return false;
	}
}

function collectSkills(pluginPath: string, manifestJson?: Record<string, unknown>): string[] {
	const found = new Set<string>();
	const scanSkillsDir = (relDir: string) => {
		const full = path.join(pluginPath, relDir);
		if (!isDir(full)) return;
		for (const entry of listDirSafe(full)) {
			const skillDir = path.join(full, entry);
			if (isDir(skillDir) && isFile(path.join(skillDir, "SKILL.md"))) {
				found.add(entry);
			} else if (entry.endsWith(".md") && entry.toLowerCase() === "skill.md") {
				found.add(path.basename(full));
			}
		}
	};
	scanSkillsDir("skills");
	const declared = manifestJson?.skills;
	if (typeof declared === "string") {
		scanSkillsDir(declared);
	} else if (Array.isArray(declared)) {
		for (const item of declared) {
			if (typeof item === "string") scanSkillsDir(item);
		}
	}
	return [...found].sort();
}

function collectMdBasenames(dir: string): string[] {
	if (!isDir(dir)) return [];
	return listDirSafe(dir)
		.filter(name => name.endsWith(".md") && isFile(path.join(dir, name)))
		.map(name => name.slice(0, -3))
		.sort();
}

function collectMcpServers(pluginPath: string, pluginJson?: Record<string, unknown>): string[] {
	const found = new Set<string>();
	const extract = (obj: Record<string, unknown> | undefined) => {
		if (!obj) return;
		const map =
			obj.mcpServers && typeof obj.mcpServers === "object" && !Array.isArray(obj.mcpServers)
				? (obj.mcpServers as Record<string, unknown>)
				: undefined;
		if (map) {
			for (const key of Object.keys(map)) found.add(key);
		}
	};
	for (const rel of ["mcp.json", ".mcp.json", "mcp_config.json"]) {
		extract(safeReadJson(path.join(pluginPath, rel)));
	}
	extract(pluginJson);
	return [...found].sort();
}

function collectHooks(pluginPath: string): string[] {
	const found = new Set<string>();
	const hooksJson = safeReadJson(path.join(pluginPath, "hooks.json"));
	if (hooksJson) {
		const container =
			hooksJson.hooks && typeof hooksJson.hooks === "object" && !Array.isArray(hooksJson.hooks)
				? (hooksJson.hooks as Record<string, unknown>)
				: hooksJson;
		for (const [k, v] of Object.entries(container)) {
			if (k === "$schema" || k === "description" || k === "version") continue;
			if (Array.isArray(v)) {
				found.add(`${k}(${v.length})`);
			} else if (v && typeof v === "object") {
				found.add(k);
			}
		}
	}
	const hooksDir = path.join(pluginPath, "hooks");
	if (isDir(hooksDir)) {
		for (const entry of listDirSafe(hooksDir)) {
			const full = path.join(hooksDir, entry);
			if (isFile(full) || isDir(full)) found.add(entry);
		}
	}
	return [...found].sort();
}

function collectCommands(pluginPath: string, pluginJson?: Record<string, unknown>): string[] {
	const found = new Set<string>(collectMdBasenames(path.join(pluginPath, "commands")));
	const declared = pluginJson?.commands;
	if (Array.isArray(declared)) {
		for (const item of declared) {
			if (typeof item === "string") found.add(item);
			else if (item && typeof item === "object" && typeof (item as { name?: unknown }).name === "string") {
				found.add((item as { name: string }).name);
			}
		}
	}
	return [...found].sort();
}

function collectAssets(
	pluginPath: string,
	pkg?: Record<string, unknown>,
	pluginJson?: Record<string, unknown>,
): string[] {
	const found = new Set<string>();
	const assetsDir = path.join(pluginPath, "assets");
	if (isDir(assetsDir)) {
		for (const entry of listDirSafe(assetsDir)) {
			if (isFile(path.join(assetsDir, entry))) found.add(entry);
		}
	}
	for (const candidate of [
		(pkg?.musepi as Record<string, unknown> | undefined)?.icon,
		pluginJson?.logo,
		pluginJson?.icon,
	]) {
		if (typeof candidate === "string" && candidate.trim() !== "") {
			found.add(path.basename(candidate.trim()));
		}
	}
	return [...found].sort();
}

const MAX_SUGGESTED_PROMPTS = 8;

function collectSuggestedPrompts(pkg?: Record<string, unknown>, pluginJson?: Record<string, unknown>): string[] {
	const seen = new Set<string>();
	const candidates: unknown[] = [
		pluginJson?.suggestedPrompts,
		(pkg?.musepi as Record<string, unknown> | undefined)?.suggestedPrompts,
		(pkg?.omp as Record<string, unknown> | undefined)?.suggestedPrompts,
		(pkg?.pi as Record<string, unknown> | undefined)?.suggestedPrompts,
	];
	for (const list of candidates) {
		if (!Array.isArray(list)) continue;
		for (const raw of list) {
			if (typeof raw !== "string") continue;
			const trimmed = raw.trim();
			if (!trimmed || seen.has(trimmed)) continue;
			seen.add(trimmed);
			if (seen.size >= MAX_SUGGESTED_PROMPTS) return [...seen];
		}
	}
	return [...seen];
}

function normalizeFileViewerExtension(raw: string): string | null {
	const trimmed = raw.trim().toLowerCase();
	if (!trimmed) return null;
	const normalized = trimmed.startsWith(".") ? trimmed : `.${trimmed}`;
	if (!/^\.[a-z0-9][a-z0-9._-]*$/i.test(normalized)) return null;
	return normalized;
}

function collectFileViewers(pkg?: Record<string, unknown>): PluginStaticFileViewer[] {
	const declared = (pkg?.musepi as Record<string, unknown> | undefined)?.fileViewers;
	if (!Array.isArray(declared)) return [];
	const out: PluginStaticFileViewer[] = [];
	const seen = new Set<string>();
	for (const entry of declared) {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
		const rec = entry as Record<string, unknown>;
		const label = typeof rec.label === "string" ? rec.label.trim() : "";
		const panelSlot = typeof rec.panelSlot === "string" ? rec.panelSlot.trim() : "";
		if (!label || !panelSlot.startsWith("panel.tab.") || !Array.isArray(rec.extensions)) continue;
		const exts = [
			...new Set(
				rec.extensions
					.filter((v): v is string => typeof v === "string")
					.map(normalizeFileViewerExtension)
					.filter((v): v is string => v !== null),
			),
		];
		if (exts.length === 0) continue;
		const key = `${panelSlot}:${exts.join(",")}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({ extensions: exts, label, panelSlot });
	}
	return out;
}

function detectManifests(
	pluginPath: string,
	pkg?: Record<string, unknown>,
	pluginJson?: Record<string, unknown>,
): string[] {
	const manifests: string[] = [];
	if (pkg?.musepi && typeof pkg.musepi === "object") manifests.push("musepi-cordis");
	if (pluginJson) {
		const schema = typeof pluginJson.$schema === "string" ? pluginJson.$schema : "";
		if (schema.includes("agent-plugins.org") || schema.includes("1.0.0")) manifests.push("agent-plugins@1.0.0");
		else manifests.push("plugin.json");
	}
	if (existsSync(path.join(pluginPath, ".claude-plugin", "plugin.json"))) manifests.push("claude-plugin");
	if (existsSync(path.join(pluginPath, ".codex-plugin", "plugin.json"))) manifests.push("codex-plugin");
	if ((pkg?.pi && typeof pkg.pi === "object") || (pkg?.omp && typeof pkg.omp === "object")) {
		manifests.push("pi-manifest");
	}
	if ((pkg?.dsh as Record<string, unknown> | undefined)?.bundle) manifests.push("dsh-bundle");
	return manifests;
}

export function buildPluginStaticInventory(input: BuildStaticInventoryInput): PluginStaticInventory {
	const { pluginPath, packageJson, extensionEntries = [], slotScan, isHostedSlot } = input;
	const pluginJson = safeReadJson(path.join(pluginPath, "plugin.json"));
	const claudeJson = safeReadJson(path.join(pluginPath, ".claude-plugin", "plugin.json"));
	const manifests = detectManifests(pluginPath, packageJson, pluginJson);

	const skills = collectSkills(pluginPath, claudeJson ?? pluginJson);
	const agents = collectMdBasenames(path.join(pluginPath, "agents"));
	const rules = collectMdBasenames(path.join(pluginPath, "rules"));
	const commands = collectCommands(pluginPath, pluginJson);
	const mcpServers = collectMcpServers(pluginPath, pluginJson);
	const hooks = collectHooks(pluginPath);
	const extensions = [...new Set(extensionEntries)];

	const slotItems = [...new Set(slotScan?.slots ?? [])].sort().map(name => ({
		name,
		hosted: isHostedSlot(name),
	}));

	const uiModuleSet = new Set<string>(slotScan?.uiModules ?? []);
	const uiDir = path.join(pluginPath, "ui");
	if (isDir(uiDir)) {
		for (const f of listDirSafe(uiDir)) {
			if (f.endsWith(".html") && isFile(path.join(uiDir, f))) uiModuleSet.add(`ui/${f}`);
		}
	}
	const uiModules = [...uiModuleSet].sort();
	const assets = collectAssets(pluginPath, packageJson, pluginJson);
	const suggestedPrompts = collectSuggestedPrompts(packageJson, pluginJson);
	const fileViewers = collectFileViewers(packageJson);

	return {
		manifests,
		counts: {
			skills: skills.length,
			agents: agents.length,
			rules: rules.length,
			commands: commands.length,
			mcpServers: mcpServers.length,
			hooks: hooks.length,
			extensions: extensions.length,
			slots: slotItems.length,
			uiModules: uiModules.length,
			assets: assets.length,
		},
		items: {
			skills,
			agents,
			rules,
			commands,
			mcpServers,
			hooks,
			extensions,
			slots: slotItems,
			uiModules,
			assets,
		},
		dynamicSlotCalls: slotScan?.dynamicSlotCalls ?? 0,
		...(suggestedPrompts.length > 0 ? { suggestedPrompts } : {}),
		...(fileViewers.length > 0 ? { fileViewers } : {}),
	};
}
