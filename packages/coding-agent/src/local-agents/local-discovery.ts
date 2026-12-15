/**
 * Local discovery import (claude, codex, gemini, opencode, kimi-code,
 * cursor, windsurf sources).
 *
 * The scan REUSES the existing discovery providers (their registry ids are
 * the source ids below): their already-enumerated context files, skills,
 * MCP servers and rules are summarized here into names+counts. No new
 * scanner is written — the runtime discovery load and this import scan are
 * two different consumers of the same enumeration (one loads into
 * sessions, the other maps into a bot package), and the boundary is
 * exactly that. Sources only enumerate the capabilities their provider
 * actually registers (gemini has no skill provider, cursor/windsurf are
 * rules+MCP only); the SOURCES rows declare that surface explicitly.
 *
 * Detection returns names and counts only, never content (OpenMausBot
 * SetupSource caliber). Rules are the exception that proves the caliber:
 * they are counted, never named (`rulesCount`, no rule names leak).
 * Content is read only on the explicit import step, and then through the
 * same conservative `parseBotPackage` gate as file imports:
 * instructions→IDENTITY, memories→SOUL, skills parked for review.
 *
 * A source whose home directory does not exist or cannot be read fails
 * explicitly (`available: false` + reason) — never a silent empty summary.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { loadCapability } from "../capability";
import { type ContextFile, contextFileCapability } from "../capability/context-file";
import { type MCPServer, mcpCapability } from "../capability/mcp";
import { type Rule, ruleCapability } from "../capability/rule";
import { type Skill, skillCapability } from "../capability/skill";
// Importing the builtin registry registers every discovery provider.
import "../discovery/builtin";

export const LOCAL_DISCOVERY_SOURCE_IDS = [
	"claude",
	"codex",
	"gemini",
	"opencode",
	"kimi-code",
	"cursor",
	"windsurf",
] as const;

export type LocalDiscoverySourceId = (typeof LOCAL_DISCOVERY_SOURCE_IDS)[number];

export interface LocalDiscoverySource {
	id: LocalDiscoverySourceId;
	/** Display name for the import UI. */
	name: string;
	/** The source home root that was probed. */
	root: string;
	/** False when the root does not exist or cannot be read (explicit fail). */
	available: boolean;
	/** Why unavailable; absent when available. */
	unavailableReason?: string;
	/** Context/instruction file names found (never their contents). */
	contextFiles: string[];
	/** Skill names found (never their bodies). */
	skills: string[];
	/** MCP server names found (never their configs). */
	tools: string[];
	/**
	 * Rule count for rules-bearing sources (cursor, windsurf). Rules are
	 * counted, never named — the summary carries no rule names. Absent on
	 * sources whose provider registers no rule capability.
	 */
	rulesCount?: number;
}

interface SourceRow {
	name: string;
	/** Home-relative root; may be multi-segment (`.config/opencode`). */
	rootName: string;
	/**
	 * Env var the provider itself reads to locate its root (claude's
	 * CLAUDE_CONFIG_DIR, kimi-code's KIMI_CODE_HOME). When a scan is
	 * redirected to an explicit home, the row's key is injected with the
	 * probed root for the load's duration so the provider enumerates that
	 * home, not the process one. Absent when the provider resolves its
	 * root from `ctx.home` (the load's home override covers those).
	 */
	envKey?: string;
	/** Which capabilities this source's provider registers. */
	context: boolean;
	skill: boolean;
	mcp: boolean;
	rules?: boolean;
}

const SOURCES: Record<LocalDiscoverySourceId, SourceRow> = {
	claude: {
		name: "Claude Code",
		rootName: ".claude",
		envKey: "CLAUDE_CONFIG_DIR",
		context: true,
		skill: true,
		mcp: true,
	},
	codex: { name: "Codex", rootName: ".codex", context: true, skill: true, mcp: true },
	gemini: { name: "Gemini CLI", rootName: ".gemini", context: true, skill: false, mcp: true },
	opencode: { name: "OpenCode", rootName: ".config/opencode", context: true, skill: true, mcp: true },
	"kimi-code": {
		name: "Kimi Code",
		rootName: ".kimi-code",
		envKey: "KIMI_CODE_HOME",
		context: false,
		skill: true,
		mcp: true,
	},
	cursor: { name: "Cursor", rootName: ".cursor", context: false, skill: false, mcp: true, rules: true },
	windsurf: { name: "Windsurf", rootName: ".codeium/windsurf", context: false, skill: false, mcp: true, rules: true },
};

function rootFor(id: LocalDiscoverySourceId, home: string): string {
	return path.join(home, SOURCES[id].rootName);
}

function isReadableDir(root: string): boolean {
	try {
		return fs.statSync(root).isDirectory();
	} catch {
		return false;
	}
}

type CapabilityResult<T> = Awaited<ReturnType<typeof loadCapability<T>>>;

interface SourceItems {
	contexts: CapabilityResult<ContextFile> | null;
	skills: CapabilityResult<Skill> | null;
	mcps: CapabilityResult<MCPServer>;
	rules: CapabilityResult<Rule> | null;
}

