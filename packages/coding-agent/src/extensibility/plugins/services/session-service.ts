/**
 * `session` as a Cordis service — subscriptions scoped to the live session's fiber.
 *
 * The façade exposed this as `ctx.session.on(...)`. The listener itself must be registered on
 * the bus the runner dispatches from (the runtime's root event bus); the session scope only
 * supplies the ownership: the registration runs inside the session fiber's `effect`, so Cordis
 * disposes it at teardown and re-registers it when a replayed `session_start` opens a new scope.
 *
 * Registering on the scope's child context instead would look equivalent and receive nothing:
 * dispatch starts at the root bus, and a listener parked below it never sees the event.
 *
 * Outside a session there is no scope to bind to, so the call throws rather than registering a
 * listener that would outlive every session.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import { currentSessionScope } from "../../extensions/session-dispatch";

/** The `session` service a plugin resolves. */
export class SessionService extends Service {
	constructor(ctx: Context) {
		super(ctx, "session");
	}

	/** Listen within the session's fiber; the listener is disposed with the session. */
	on(event: string, listener: (...args: unknown[]) => unknown): () => void {
		const scope = currentSessionScope();
		if (!scope?.context) {
			throw new Error("ctx.session.on is only available inside a session (session_start or a tool call)");
		}
		// Register through the session scope's context, not the runtime's root bus: Cordis records
		// the registering context on each hook, and the dispatch carrier uses that tag to keep one
		// session's listeners away from another's events. Registering at the root would look
		// identical and deliver every session's events to every session's listeners.
		let off: (() => boolean) | undefined;
		scope.context.effect(() => {
			off = scope.context.on(event, listener);
			return () => {
				off?.();
			};
		});
		return () => {
			off?.();
		};
	}
}
