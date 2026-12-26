/**
 * Read-only discovery of markdown-defined agents from workspace and installed
 * plugin directories so `agentPresets.list`, `agentPresets.read`, and
 * `PresetRegistry` surface them alongside file/profile/extension presets.
 *
 * Scanned roots (first-hit deduped by normalized id):
 *   1. `<cwd>/.agents/agents/*.md` and `<cwd>/.musepi/agents/*.md` (`workspace`)
 *   2. `<home>/.gemini/config/plugins/<plugin>/agents/*.md` (`plugin:<plugin>`)
 *   3. `<home>/.musepi/plugins/<plugin>/agents/*.md` (`plugin:<plugin>`)
 *   4. `<home>/.musepi/plugins/cache/plugins/<entry>/agents/*.md` (`plugin:<plugin>`)
 *
 * Strictly reads `*.md` files directly inside `agents/` directories; missing
 * directories and unreadable or malformed files are ignored cleanly.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { parseFrontmatter } from "@musepi/pi-utils";
import { DEFAULT_PROMPT_ORDER, MODE_ID_PATTERN, type ModeDefinition } from "./resolve";

export type MarkdownAgentSource = "workspace" | `plugin:${string}`;

export interface DiscoveredMarkdownAgent {
	id: string;
	name: string;
	description?: string;
	body: string;
	source: MarkdownAgentSource;
	filePath: string;
}

const SKIP_PLUGIN_DIRS = new Set(["cache", "node_modules"]);

function sanitizeAgentId(raw: string): string {
	return raw
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9-]+/g, "-")
		.replace(/^-+|-+$/g, "");
}

function parsePluginDirName(entryName: string): string {
	// Cached marketplace plugin dirs follow `<org>___<plugin>___<version>`.
	const parts = entryName.split("___").filter(Boolean);
	if (parts.length >= 2 && parts[1]) return parts[1];
	return entryName;
}

function readAgentDir(
	agentsDir: string,
	source: MarkdownAgentSource,
	seen: Set<string>,
	out: DiscoveredMarkdownAgent[],
): void {
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(agentsDir, { withFileTypes: true });
	} catch {
		return;
	}
	const mdFiles = entries
		.filter(
			entry =>
				!entry.name.startsWith(".") && (entry.isFile() || entry.isSymbolicLink()) && entry.name.endsWith(".md"),
		)
		.sort((a, b) => a.name.localeCompare(b.name));

	for (const entry of mdFiles) {
		const filePath = path.join(agentsDir, entry.name);
		let rawContent: string;
		try {
			rawContent = fs.readFileSync(filePath, "utf8");
		} catch {
			continue;
		}
		const { frontmatter, body } = parseFrontmatter(rawContent, { location: filePath, level: "off" });
		const stem = entry.name.slice(0, -3);
		const fmName = typeof frontmatter.name === "string" && frontmatter.name.trim() ? frontmatter.name.trim() : "";
		let id = sanitizeAgentId(fmName || stem);
		if (!MODE_ID_PATTERN.test(id)) {
			id = sanitizeAgentId(stem);
		}
		if (!MODE_ID_PATTERN.test(id) || seen.has(id)) continue;

		const description =
			typeof frontmatter.description === "string" && frontmatter.description.trim()
				? frontmatter.description.trim()
				: undefined;
		seen.add(id);
		out.push({
			id,
			name: fmName || id,
			description,
			body: body.trim(),
			source,
			filePath,
		});
	}
}

function scanPluginContainer(
	containerDir: string,
	opts: { skipNames?: Set<string>; parseName?: (dirName: string) => string },
	seen: Set<string>,
	out: DiscoveredMarkdownAgent[],
): void {
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(containerDir, { withFileTypes: true });
	} catch {
		return;
	}
	const dirs = entries
		.filter(
			entry =>
				!entry.name.startsWith(".") &&
				!(opts.skipNames?.has(entry.name) ?? false) &&
				(entry.isDirectory() || entry.isSymbolicLink()),
		)
		.sort((a, b) => a.name.localeCompare(b.name));

	for (const entry of dirs) {
		const pluginName = (opts.parseName ? opts.parseName(entry.name) : entry.name).trim();
		if (!pluginName) continue;
		const agentsDir = path.join(containerDir, entry.name, "agents");
		readAgentDir(agentsDir, `plugin:${pluginName}`, seen, out);
	}
}

/**
 * Discover markdown agent presets from workspace and installed plugin roots.
 * Deduplicated by normalized id (workspace takes precedence over plugin roots).
 */
export function discoverMarkdownAgentPresets(cwd: string, homeDir: string): DiscoveredMarkdownAgent[] {
	const out: DiscoveredMarkdownAgent[] = [];
	const seen = new Set<string>();

	if (cwd) {
		readAgentDir(path.join(cwd, ".agents", "agents"), "workspace", seen, out);
		readAgentDir(path.join(cwd, ".musepi", "agents"), "workspace", seen, out);
	}

	if (homeDir) {
		// Gemini / Antigravity installed plugin agents (`~/.gemini/config/plugins/<name>/agents/*.md`)
		scanPluginContainer(path.join(homeDir, ".gemini", "config", "plugins"), {}, seen, out);
		// MusePi directly installed plugins (`~/.musepi/plugins/<name>/agents/*.md`)
		scanPluginContainer(path.join(homeDir, ".musepi", "plugins"), { skipNames: SKIP_PLUGIN_DIRS }, seen, out);
		// MusePi cached marketplace plugins (`~/.musepi/plugins/cache/plugins/<org>___<name>___<ver>/agents/*.md`)
		scanPluginContainer(
			path.join(homeDir, ".musepi", "plugins", "cache", "plugins"),
			{ parseName: parsePluginDirName },
			seen,
			out,
		);
	}

	return out;
}

/** Look up one discovered markdown agent preset by id. */
export function findMarkdownAgentPreset(id: string, cwd: string, homeDir: string): DiscoveredMarkdownAgent | undefined {
	if (!MODE_ID_PATTERN.test(id)) return undefined;
	return discoverMarkdownAgentPresets(cwd, homeDir).find(agent => agent.id === id);
}

/** Convert a discovered markdown agent into a resolvable `ModeDefinition`. */
export function markdownAgentToModeDefinition(agent: DiscoveredMarkdownAgent): ModeDefinition {
	return {
		id: agent.id,
		label: agent.name,
		description: agent.description,
		...(agent.body
			? {
					prompt: [
						{
							name: `agent:${agent.id}`,
							order: DEFAULT_PROMPT_ORDER,
							text: agent.body,
						},
					],
				}
			: {}),
	};
}
