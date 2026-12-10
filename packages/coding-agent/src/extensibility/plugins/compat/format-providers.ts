/**
 * **Track B compatibility:** foreign package formats as `compat` providers.
 *
 * The install report answers one question: after the package manager wrote this
 * package, what does this host actually have?  For a MusePi/omp/pi package the
 * `extensions` block answers it.  A package built for another harness — Agent
 * Plugins, Claude Code, Codex — declares its surfaces in its own manifest, and
 * without these providers the report can only say "runnable" while saying
 * nothing about the skills, MCP servers or hooks the person just installed.
 *
 * Each provider reads the declaration and stops there: no component is loaded,
 * no path is executed, no patch is applied.  `undefined` means "this package is
 * not in my format", which is the registry's normal answer for most packages.
 *
 * The shape every provider returns is one {@link CompatFormatSummary}; the
 * provider's registry id is the format id.  Field vocabulary is deliberately
 * small (name/version/declared/problem) because the report renders it as one
 * sentence, not as a schema dump.
 */

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { classifyAgentPluginRoot } from "../../../discovery/agent-plugin-format";
import type { CompatProvider } from "../services/compat-service";

/** One foreign format a package declares, as far as a static read can tell. */
export interface CompatFormatSummary {
	/** Registry id of the format, e.g. `"claude-plugin"`. */
	readonly format: string;
	/** Manifest's own name, when it publishes one. */
	readonly name?: string;
	readonly version?: string;
	readonly description?: string;
	/**
	 * Surfaces the package declares, in the format's own words:
	 * `skills`, `mcp`, `hooks`, `commands`, `tools`, `extensions`, `icon`.
	 * Presence means "declared or conventionally present", never "validated".
	 */
	readonly declared: readonly string[];
	/**
	 * Why the declaration cannot be used as written (fatal for this format).
	 * Non-fatal spec warnings are not reported here: they belong to the
	 * discovery surface that loads the components, and showing them as "the
	 * declaration has a problem" would make a working package look broken.
	 * Presence does not change the install verdict by itself: the package may
	 * still load through another route, and the report says both facts.
	 */
	readonly problem?: string;
}

/** Whether `dir` contains a directory named `name` (best effort). */
async function hasDirectory(dir: string, name: string): Promise<boolean> {
	try {
		return (await fs.stat(path.join(dir, name))).isDirectory();
	} catch {
		return false;
	}
}

/** Whether `dir` contains a regular file named `name` (best effort). */
async function hasFile(dir: string, name: string): Promise<boolean> {
	try {
		return (await fs.stat(path.join(dir, name))).isFile();
	} catch {
		return false;
	}
}

/** Read one JSON object from `dir/name`, or undefined when absent/malformed. */
async function readJsonObject(dir: string, name: string): Promise<Record<string, unknown> | undefined> {
	try {
		const parsed: unknown = await Bun.file(path.join(dir, name)).json();
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
		return parsed as Record<string, unknown>;
	} catch {
		return undefined;
	}
}

function stringField(source: Record<string, unknown> | undefined, key: string): string | undefined {
	const value = source?.[key];
	return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

/** A manifest value that may be one path or a list of paths. */
function declaredPaths(value: unknown): string[] {
	if (typeof value === "string") return value.trim().length > 0 ? [value] : [];
	if (!Array.isArray(value)) return [];
	return value.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0);
}

/**
 * Agent Plugins 1.0.0: a root `plugin.json` that targets the standard's schema.
 *
 * Classification is the discovery module's own, so the report and the loader
 * cannot disagree about whether a root is governed by the standard.  A root
 * that does not target it answers `undefined` rather than "empty": legacy
 * conventions may still apply, and this provider speaks only for the standard.
 */
export const agentPluginsFormatProvider: CompatProvider<CompatFormatSummary | undefined> = {
	id: "agent-plugins",
	async describe(dir) {
		const status = await classifyAgentPluginRoot(dir);
		if (status.kind === "none") return undefined;
		if (status.kind === "invalid") {
			return { format: "agent-plugins", declared: [], problem: status.reason };
		}
		const declared: string[] = [];
		if (await hasDirectory(status.realRoot, "skills")) declared.push("skills");
		if (await hasFile(status.realRoot, "mcp.json")) declared.push("mcp");
		return {
			format: "agent-plugins",
			name: status.manifest.name,
			...(status.manifest.version === undefined ? {} : { version: status.manifest.version }),
			...(status.manifest.description === undefined ? {} : { description: status.manifest.description }),
			declared,
		};
	},
};

