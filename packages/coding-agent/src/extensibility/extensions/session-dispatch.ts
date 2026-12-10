/**
 * Session dispatch scope (dsh's `scopeTarget` + Cordis `Context.filter`).
 *
 * A session registers listeners on its own tagged context. Dispatch passes a
 * carrier as the event subject, and Cordis consults `carrier[Context.filter]`
 * for every listener: untagged listeners (instance/host scope) receive every
 * event, tagged listeners receive only their own session. Without this, two
 * live sessions sharing one event bus would see each other's events — the
 * constraint that currently forces one runtime per session.
 *
 * The active scope also travels in an `AsyncLocalStorage`, because `ctx.session`
 * is read inside a handler and the API object is shared by every session of a
 * runtime: the handler must see the scope of the dispatch that called it, not
 * the last scope the runtime opened.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { Context } from "@deepseek-ai/cordis";
import type { ExtensionSessionScope } from "./types";

/** Tag that marks a listener context as owned by one session. */
export const SESSION_SCOPE_TAG: unique symbol = Symbol("musepi.sessionScope");

/** Tag that marks a listener context as owned by one preset generation. */
export const PRESET_SCOPE_TAG: unique symbol = Symbol("musepi.presetScope");

/**
 * Tag that marks a listener context as owned by one plugin runtime.
 *
 * A session tag answers "which session is this listener for". This one answers
 * the coarser question a shared bus needs: "which runtime registered it". While
 * every runtime owns its own bus the two are the same tree and the tag is
 * dormant; as soon as two runtimes hang under one root, Cordis's event registry
 * is shared, so a dispatch from one runtime reaches the other's listeners unless
 * the carrier can tell them apart.
 */
export const RUNTIME_SCOPE_TAG: unique symbol = Symbol("musepi.runtimeScope");

/** Tag `context` as belonging to `key`'s runtime. */
export function tagRuntimeScope(context: Context, key: object): Context {
	return context.extend({ [RUNTIME_SCOPE_TAG]: key }) as Context;
}

const activeScope = new AsyncLocalStorage<ExtensionSessionScope>();

/** The session scope of the dispatch currently running, if any. */
export function currentSessionScope(): ExtensionSessionScope | undefined {
	return activeScope.getStore();
}

/** Run `fn` with `scope` visible to `currentSessionScope()` and to nested awaits. */
export function runInSessionScope<T>(scope: ExtensionSessionScope | undefined, fn: () => T): T {
	return scope === undefined ? fn() : activeScope.run(scope, fn);
}

/**
 * The dispatch subject that routes events to one session.
 *
 * Cordis reads `thisArg?.[Context.filter]` on every dispatch and drops listeners
 * whose context was tagged with a different session. Untagged listeners stay
 * global, which is what instance- and host-scope plugins rely on.
 *
 * `runtimeKey` is the coarser filter: a listener tagged with a runtime receives
 * only that runtime's dispatches. It is optional so every existing dispatch — one
 * bus per runtime — keeps its current semantics; a dispatch that passes no key
 * accepts runtime-tagged listeners as it always has.
 */
export function sessionCarrier(key: object | undefined, presetKey?: object, runtimeKey?: object): object {
	return {
		[Context.filter](listenerContext: unknown): boolean {
			const tags = listenerContext as Record<symbol, unknown> | undefined;
			const runtimeTag = tags?.[RUNTIME_SCOPE_TAG];
			if (runtimeTag !== undefined && runtimeKey !== undefined && runtimeTag !== runtimeKey) return false;
			const sessionTag = tags?.[SESSION_SCOPE_TAG];
			const presetTag = tags?.[PRESET_SCOPE_TAG];
			// No session on this dispatch: it addresses instance-level listeners, so a
			// session-tagged one is another session's and stays out.
			if (key === undefined) return sessionTag === undefined && (presetKey === undefined || presetTag === presetKey);
			if (sessionTag === undefined && presetTag === undefined) return true;
			return sessionTag === key || (presetKey !== undefined && presetTag === presetKey);
		},
	};
}
