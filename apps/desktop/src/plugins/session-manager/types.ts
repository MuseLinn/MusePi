/** Wire shapes this settings page reads. Declared locally (not imported from
 *  app.tsx) so the compiled plugin carries one small structural contract
 *  instead of the shell's component types. */

/** Session-file tail verdict as `session.list` derives it. */
export type SessionLifecycle = "complete" | "interrupted" | "aborted" | "error" | "pending" | "unknown";

export interface SessionOwnerMeta {
	kind?: string;
	id?: string;
	cwd?: string;
}

export interface SessionAgentRoleMeta {
	id?: string;
	name?: string;
	ownerId?: string;
	dm?: boolean;
}

/** One `session.list` row (fields this page reads). */
export interface SessionListRow {
	id: string;
	title?: string;
	cwd?: string;
	timestamp?: string;
	updatedAt?: string;
	messageCount?: number;
	/** Lane classification from daemon `session.list`. */
	kind?: string;
	owner?: SessionOwnerMeta | null;
	agentRole?: SessionAgentRoleMeta | null;
	model?: string;
	engine?: string;
	source?: string;
	agentCount?: number;
	/** A live session with a running agent turn. */
	working?: boolean;
	/** Lifecycle verdict read from the transcript tail. */
	status?: SessionLifecycle;
	/** Auxiliary session rows stay out of the managed conversation list. */
	subagent?: boolean;
	advisor?: boolean;
}

/** One `session.search` / `history.messages` row (content already flattened
 *  to text daemon-side for search, raw JSON blocks for transcript reads). */
export interface SessionMessage {
	sessionId: string;
	seq: number;
	role: string;
	model: string | null;
	content: string;
	timestamp: number;
}

export interface SessionSearchResult {
	matches: SessionMessage[];
	sessions: Array<{ sessionId: string; messageCount: number }>;
}

/** `session.lastPrompts`: newest user message content per session id. */
export type SessionLastPrompts = Record<string, string>;
