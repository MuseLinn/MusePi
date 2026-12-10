/**
 * Whether a bus holds a Cordis listener for `name`.
 *
 * Two registries can answer "is anything listening": the façade's
 * `eventHandlerCounts` (Track B's `pi.on`) and Cordis's own hook table
 * (`ctx.on`, which is what every plugin mounted on a real Context uses). A
 * dispatch gate that consults only the counter drops the event for every
 * native plugin — the listener stays registered and never fires.
 *
 * `runtimeKey` narrows the answer to one runtime. The hook table belongs to the
 * root, so once two runtimes share a tree it holds both of their listeners; a
 * gate that only asked "is the table non-empty" would dispatch an event this
 * runner has nobody for. Untagged hooks stay global — they are host-level
 * listeners, which a dispatch does reach.
 */

import { RUNTIME_SCOPE_TAG } from "./session-dispatch";

interface CordisHook {
	readonly ctx?: Record<symbol, unknown>;
}

/** Every hook registered for `name` on this bus's event table. */
function hooksFor(bus: unknown, name: string): CordisHook[] | undefined {
	const table = (bus as { events?: { _hooks?: Record<string, CordisHook[]> } } | undefined)?.events?._hooks;
	return table?.[name];
}

export function hasCordisListeners(bus: unknown, name: string, runtimeKey?: object): boolean {
	const hooks = hooksFor(bus, name);
	if (!hooks || hooks.length === 0) return false;
	if (runtimeKey === undefined) return true;
	return hooks.some(hook => {
		const tag = hook.ctx?.[RUNTIME_SCOPE_TAG];
		return tag === undefined || tag === runtimeKey;
	});
}
