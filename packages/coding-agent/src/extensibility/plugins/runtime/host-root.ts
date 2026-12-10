/**
 * The process's Cordis root: the one context every bus hangs under.
 *
 * DSH's `app-boot` mounts the Loader on the application context, so a
 * process-level service exists once and every agent reads it by inheritance.
 * MusePi had no such object — each plugin bus was a root of its own — which is
 * why process-level services (`settings`, `credentials`, `memory`, `hmr`) were
 * constructed once per bus and why host code needed a parallel registry to read
 * what a host plugin published.
 *
 * The root is deliberately *only* the process-level services, not a plugin bus:
 *
 * ```
 * root                 settings, credentials, memory, hmr
 *  ├─ host scope       host-scope plugins + the session-facing services
 *  └─ session scope    one per (cwd, plugin set), its own session services
 * ```
 *
 * A bus installing a name the root already provides would be a duplicate on one
 * path, so the root's names and a bus's names must stay disjoint — the split
 * lives in `PLUGIN_SERVICES` (`plugin-api.ts`).
 *
 * Module scope because the process has exactly one; tests call
 * {@link resetHostRoot} so the next caller starts clean.
 */

import { Context } from "@deepseek-ai/cordis";
import { SESSION_SERVICE_NAMES } from "./service-names";

let root: Context | undefined;

/** The process root, created on first use. */
export function hostRoot(): Context {
	root ??= new Context();
	return root;
}

/**
 * A child scope for one plugin bus (the host's, or one session set's).
 *
 * Each per-bus name is isolated: two sessions both own `tools`, and Cordis refuses
 * a second provision of one name on a shared path, so without the isolation the
 * second session's bus could not mount at all. Root names are deliberately not
 * isolated — that is what makes every bus read the one `settings` instance.
 */
export function hostScope(): Context {
	let scope = hostRoot();
	for (const name of SESSION_SERVICE_NAMES) scope = scope.isolate(name);
	return scope;
}

/** Test/teardown helper: detach the root so the next caller gets a fresh one. */
export function resetHostRoot(): void {
	root = undefined;
}
