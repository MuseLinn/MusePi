/**
 * Local discovery import (MVP: claude + codex sources only).
 *
 * The scan REUSES the existing discovery providers (`claude` priority 80,
 * `codex` priority 70 — `discovery/claude.ts`, `discovery/codex.ts`): their
 * already-enumerated skills/context items are summarized here into
 * names+counts. No new scanner is written — the runtime discovery load and
 * this import scan are two different consumers of the same enumeration
 * (one loads into sessions, the other maps into a bot package), and the
 * boundary is exactly that.
 *
 * Detection returns names and counts only, never content (OpenMausBot
 * SetupSource caliber). Content is read only on the explicit import step,
 * and then through the same conservative `parseBotPackage` gate as file
 * imports: instructions→IDENTITY, memories→SOUL, skills parked for review.
 *
 * A source whose home directory does not exist or cannot be read fails
 * explicitly (`available: false` + reason) — never a silent empty summary.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { loadCapability } from "../capability";
import { type ContextFile, contextFileCapability } from "../capability/context-file";
import { type Skill, skillCapability } from "../capability/skill";
// Importing the builtin registry registers every discovery provider.
import "../discovery/builtin";

export type LocalDiscoverySourceId = "claude" | "codex";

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
}

const SOURCES: Record<LocalDiscoverySourceId, { name: string; rootName: string }> = {
	claude: { name: "Claude Code", rootName: ".claude" },
	codex: { name: "Codex", rootName: ".codex" },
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

/**
 * Summarize one source by name+count only. `loadCapability` runs the
 * provider restricted to this source id; only names are read out of the
 * result — contents never leave this module on the scan path.
 */
export async function scanLocalDiscoverySource(
	id: LocalDiscoverySourceId,
	options: { home?: string; cwd?: string } = {},
): Promise<LocalDiscoverySource> {
	const home = options.home ?? os.homedir();
	const root = rootFor(id, home);
	if (!isReadableDir(root)) {
		return {
			id,
			name: SOURCES[id].name,
			root,
			available: false,
			unavailableReason: `source directory does not exist or is not readable: ${root}`,
			contextFiles: [],
			skills: [],
		};
	}
	const cwd = options.cwd ?? process.cwd();
	// The claude provider resolves its user root from CLAUDE_CONFIG_DIR (its
	// own env seam, read per load); an explicit home is injected through it
	// for the duration of the load so a redirected scan enumerates that
	// home, not the process one.
	const previousClaudeDir = process.env.CLAUDE_CONFIG_DIR;
	if (options.home) process.env.CLAUDE_CONFIG_DIR = root;
	let contexts: Awaited<ReturnType<typeof loadCapability<ContextFile>>>;
	let skills: Awaited<ReturnType<typeof loadCapability<Skill>>>;
	try {
		[contexts, skills] = await Promise.all([
			loadCapability<ContextFile>(contextFileCapability.id, {
				cwd,
				providers: [id],
				// The capability TTL cache keys on cwd, not on the injected
				// CLAUDE_CONFIG_DIR; carry the root so two redirected homes
				// never serve each other's cached enumeration.
				cacheKeyExtra: options.home ? `local-discovery:${root}` : undefined,
			}),
			loadCapability<Skill>(skillCapability.id, {
				cwd,
				providers: [id],
				cacheKeyExtra: options.home ? `local-discovery:${root}` : undefined,
			}),
		]);
	} finally {
		if (options.home) {
			if (previousClaudeDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
			else process.env.CLAUDE_CONFIG_DIR = previousClaudeDir;
		}
	}
	const baseName = (filePath: string): string => path.basename(filePath);
	return {
		id,
		name: SOURCES[id].name,
		root,
		available: true,
		contextFiles: (contexts.items ?? []).map(item => baseName(item.path)),
		skills: (skills.items ?? []).map(item => item.name),
	};
}

/**
 * Read one source's importable content — called ONLY on the explicit
 * import step, never during a scan. Returns the Grok-shaped single-JSON
 * fields the conservative parser already maps (instructions/memories/
 * skills), so the caller feeds it straight through `parseBotPackage`:
 * instructions→IDENTITY, memories→SOUL(+USER when the source carried
 * both), skills parked for review. Routines do not exist in these
 * sources; nothing is invented for them.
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
	const cwd = options.cwd ?? process.cwd();
	const previousClaudeDir = process.env.CLAUDE_CONFIG_DIR;
	if (options.home) process.env.CLAUDE_CONFIG_DIR = root;
	let contexts: Awaited<ReturnType<typeof loadCapability<ContextFile>>>;
	let skills: Awaited<ReturnType<typeof loadCapability<Skill>>>;
	try {
		[contexts, skills] = await Promise.all([
			loadCapability<ContextFile>(contextFileCapability.id, {
				cwd,
				providers: [id],
				cacheKeyExtra: options.home ? `local-discovery:${root}` : undefined,
			}),
			loadCapability<Skill>(skillCapability.id, {
				cwd,
				providers: [id],
				cacheKeyExtra: options.home ? `local-discovery:${root}` : undefined,
			}),
		]);
	} finally {
		if (options.home) {
			if (previousClaudeDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
			else process.env.CLAUDE_CONFIG_DIR = previousClaudeDir;
		}
	}
	const instructionTexts = (contexts.items ?? [])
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
		skills: (skills.items ?? [])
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

/** Scan both MVP sources (claude, codex), in that order. */
export async function scanLocalDiscovery(
	options: { home?: string; cwd?: string } = {},
): Promise<LocalDiscoverySource[]> {
	return Promise.all([scanLocalDiscoverySource("claude", options), scanLocalDiscoverySource("codex", options)]);
}
