/**
 * Persistent folder-grant allowlist for file-tool approvals (#W360 item 1,
 * DS Bot `always` parity): when a direct (non-subagent) bot/group session's
 * file tool is asked to write outside its workspace roots, the person may
 * answer "always allow" for those folders. Later matching requests settle
 * without a card; everything else still asks.
 *
 * Bounds, inherited from the DS design and kept deliberately narrow:
 * - Only direct file tools (`write`/`edit`/`apply_patch`) ever match —
 *   shell/exec and deletion-shaped calls are never auto-allowed by a grant.
 * - Grants are folder-scoped (a normalized directory prefix), stored per
 *   owner domain: a bot's own file, or a group's file shared by its
 *   members' direct sessions. Subagent (child) sessions never match.
 * - "Outside" is judged against the session's workspace roots plus the
 *   bot's own directory; a path already inside needs no grant and is
 *   never offered one.
 * - Revocation is a settings-surface delete of the whole grant file entry;
 *   there is no per-request memory of grants in the bridge.
 *
 * Pure module: filesystem access is injected (`readGrants`/`writeGrants` in
 * the service layer), so resolution/normalization rules are unit-testable
 * without a daemon.
 */
import * as path from "node:path";

export type ApprovalGrantScope = "bot" | "group";

export interface ApprovalGrant {
	/** Normalized absolute directory (realpath-resolved at grant time). */
	dir: string;
	scope: ApprovalGrantScope;
	/** Group id when scope is "group". */
	roomId?: string;
	createdAt: number;
}

export interface ApprovalGrantStore {
	grants: ApprovalGrant[];
}

/** Tools a folder grant may ever cover. Exec/delete-shaped tools never match. */
export const GRANTABLE_FILE_TOOLS: ReadonlySet<string> = new Set(["write", "edit", "apply_patch"]);

/** Parse a stored grant file; anything malformed reads as no grants. */
export function parseApprovalGrantStore(raw: unknown): ApprovalGrant[] {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
	const list = (raw as { grants?: unknown }).grants;
	if (!Array.isArray(list)) return [];
	const out: ApprovalGrant[] = [];
	for (const row of list) {
		if (!row || typeof row !== "object" || Array.isArray(row)) continue;
		const r = row as Record<string, unknown>;
		if (typeof r.dir !== "string" || !r.dir || !path.isAbsolute(r.dir)) continue;
		if (r.scope !== "bot" && r.scope !== "group") continue;
		if (r.scope === "group" && typeof r.roomId !== "string") continue;
		out.push({
			dir: r.dir,
			scope: r.scope,
			...(r.scope === "group" ? { roomId: r.roomId as string } : {}),
			createdAt: typeof r.createdAt === "number" && Number.isFinite(r.createdAt) ? r.createdAt : 0,
		});
	}
	return out;
}

/**
 * Normalize a candidate target path for grant comparison: absolute,
 * symlink-resolved (when the resolver is given), `..`/`.` collapsed.
 * Relative paths resolve against the session cwd. Returns null for
 * non-local shapes (URLs, xd:// devices) a folder grant can never cover.
 */
export function normalizeGrantTarget(
	targetPath: string,
	cwd: string,
	realpath: (p: string) => string = p => p,
): string | null {
	if (!targetPath || /:\/\//.test(targetPath) || targetPath.startsWith("xd://")) return null;
	const abs = path.isAbsolute(targetPath) ? targetPath : path.resolve(cwd, targetPath);
	try {
		return realpath(abs);
	} catch {
		return path.normalize(abs);
	}
}

/** The containing directory of a normalized target (writes aim at files). */
export function targetDirOf(normalizedTarget: string): string {
	return path.dirname(normalizedTarget);
}

/** True when `dir` equals or contains `candidate` (both normalized). */
export function dirContains(dir: string, candidate: string): boolean {
	const rel = path.relative(dir, candidate);
	return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** True when `candidate` is inside at least one allowed root. */
export function isInsideRoots(candidate: string, roots: readonly string[]): boolean {
	return roots.some(root => dirContains(root, candidate));
}

/**
 * The grant dirs `target` still needs: the normalized target's directory
 * unless already inside a workspace root (nothing to grant) — returned as
 * the single directory a grant would cover. Null when no grant applies
 * (non-local path, or already inside).
 */
export function extraDirForTarget(
	targetPath: string,
	cwd: string,
	roots: readonly string[],
	realpath?: (p: string) => string,
): string | null {
	const normalized = normalizeGrantTarget(targetPath, cwd, realpath);
	if (!normalized) return null;
	if (isInsideRoots(normalized, roots)) return null;
	return targetDirOf(normalized);
}

/** First grant covering `normalizedTarget` for this owner scope, if any. */
export function matchingGrant(
	grants: readonly ApprovalGrant[],
	normalizedTarget: string,
	scope: ApprovalGrantScope,
	roomId?: string,
): ApprovalGrant | undefined {
	return grants.find(
		grant =>
			grant.scope === scope &&
			(scope === "bot" || grant.roomId === roomId) &&
			dirContains(grant.dir, normalizedTarget),
	);
}

/** Append a grant (deduped by dir+scope+room), newest last. Pure. */
export function withGrant(grants: readonly ApprovalGrant[], grant: ApprovalGrant): ApprovalGrant[] {
	const exists = grants.some(
		g => g.dir === grant.dir && g.scope === grant.scope && (g.roomId ?? "") === (grant.roomId ?? ""),
	);
	return exists ? [...grants] : [...grants, grant];
}

/**
 * Target paths a file-tool call will write, for grant matching. Only the
 * declared path fields count (write/edit `path`, snake/camel variants);
 * apply_patch carries its targets in the patch text headers. Anything
 * unrecognized yields no paths — and therefore no grant match (fail
 * closed: the request asks a human instead).
 */
export function fileToolTargetPaths(tool: string, args: unknown): string[] {
	if (!GRANTABLE_FILE_TOOLS.has(tool)) return [];
	if (!args || typeof args !== "object") return [];
	const record = args as Record<string, unknown>;
	const out: string[] = [];
	for (const key of ["path", "file_path", "filePath"]) {
		const value = record[key];
		if (typeof value === "string" && value) out.push(value);
	}
	const patch = typeof record.patch === "string" ? record.patch : typeof record.input === "string" ? record.input : "";
	if (patch) {
		for (const match of patch.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)) {
			const target = match[1]?.trim();
			if (target) out.push(target);
		}
	}
	return out;
}

/** Remove one grant by dir+scope+room. Pure. */
export function withoutGrant(
	grants: readonly ApprovalGrant[],
	dir: string,
	scope: ApprovalGrantScope,
	roomId?: string,
): ApprovalGrant[] {
	return grants.filter(g => !(g.dir === dir && g.scope === scope && (g.roomId ?? "") === (roomId ?? "")));
}
