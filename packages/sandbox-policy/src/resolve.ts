/**
 * Which policy one sandboxed call runs under.
 *
 * Ported from dsh's `sandbox-policy`, minus its Cordis wiring. dsh's version registers a
 * session projection, injects a system-prompt section, and reads the session header
 * through its working-directory service — all things this host does differently, and none
 * of them is the answer to "what policy does this call get".
 *
 * What is kept is the resolution rule, which is the part that must not be guessed:
 *
 *   1. an explicit `mode` on the request wins (an approved escalation);
 *   2. then the session's own mode, if someone set one;
 *   3. then the deployment default.
 *
 * The workspace root resolves the same way: the session's directory if it has one, else
 * the configured root. A relative path is an error rather than a silent join, because a
 * confinement boundary computed from a relative path is not a boundary.
 */

import { isAbsolute } from "node:path";
import type { SandboxExecutionPolicy, SandboxMode } from "@musepi/pi-sandbox";
import { asSessionId, type SessionId } from "@musepi/pi-sandbox";
import { SandboxInvalidRootError } from "@musepi/pi-sandbox";

/** A confined mode: the two that restrict, since `danger-full-access` runs unconfined. */
export type ConfinedMode = Exclude<SandboxMode, "danger-full-access">;

/** What a caller may say about one execution. */
export interface SandboxPolicyRequest {
	/** An explicitly approved mode for this call; outranks everything below. */
	mode?: SandboxMode;
	/** The session asking, when there is one. Carries its mode and directory. */
	session?: SandboxSession;
	/** Extra roots this call may write under, beyond the workspace. */
	additionalWritableRoots?: readonly string[];
}

/** The session facts the policy reads. Nothing else about a session is confinement. */
export interface SandboxSession {
	readonly id: SessionId;
	/** The session's working directory, already absolute. */
	readonly cwd?: string;
	/** The mode someone set for this session, if any. */
	readonly mode?: ConfinedMode;
}

export interface SandboxPolicyOptions {
	/** Mode for calls with no session and no explicit mode. */
	defaultMode: SandboxMode;
	/** Directory `workspace-write` may write under when the session names none. */
	workspaceRoot: string;
	/** Extra roots every call may write under, before per-call additions. */
	additionalWritableRoots?: readonly string[];
}

/** Resolve one call's policy. Pure: same inputs, same answer. */
export function resolveSandboxPolicy(
	options: SandboxPolicyOptions,
	request: SandboxPolicyRequest = {},
): SandboxExecutionPolicy {
	const additional = mergeRoots(options.additionalWritableRoots, request.additionalWritableRoots);
	return {
		mode: request.mode ?? request.session?.mode ?? options.defaultMode,
		workspaceRoot: workspaceRootOf(options, request.session),
		...(additional === undefined ? {} : { additionalWritableRoots: additional }),
		...(request.session === undefined ? {} : { sessionId: request.session.id }),
	};
}

/**
 * The writable boundary for this call.
 *
 * A relative path throws instead of being resolved against the process cwd: the boundary
 * would then depend on where the host happened to start, which is not something a
 * confinement decision may depend on.
 */
function workspaceRootOf(options: SandboxPolicyOptions, session: SandboxSession | undefined): string {
	const cwd = session?.cwd;
	if (cwd === undefined) return absoluteRoot(options.workspaceRoot, "workspace root");
	return absoluteRoot(cwd, "the Session working directory");
}

function absoluteRoot(path: string, what: string): string {
	if (!isAbsolute(path) || path.includes("\0")) {
		throw new SandboxInvalidRootError(path, `${what} must be an absolute path with no NUL byte`);
	}
	return path;
}

/** Concatenate the default and per-call roots, or undefined when there are none. */
function mergeRoots(
	base: readonly string[] | undefined,
	extra: readonly string[] | undefined,
): readonly string[] | undefined {
	const all = [...(base ?? []), ...(extra ?? [])];
	if (all.length === 0) return undefined;
	// Dedupe: the same directory granted twice is one grant, and the list is compared
	// downstream when deciding whether a policy widened.
	return [...new Set(all)];
}
