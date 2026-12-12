import { EXTENSION_HOST_MODULES, type ExtensionHostModuleKey } from "@musepi/collab-proto/extension-host-modules";

/**
 * The compiled-plugin host-module table (mechanism; the concrete supplier
 * table lives in the desktop shell's `lib/host-modules.ts`, which registers
 * its instances here at module load). The artifact compiler rewrites each
 * matching plugin import to `window.MusePiHostModules[key]`, so plugin and
 * shell share one React context and one module-level store instead of a
 * bundled copy.
 */
const hostModules: Partial<Record<ExtensionHostModuleKey, unknown>> = {};

/**
 * Bind one instance into the published table.
 *
 * The compiler throws for a key with no instance, so a module whose import
 * would be circular registers itself instead of appearing in the literal.
 */
export function registerHostModule(key: ExtensionHostModuleKey, value: unknown): void {
	hostModules[key] = value;
}

/**
 * Publish the table for compiled plugins. The two pre-table globals stay
 * aliases of the same namespace objects so already-compiled bundles keep
 * reading the host's context rather than a copy.
 */
export function exposeHostModules(): void {
	if (typeof window === "undefined") return;
	const target = window as unknown as {
		MusePiHostModules: Record<ExtensionHostModuleKey, unknown>;
		MusePiPromptDialog: unknown;
		MusePiManagedBrowserHost: unknown;
	};
	// Every key is bound by the time this runs: the shell imports `slot-host`,
	// which registers itself before calling this. Missing entries are a broken
	// supplier contract and must fail at publish, not at a later plugin import.
	// slot-host publishes this table and the composer pulls slot-host in, so
	// both bind themselves during their own evaluation.
	const selfRegistering = new Set(["slot-host", "composer"]);
	const missing = EXTENSION_HOST_MODULES.filter(({ key }) => !selfRegistering.has(key) && !(key in hostModules)).map(
		({ key }) => key,
	);
	if (missing.length > 0) {
		throw new Error(`MusePiHostModules is missing ${missing.map(key => `"${key}"`).join(", ")}`);
	}
	target.MusePiHostModules = hostModules as Record<ExtensionHostModuleKey, unknown>;
	target.MusePiPromptDialog = hostModules["prompt-dialog"];
	target.MusePiManagedBrowserHost = hostModules["managed-browser-host"];
}