/**
 * Claude Code package: `.claude-plugin/plugin.json` plus directory conventions.
 *
 * The manifest may name skill/command/MCP paths; hooks and tools are directory
 * conventions (`hooks/<event>/`, `tools/`).  Only presence is reported — the
 * Claude providers validate and load these when a session actually discovers
 * them, and duplicating that here would create a second set of rules.
 */
export const claudePluginFormatProvider: CompatProvider<CompatFormatSummary | undefined> = {
	id: "claude-plugin",
	async describe(dir) {
		const manifest = await readJsonObject(dir, path.join(".claude-plugin", "plugin.json"));
		if (manifest === undefined) return undefined;
		const declared: string[] = [];
		if (declaredPaths(manifest.skills).length > 0 || (await hasDirectory(dir, "skills"))) declared.push("skills");
		if (
			declaredPaths(manifest.commands).length > 0 ||
			declaredPaths(manifest["slash-commands"]).length > 0 ||
			(await hasDirectory(dir, "commands"))
		) {
			declared.push("commands");
		}
		if (manifest.mcpServers !== undefined || (await hasFile(dir, ".mcp.json"))) declared.push("mcp");
		if (await hasDirectory(dir, path.join("hooks"))) declared.push("hooks");
		if (await hasDirectory(dir, path.join("tools"))) declared.push("tools");
		return {
			format: "claude-plugin",
			...(stringField(manifest, "name") === undefined ? {} : { name: stringField(manifest, "name") }),
			...(stringField(manifest, "version") === undefined ? {} : { version: stringField(manifest, "version") }),
			...(stringField(manifest, "description") === undefined
				? {}
				: { description: stringField(manifest, "description") }),
			declared,
		};
	},
};

/**
 * Codex package: `.codex-plugin/plugin.json` (display metadata) plus `skills/`.
 *
 * Nothing in this format is executed by this host, which the report states by
 * listing only what the package declares — no `extensions` entry is invented.
 */
export const codexPluginFormatProvider: CompatProvider<CompatFormatSummary | undefined> = {
	id: "codex-plugin",
	async describe(dir) {
		const manifest = await readJsonObject(dir, path.join(".codex-plugin", "plugin.json"));
		if (manifest === undefined) return undefined;
		const declared: string[] = [];
		if (await hasDirectory(dir, "skills")) declared.push("skills");
		const display = manifest.interface;
		const iface = display !== null && typeof display === "object" ? (display as Record<string, unknown>) : undefined;
		if (stringField(iface, "logo") !== undefined) declared.push("icon");
		return {
			format: "codex-plugin",
			...(stringField(manifest, "name") === undefined ? {} : { name: stringField(manifest, "name") }),
			...(stringField(manifest, "version") === undefined ? {} : { version: stringField(manifest, "version") }),
			...(stringField(iface, "shortDescription") === undefined
				? {}
				: { description: stringField(iface, "shortDescription") }),
			declared,
		};
	},
};

/**
 * MusePi / omp / pi package manifest: the `extensions` block the session loader
 * mounts.
 *
 * Only `omp` and `pi` count as foreign here. A `musepi` block is this host's
 * own manifest and is described by the report's entry check; listing it as a
 * foreign format would tell a native plugin author they installed something
 * foreign. The first foreign block that declares entries wins, matching the
 * loader's manifest authority; a package with none answers `undefined`.
 */
export const piManifestFormatProvider: CompatProvider<CompatFormatSummary | undefined> = {
	id: "pi-manifest",
	async describe(dir) {
		const manifest = await readJsonObject(dir, "package.json");
		if (manifest === undefined) return undefined;
		const native = manifest.musepi;
		if (native !== null && typeof native === "object" && !Array.isArray(native)) {
			if (declaredPaths((native as Record<string, unknown>).extensions).length > 0) return undefined;
		}
		for (const block of ["omp", "pi"] as const) {
			const value = manifest[block];
			if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
			const entries = declaredPaths((value as Record<string, unknown>).extensions);
			if (entries.length === 0) continue;
			return {
				format: "pi-manifest",
				...(stringField(manifest, "name") === undefined ? {} : { name: stringField(manifest, "name") }),
				...(stringField(manifest, "version") === undefined ? {} : { version: stringField(manifest, "version") }),
				...(stringField(manifest, "description") === undefined
					? {}
					: { description: stringField(manifest, "description") }),
				declared: ["extensions"],
			};
		}
		return undefined;
	},
};

/** Every foreign-format provider the host registers today, in report order. */
export const formatCompatProviders = [
	agentPluginsFormatProvider,
	claudePluginFormatProvider,
	codexPluginFormatProvider,
	piManifestFormatProvider,
] as const;
