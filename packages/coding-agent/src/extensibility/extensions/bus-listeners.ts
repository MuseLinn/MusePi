/**
 * Whether a bus holds a Cordis listener for `name`.
 *
 * Two registries can answer "is anything listening": the façade's
 * `eventHandlerCounts` (Track B's `pi.on`) and Cordis's own hook table
 * (`ctx.on`, which is what every plugin mounted on a real Context uses). A
 * dispatch gate that consults only the counter drops the event for every
 * native plugin — the listener stays registered and never fires.
 */
export function hasCordisListeners(bus: unknown, name: string): boolean {
	const hooks = (bus as { events?: { _hooks?: Record<string, unknown[]> } } | undefined)?.events?._hooks?.[name];
	return (hooks?.length ?? 0) > 0;
}
