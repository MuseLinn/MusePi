/**
 * The session vocabulary the sandbox policy names.
 *
 * Declared here rather than depending on dsh's session package: the sandbox needs to SAY
 * "which session" and "which workspace", and nothing in it reads session state. Two
 * names, not three thousand lines.
 */

declare const sessionIdBrand: unique symbol;

/** A session identity. Branded so it cannot be swapped with another string by accident. */
export type SessionId = string & { readonly [sessionIdBrand]: true };

/** Cast a plain id into the branded type. The only intentional way across the boundary. */
export function asSessionId(id: string): SessionId {
	return id as SessionId;
}

/**
 * The slice of a session the sandbox policy reads.
 *
 * Deliberately minimal: the working directory and the id. A backend that needed more
 * would say so here, and the width of this interface is a record of what confinement
 * actually depends on.
 */
export interface Session {
	readonly id: SessionId;
	readonly cwd?: string;
}
