/** Runtime shape of the stream envelope (see events.ts).
 *
 * `secret-request` / `secret-request-end` joined this shape with the agent
 * secret contract. `ask-request-end`, `recap` and `title` are still missing
 * from this legacy type; extending those is a separate cleanup, not a behavior
 * change in this mission. */
export type SessionStreamEnvelope = {
	kind:
		| "entry"
		| "event"
		| "state"
		| "approval-request"
		| "ask-request"
		| "secret-request"
		| "secret-request-end"
		| "secret-proxy-approval"
		| "secret-proxy-approval-end"
		| "connector-request"
		| "connector-request-end"
		| "mail-send-request"
		| "mail-send-request-end"
		| "mail-connect-request"
		| "mail-connect-request-end"
		| "computer-handoff-request"
		| "computer-handoff-request-end"
		| "code-request"
		| "code-request-end"
		| "browser-handoff"
		| "browser-handoff-end"
		| "credential-use-request"
		| "credential-use-request-end"
		| "helper-started"
		| "helper-updated"
		| "helper-completed"
		| "orchestrator_phase_changed"
		| "agent-lifecycle"
		| "agent-progress"
		| "agent-event"
		| "pause-state"
		| "global-pause-state"
		| "stream-end";
	seq: number;
	payload: unknown;
};