/**
 * Load one source's enumerated items, restricted to its provider.
 *
 * A redirected home reaches the provider two ways, per row: the load's
 * `home` override (providers resolving from `ctx.home` — most of them),
 * and the row's env key injected with the probed root (providers with
 * their own env seam — claude, kimi-code — read per load). The capability
 * TTL cache keys on cwd, so the root rides `cacheKeyExtra` whenever a
 * home is explicit: two redirected homes never serve each other's cached
 * enumeration.
 */
async function loadSourceItems(
	id: LocalDiscoverySourceId,
	options: { home?: string; cwd?: string },
): Promise<SourceItems> {
	const row = SOURCES[id];
	const home = options.home ?? os.homedir();
	const root = rootFor(id, home);
	const cwd = options.cwd ?? process.cwd();
	const envKey = options.home ? row.envKey : undefined;
	const previousEnv = envKey ? process.env[envKey] : undefined;
	if (envKey) process.env[envKey] = root;
	const base = {
		cwd,
		providers: [id],
		cacheKeyExtra: options.home ? `local-discovery:${root}` : undefined,
		...(options.home ? { home } : {}),
	};
	try {
		const [contexts, skills, mcps, rules] = await Promise.all([
			row.context ? loadCapability<ContextFile>(contextFileCapability.id, base) : Promise.resolve(null),
			row.skill ? loadCapability<Skill>(skillCapability.id, base) : Promise.resolve(null),
			loadCapability<MCPServer>(mcpCapability.id, base),
			row.rules ? loadCapability<Rule>(ruleCapability.id, base) : Promise.resolve(null),
		]);
		return { contexts, skills, mcps, rules };
	} finally {
		if (envKey) {
			if (previousEnv === undefined) delete process.env[envKey];
			else process.env[envKey] = previousEnv;
		}
	}
}

/**
 * Summarize one source by name+count only. Only names are read out of the
 * provider results — contents never leave this module on the scan path.
 */
export async function scanLocalDiscoverySource(
	id: LocalDiscoverySourceId,
	options: { home?: string; cwd?: string } = {},
): Promise<LocalDiscoverySource> {
	const home = options.home ?? os.homedir();
	const root = rootFor(id, home);
	const row = SOURCES[id];
	if (!isReadableDir(root)) {
		return {
			id,
			name: row.name,
			root,
			available: false,
			unavailableReason: `source directory does not exist or is not readable: ${root}`,
			contextFiles: [],
			skills: [],
			tools: [],
			...(row.rules ? { rulesCount: 0 } : {}),
		};
	}
	const { contexts, skills, mcps, rules } = await loadSourceItems(id, options);
	const baseName = (filePath: string): string => path.basename(filePath);
	return {
		id,
		name: row.name,
		root,
		available: true,
		contextFiles: (contexts?.items ?? []).map(item => baseName(item.path)),
		skills: (skills?.items ?? []).map(item => item.name),
		tools: (mcps.items ?? []).map(item => item.name),
		...(row.rules ? { rulesCount: (rules?.items ?? []).length } : {}),
	};
}

/**
 * Read one source's importable content — called ONLY on the explicit
 * import step, never during a scan. Returns the Grok-shaped single-JSON
 * fields the conservative parser already maps (instructions/memories/
 * skills), so the caller feeds it straight through `parseBotPackage`:
 * instructions→IDENTITY, memories→SOUL(+USER when the source carried
 * both), skills parked for review. Routines do not exist in these
 * sources; nothing is invented for them. Rules-only sources (cursor,
 * windsurf) carry no instructions/skills the gate accepts, so their
 * package is name-only by design — rules are counted at scan, never
 * imported as content here.
 */
export async function readLocalDiscoveryPackage(
	id: LocalDiscoverySourceId,
	options: { home?: string; cwd?: string } = {},
): Promise<Record<string, unknown>> {
	const home = options.home ?? os.homedir();
	const root = rootFor(id, home);
	if (!isReadableDir(root)) {
		throw new Error(`local discovery source "${id}" is unavailable: ${root} does not exist or is not readable`);
	}
	const { contexts, skills } = await loadSourceItems(id, options);
	const instructionTexts = (contexts?.items ?? [])
		.filter(item => item.level === "user")
		.map(item => item.content?.trim())
		.filter((text): text is string => Boolean(text));
	const joined = instructionTexts.join("\n\n");
	// Grok mapping homology: instructions→IDENTITY. For claude the same
	// text also reads as the working memory note (SOUL) — one source text,
	// two persona slots would double it; keep IDENTITY only and let the
	// parser's Grok branch leave SOUL empty unless the source had both.
	const pkg: Record<string, unknown> = {
		name: SOURCES[id].name,
		...(joined ? { instructions: joined } : {}),
		skills: (skills?.items ?? [])
			.filter(skill => skill.level === "user")
			.map(skill => ({
				name: skill.name,
				...(skill.frontmatter?.description ? { description: String(skill.frontmatter.description) } : {}),
				instructions: skill.content,
			}))
			.filter(skill => skill.instructions?.trim()),
	};
	return pkg;
}

/** Scan every local source, in table order. */
export async function scanLocalDiscovery(
	options: { home?: string; cwd?: string } = {},
): Promise<LocalDiscoverySource[]> {
	return Promise.all(LOCAL_DISCOVERY_SOURCE_IDS.map(id => scanLocalDiscoverySource(id, options)));
}
