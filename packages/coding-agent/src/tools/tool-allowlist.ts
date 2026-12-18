/**
 * Preset-level tool allowlist helpers.
 *
 * `tools.allow` (when present in settings, typically from a preset's
 * `settings` override) is a hard allowlist for the session's tool surface:
 * a tool name absent from it is not exposed to the model, cannot be mounted
 * under `xd://`, and is not callable from `run_code` scripts. Absent means no
 * allowlist (the full enabled slate applies, minus `tools.disabled`).
 */

export const TOOLS_ALLOW_SETTING = "tools.allow";

interface AllowlistSettingsReader {
	get(path: "tools.allow"): readonly string[] | undefined;
}

/**
 * Read the active allowlist, or `undefined` when the session has none.
 * Invalid values are treated as unset (preset validation rejects them at
 * definition time; a hand-corrupted runtime value must not break tool startup).
 */
export function getToolsAllowlist(settings: AllowlistSettingsReader): ReadonlySet<string> | undefined {
	let raw: unknown;
	try {
		raw = settings.get(TOOLS_ALLOW_SETTING);
	} catch {
		return undefined;
	}
	if (!Array.isArray(raw)) return undefined;
	const names: string[] = [];
	for (const entry of raw) {
		if (typeof entry === "string" && entry.length > 0) names.push(entry);
	}
	return new Set(names);
}

/** Whether `name` is permitted under `allowlist` (no allowlist = everything permitted). */
export function isToolAllowedByAllowlist(allowlist: ReadonlySet<string> | undefined, name: string): boolean {
	return allowlist === undefined || allowlist.has(name);
}
