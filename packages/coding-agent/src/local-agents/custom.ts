/**
 * User-registered custom local agents, stored in the ordinary settings file.
 *
 * Shape mirrors dsbot's custom entries: name / command / args array / kind
 * (acp, codex, or claude) / env whitelist. There is no shell anywhere in
 * this path: the command is an argv[0], parameters stay an array, and env
 * merges only the keys the entry itself names — a stored entry can never
 * smuggle a shell line or an ambient secret into a later spawn.
 *
 * Storage rides the existing settings surface (`localAgents.custom` in
 * settings.json) through the same get/set the settings service already
 * exposes — no second store. Validation is shared by the write route and
 * the read-back sanitize: an illegal entry is refused on write and dropped
 * (not fatal) on read.
 */
import type { LocalAgentKind } from "./registry";

export interface CustomLocalAgent {
	/** Stable id (`custom-<slug>`), minted at creation; never reused. */
	id: string;
	name: string;
	/** argv[0]: a bare program name, an absolute path, or a `~/` path. */
	command: string;
	args: string[];
	kind: LocalAgentKind;
	/** Env entries merged into the child environment (whitelist by construction). */
	env?: Record<string, string>;
}

export const CUSTOM_AGENT_MAX_NAME = 40;
export const CUSTOM_AGENT_MAX_ARGS = 32;
export const CUSTOM_AGENT_MAX_ARG_LENGTH = 512;
export const CUSTOM_AGENT_MAX_ENV_KEYS = 16;

const CUSTOM_KINDS: ReadonlySet<string> = new Set<LocalAgentKind>(["acp", "codex", "claude"]);

/** Slugify a display name into the id suffix; ids stay filesystem-safe. */
export function customAgentSlug(name: string): string {
	const slug = name
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9._-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 32);
	return slug || "agent";
}

export function customAgentId(name: string, existing: readonly CustomLocalAgent[]): string {
	const base = `custom-${customAgentSlug(name)}`;
	if (!existing.some(entry => entry.id === base)) return base;
	for (let n = 2; ; n++) {
		const candidate = `${base}-${n}`;
		if (!existing.some(entry => entry.id === candidate)) return candidate;
	}
}

function isSafeArg(value: string): boolean {
	return !value.includes("\0") && !value.includes("\n") && !value.includes("\r");
}

/**
 * Validate one raw entry (from RPC params or the settings file). Returns the
 * normalized entry, or throws with a human-readable reason. `id` may be
 * absent on create (minted by the caller against the existing set).
 */
export function validateCustomLocalAgent(raw: unknown): { entry: Omit<CustomLocalAgent, "id">; id?: string } {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		throw new Error("local agent entry must be an object");
	}
	const value = raw as Record<string, unknown>;
	const name = typeof value.name === "string" ? value.name.trim() : "";
	if (!name) throw new Error("local agent name is required");
	if (name.length > CUSTOM_AGENT_MAX_NAME) {
		throw new Error(`local agent name must be at most ${CUSTOM_AGENT_MAX_NAME} characters`);
	}
	const command = typeof value.command === "string" ? value.command.trim() : "";
	if (!command) throw new Error("local agent command is required");
	// Bare names, absolute paths and ~/ paths only — no relative paths with
	// separators (they would resolve against an arbitrary cwd at spawn).
	const isBareName = /^[A-Za-z0-9._-]+(\.(exe|cmd|bat|ps1))?$/i.test(command);
	const isAbsolute = command.startsWith("/") || /^[A-Za-z]:[\\/]/.test(command);
	if (!isBareName && !isAbsolute && !command.startsWith("~/")) {
		throw new Error("local agent command must be a program name, an absolute path, or a ~/ path");
	}
	if (/\s/.test(command)) throw new Error("local agent command must not contain spaces");
	if (command.includes('"') || command.includes("'")) {
		throw new Error("local agent command must not contain quotes");
	}
	const kindRaw = value.kind ?? "acp";
	if (typeof kindRaw !== "string" || !CUSTOM_KINDS.has(kindRaw)) {
		throw new Error("local agent kind must be one of acp, codex, claude");
	}
	const argsRaw = value.args ?? [];
	if (!Array.isArray(argsRaw)) throw new Error("local agent args must be an array of strings");
	if (argsRaw.length > CUSTOM_AGENT_MAX_ARGS) {
		throw new Error(`local agent args must have at most ${CUSTOM_AGENT_MAX_ARGS} entries`);
	}
	const args: string[] = [];
	for (const arg of argsRaw) {
		if (typeof arg !== "string" || !isSafeArg(arg) || arg.length > CUSTOM_AGENT_MAX_ARG_LENGTH) {
			throw new Error("local agent args must be strings without NUL/newline, at most 512 characters each");
		}
		args.push(arg);
	}
	let env: Record<string, string> | undefined;
	if (value.env !== undefined) {
		if (typeof value.env !== "object" || value.env === null || Array.isArray(value.env)) {
			throw new Error("local agent env must be an object of string values");
		}
		const entries = Object.entries(value.env as Record<string, unknown>);
		if (entries.length > CUSTOM_AGENT_MAX_ENV_KEYS) {
			throw new Error(`local agent env must have at most ${CUSTOM_AGENT_MAX_ENV_KEYS} keys`);
		}
		env = {};
		for (const [key, val] of entries) {
			if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof val !== "string" || !isSafeArg(val)) {
				throw new Error("local agent env keys must be identifiers with plain string values");
			}
			env[key] = val;
		}
		if (Object.keys(env).length === 0) env = undefined;
	}
	const id = typeof value.id === "string" && value.id.trim() ? value.id : undefined;
	return {
		entry: { name, command, args, kind: kindRaw as LocalAgentKind, ...(env ? { env } : {}) },
		...(id ? { id } : {}),
	};
}

/** Sanitize a stored list: valid entries survive (normalized), illegal ones
 *  drop silently — a hand-edited settings file must not break the surface. */
export function sanitizeCustomLocalAgents(raw: unknown): CustomLocalAgent[] {
	if (!Array.isArray(raw)) return [];
	const out: CustomLocalAgent[] = [];
	const seen = new Set<string>();
	for (const item of raw) {
		try {
			const { entry, id } = validateCustomLocalAgent(item);
			const finalId = id ?? customAgentId(entry.name, out);
			if (seen.has(finalId)) continue;
			seen.add(finalId);
			out.push({ id: finalId, ...entry });
		} catch {
			// dropped by design (see above)
		}
	}
	return out;
}

export function upsertCustomLocalAgent(
	list: readonly CustomLocalAgent[],
	input: unknown,
): { list: CustomLocalAgent[]; entry: CustomLocalAgent } {
	const { entry, id } = validateCustomLocalAgent(input);
	if (id !== undefined) {
		const at = list.findIndex(existing => existing.id === id);
		if (at === -1) throw new Error(`unknown local agent "${id}"`);
		const next = [...list];
		const saved = { id, ...entry };
		next[at] = saved;
		return { list: next, entry: saved };
	}
	const saved: CustomLocalAgent = { id: customAgentId(entry.name, list), ...entry };
	return { list: [...list, saved], entry: saved };
}

export function removeCustomLocalAgent(list: readonly CustomLocalAgent[], id: string): CustomLocalAgent[] {
	const at = list.findIndex(existing => existing.id === id);
	if (at === -1) throw new Error(`unknown local agent "${id}"`);
	return list.filter(existing => existing.id !== id);
}
