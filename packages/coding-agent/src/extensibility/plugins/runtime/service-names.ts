/**
 * The names of the services this host mounts, split by lifetime.
 *
 * One list would be enough if every service died with a session. They do not:
 * `settings`, `credentials`, `memory` and `hmr` describe the process, and dsh
 * mounts each once on the application context. A bus that installed its own copy
 * would give two sessions two settings ledgers, and a host plugin's `hmr` would
 * be a second instance behind a bridge.
 *
 * So the split is stated here, once, and both consumers read it:
 *
 * - `host-root.ts` isolates the session names per bus, so two sessions can each
 *   own `tools` without one of them being refused as a duplicate;
 * - `plugin-api.ts` mounts the matching service classes, root set and session
 *   set, and injects the union into a plugin fiber (a plugin may inject either).
 *
 * Keep the session list in step with the classes in `plugin-api.ts`;
 * `service-names.test.ts` fails when they drift.
 */

/** Process-level services: mounted on the root, inherited by every bus. */
export const ROOT_SERVICE_NAMES = ["settings", "credentials", "memory", "hmr"] as const;

/** Per-bus services: each plugin bus owns its instance. */
export const SESSION_SERVICE_NAMES = [
	"tools",
	"commands",
	"systemPrompt",
	"subagents",
	"workingDirectory",
	"slots",
	"rpc",
	"skins",
	"destinations",
	"magicKeywords",
	"sessionActions",
	"toolManagement",
	"skills",
	"compaction",
	"providers",
	"flags",
	"search",
	"session",
	"ui",
	"files",
	"services",
	"modes",
	"designSystems",
	"mediaProviders",
	"agent",
] as const;

/** Everything a plugin fiber may `inject`. */
export const PLUGIN_SERVICE_NAMES = [...ROOT_SERVICE_NAMES, ...SESSION_SERVICE_NAMES] as const;
