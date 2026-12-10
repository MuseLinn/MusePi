/**
 * Host-published services: what a host-scope plugin `provide`s, readable by host code.
 *
 * The provision is made on the process root, the same context every plugin bus
 * inherits from. That is the whole mechanism:
 *
 * - a plugin fiber under the root reads the name with Cordis's `ctx.get`;
 * - host code that holds no context reads it with {@link getHostService};
 * - the `inject` gate asks the same registry it delivers from.
 *
 * There is no second map. What used to live here was a `Map` plus a bridge
 * service per bridged name (`PluginHmrService` delegating to this map), so one
 * service had two identities — the reason a single tree could not hold both.
 */

import { hostRoot } from "./host-root";

/**
 * Publish one host service for the rest of the process.
 *
 * A duplicate name throws rather than shadowing: two packages publishing one name
 * is a composition error, and a silent last-wins would make which one a consumer
 * got depend on mount order.
 *
 * Returns a disposer that removes the provision if it is still this one.
 */
export function provideHostService(name: string, service: unknown): () => void {
	const root = hostRoot();
	if (root.get(name, false) !== undefined) {
		throw new Error(`Host service "${name}" is already provided`);
	}
	const release = root.provide(name, service);
	return () => {
		try {
			release();
		} catch {
			// A root that is already disposed has released it; teardown is not a failure.
		}
	};
}

/** The published object for `name`, or undefined when no host plugin provided it. */
export function getHostService<T>(name: string): T | undefined {
	return hostRoot().get(name, false) as T | undefined;
}

/** Whether a host plugin published `name`. Used by the `inject` gate. */
export function hasHostService(name: string): boolean {
	return hostRoot().get(name, false) !== undefined;
}
