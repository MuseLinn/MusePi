/**
 * Where a session's memory lives, as a directory.
 *
 * Every backend derives its store from the session's `cwd` — MuseMem encodes it
 * into a folder name, mnemopi hashes it into a bank, Hindsight appends it to a
 * bank id, Sharpshooter hashes it into a bank directory. That is right for a
 * project session, whose memory IS about a folder. It is wrong for a bot or a
 * room, which are identities: a bot whose `workspace` points at one of the
 * person's projects would answer from that project's memory, and two bots
 * sharing a folder would answer from each other's.
 *
 * One rewrite here is what lets every backend stay unchanged: the caller passes
 * the identity's scope instead of the working folder, and each backend's own
 * derivation then produces that identity's store. The path is virtual on
 * purpose — nothing writes to it as a directory — it only has to be stable and
 * distinct, which a prefixed segment under the memories root is.
 */
import * as path from "node:path";

const SCOPE_ROOT = "_owners";

/** The scope id (`bot:<id>` / `group:<id>`) as one safe path segment. */
function scopeSegment(scope: string): string {
	const sanitized = scope
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9._-]+/g, "-")
		.replace(/^-+|-+$/g, "");
	return sanitized || "unknown";
}

/**
 * The directory a backend should derive its store from for this session.
 *
 * `undefined` scope means a project session, which keeps its real folder. The
 * result is stable across runs and machines because it depends only on the id.
 */
export function memoryDirectoryFor(cwd: string, memoryScope?: string): string {
	if (!memoryScope?.trim()) return cwd;
	return path.join(path.dirname(cwd), SCOPE_ROOT, scopeSegment(memoryScope));
}

/** Display/reporting scope for an identity's learned entries: the owner
 *  kind encoded in the memory scope id, or "project" for folder sessions. */
export function memoryScopeLabel(memoryScope: string | undefined): "bot" | "group" | "project" {
	if (memoryScope?.startsWith("bot:")) return "bot";
	if (memoryScope?.startsWith("group:")) return "group";
	return "project";
}
