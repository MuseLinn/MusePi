/**
 * The process's Cordis root: the one context every plugin bus hangs under.
 *
 * dsh mounts the Loader on the application context, so a service exists once and
 * every agent inherits it. MusePi had no such object — each plugin bus was a root
 * of its own — which is why services were constructed once per bus, why host code
 * needed a parallel registry to read what a host plugin published, and why two
 * sessions could not share a tree.
 *
 * The services are stateless dispatchers: a registration is written to the
 * *calling plugin's* record (`pluginOf(this.ctx, …)` resolves it from the fiber),
 * and session-varying reads go through `currentSessionScope()`. That is what lets
 * one instance on the root serve every bus — the same relation dsh has between an
 * application service and its agents.
 *
 * ```
 * root      every plugin-facing service, one instance each
 *  ├─ host scope       host-scope plugins
 *  └─ session scope    one per (cwd, plugin set)
 * ```
 */

import { Context } from "@deepseek-ai/cordis";

let root: Context | undefined;

/** The process root, created on first use. */
export function hostRoot(): Context {
	root ??= new Context();
	return root;
}

/** A child scope for one plugin bus (the host's, or one session set's). */
export function hostScope(): Context {
	return hostRoot().extend();
}

/** Test/teardown helper: detach the root so the next caller gets a fresh one. */
export function resetHostRoot(): void {
	root = undefined;
}
