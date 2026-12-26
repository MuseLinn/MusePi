/** MusePi plugin packages use their package name as their only enablement identity. */
export type PluginEntryId = string;

/** Return the canonical enablement key for a plugin package. */
export function pluginEntryId(name: string): PluginEntryId {
	return name;
}

/** Return a bare package name, or undefined for another capability's composite ID. */
export function pluginNameOfEntryId(id: string): string | undefined {
	return id.includes(":") ? undefined : id;
}

/** Test whether a package name occurs in the disabled-package list. */
export function isPluginDisabled(disabledEntries: Iterable<string>, name: string): boolean {
	for (const entry of disabledEntries) {
		if (entry === name) return true;
	}
	return false;
}

/** Built-in optional plugins that remain disabled until explicitly enabled by the user. */
export const DEFAULT_DISABLED_PLUGINS: ReadonlySet<string> = new Set([
	"musepi-android-emulator",
	"musepi-blender",
	"musepi-cad-simulation",
]);

/**
 * Resolve the effective disabled-extension list as the deduplicated union of
 * explicit disabled entries and every plugin in {@link DEFAULT_DISABLED_PLUGINS}
 * not opted into via `enabledOptionalEntries`.
 */
export function resolveEffectiveDisabledExtensions(
	disabledEntries: readonly string[] = [],
	enabledOptionalEntries: readonly string[] = [],
): string[] {
	const optedIn = new Set(enabledOptionalEntries);
	const seen = new Set<string>();
	const out: string[] = [];
	for (const entry of disabledEntries) {
		if (seen.has(entry)) continue;
		seen.add(entry);
		out.push(entry);
	}
	for (const id of DEFAULT_DISABLED_PLUGINS) {
		if (optedIn.has(id) || seen.has(id)) continue;
		seen.add(id);
		out.push(id);
	}
	return out;
}

/** Return the disabled-package list with exactly the requested package state changed. */
export function setPluginEnabledIn(entries: readonly string[], name: string, enabled: boolean): string[] {
	const out = entries.filter(id => id !== name);
	if (!enabled) out.push(name);
	return out;
}
