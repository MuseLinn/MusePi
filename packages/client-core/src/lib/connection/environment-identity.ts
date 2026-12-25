/**
 * Remote environment identity verification and version-skew classification.
 *
 * Pure helpers so both desktop and mobile shells detect when a reused URL or
 * SSH forward now points at a different daemon, and surface one clear action
 * when client and daemon versions diverge.
 */

export interface EnvironmentMeta {
	environmentId?: string | null;
	version?: string | null;
	platform?: string | null;
	arch?: string | null;
}

export type EnvironmentIdentityVerdict =
	| { kind: "match" }
	| { kind: "pin"; environmentId: string }
	| { kind: "missing" }
	| { kind: "mismatch"; expectedId: string; actualId: string };

/**
 * Verify a connected daemon's `environmentId` against the target's pinned id.
 *
 * - First connect (`expectedId` unset) returns `pin` when the server reports one.
 * - Older servers that omit `environmentId` return `missing` (capability absence).
 * - A different id returns `mismatch` loudly so clients never silently talk to
 *   the wrong machine behind a reused port or hostname.
 */
export function verifyEnvironmentIdentity(
	expectedId: string | undefined,
	observed: EnvironmentMeta | null | undefined,
): EnvironmentIdentityVerdict {
	const actualId = typeof observed?.environmentId === "string" ? observed.environmentId.trim() : "";
	const pinned = typeof expectedId === "string" ? expectedId.trim() : "";
	if (!pinned) {
		return actualId ? { kind: "pin", environmentId: actualId } : { kind: "match" };
	}
	if (!actualId) return { kind: "missing" };
	if (actualId !== pinned) {
		return { kind: "mismatch", expectedId: pinned, actualId };
	}
	return { kind: "match" };
}

export type VersionSkewKind = "aligned" | "server-older" | "client-older" | "unknown";

function parseSemverCore(raw: string | null | undefined): [number, number, number] | null {
	if (typeof raw !== "string") return null;
	const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(raw.trim());
	if (!match) return null;
	return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * Compare client and daemon core semver (`major.minor.patch`) to decide whether
 * to offer "update remote daemon" vs "update app".
 */
export function compareVersionSkew(
	clientVersion: string | null | undefined,
	serverVersion: string | null | undefined,
): VersionSkewKind {
	const client = parseSemverCore(clientVersion);
	const server = parseSemverCore(serverVersion);
	if (!client || !server) return "unknown";
	for (let i = 0; i < 3; i++) {
		if (server[i] < client[i]) return "server-older";
		if (server[i] > client[i]) return "client-older";
	}
	return "aligned";
}
