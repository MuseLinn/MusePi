/**
 * Per-turn file-change snapshots for the review surface (dsh
 * `workspace/changes` parity): the daemon host records, per agent run, the
 * pre-image of every file a mutating tool is about to touch (captured
 * synchronously at `tool_execution_start`, before the tool runs) and the
 * post-image at `agent_end`. The review panel then shows an exact
 * turn-start → turn-end comparison per file instead of reconstructing it
 * from tool-call arguments.
 *
 * Whole-tree supplement (dsh records full-tree snapshots): at turn start an
 * async capture takes a `git stash create` commit (tracked tree, without
 * touching index or worktree) plus bounded contents of untracked files; at
 * turn end the same capture runs again and the tree delta is merged in for
 * files no tool touched (shell redirection, external edits). Tool-captured
 * pre-images always win — they are synchronous and exact, while the tree
 * capture is async and a mutation landing inside its first ~100ms window
 * may be misattributed for shell-only files.
 *
 * Bounded by construction: at most 64 files and 1MB per file per turn, the
 * last 20 turns per session. Oversized or binary files are recorded as
 * such (no texts kept); a capture failure degrades to "no snapshot" (or to
 * tool-capture only) and the panel falls back to entry-derived diffs —
 * recording must never fail a turn.
 *
 * Persistence: when constructed with a persist path, finalized turns are
 * written there (JSONL, ≤8MB, oldest turns dropped first) and reloaded on
 * construction, so snapshots survive a daemon restart. The file is a
 * derived artifact like the summary sidecar — deleting it only loses
 * review history, never session data.
 */
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { parseCatFileBatch } from "./git-cat-file-batch";
import { runGitRead, runGitReadBytes } from "./git-runner";

/** Sidecar path for one session's persisted turn snapshots (JSONL). */
export function turnChangesSidecarPath(sessionId: string, dir: string): string {
	return path.join(dir, `${sessionId}.turnchanges.jsonl`);
}

export interface TurnFileSnapshot {
	path: string;
	/** Display path (workspace-relative when inside the turn cwd). */
	display: string;
	added: number;
	deleted: number;
	binary: boolean;
	oversized: boolean;
	/** Inline texts. Null when the side was object-stored (see sha fields)
	 *  or when there is no text (absent/binary/oversized). */
	original: string | null;
	modified: string | null;
	/** Git blob refs when this side was object-stored at finalize
	 *  (repo-backed turns): the text lives in the repository object store
	 *  and `resolveFileTexts` reads it back. Absent = inline mode. */
	originalSha?: string;
	modifiedSha?: string;
}

export interface TurnSnapshot {
	seq: number;
	/** Optional session-tree entry id of the user turn that produced this snapshot.
	 *  When present, revert planning walks only the active branch ancestry instead
	 *  of colliding across sibling branches on flat `seq`. */
	turnEntryId?: string;
	startedAt: number;
	endedAt: number;
	cwd: string;
	/** Canonical repo root owning this turn's blob refs, when object-stored. */
	root?: string | null;
	files: TurnFileSnapshot[];
}

export type RevertFileAction = "restore" | "delete" | "recreate";

export interface RevertPlanFile {
	/** Canonical absolute path. */
	path: string;
	/** Workspace-relative display path. */
	display: string;
	/**
	 * `restore`: overwrite current file with earliest pre-image along the reverted path.
	 * `delete`: remove a file that did not exist before the target turn.
	 * `recreate`: recreate a file that was deleted during the reverted turns.
	 */
	action: RevertFileAction;
	/** Content to write back when `action !== "delete"`; `null` when deleting. */
	targetContent: string | null;
	/** Latest post-image recorded on the reverted path (used for conflict checks). */
	expectedCurrent: string | null;
	/** True when the live file on disk differs from `expectedCurrent` (external edit). */
	conflict: boolean;
	/** True when any turn on the path marked this file binary or oversized. */
	unsafe: boolean;
}

/**
 * Pure tree-aware revert planner for a session branch path.
 *
 * Given the snapshots belonging to the session, the set of `turnEntryId` values
 * lying strictly between the target node and the current active leaf (inclusive
 * of the turns to undo), and a reader for live disk content, returns a per-file
 * revert plan with external-edit conflict detection.
 *
 * Sibling branches are never included because filtering keys on `pathEntryIds`.
 */
export function computeRevertPlan(
	snapshots: readonly TurnSnapshot[],
	pathEntryIds: ReadonlySet<string>,
	resolveTexts: (
		snapshot: TurnSnapshot,
		file: TurnFileSnapshot,
	) => { original: string | null; modified: string | null },
	readLiveFile: (absPath: string) => string | null,
): RevertPlanFile[] {
	const matching = snapshots
		.filter(s => s.turnEntryId !== undefined && pathEntryIds.has(s.turnEntryId))
		.sort((a, b) => a.seq - b.seq);

	interface Aggregated {
		path: string;
		display: string;
		earliestOriginal: string | null;
		latestModified: string | null;
		unsafe: boolean;
	}
	const byPath = new Map<string, Aggregated>();
	for (const snap of matching) {
		for (const file of snap.files) {
			const key = canonicalPath(file.path);
			const texts = resolveTexts(snap, file);
			const existing = byPath.get(key);
			if (!existing) {
				byPath.set(key, {
					path: file.path,
					display: file.display,
					earliestOriginal: texts.original,
					latestModified: texts.modified,
					unsafe: file.binary || file.oversized,
				});
			} else {
				existing.latestModified = texts.modified;
				existing.unsafe = existing.unsafe || file.binary || file.oversized;
			}
		}
	}

	const plan: RevertPlanFile[] = [];
	for (const entry of byPath.values()) {
		const live = readLiveFile(entry.path);
		const conflict = entry.unsafe ? false : live !== entry.latestModified;
		const action: RevertFileAction =
			entry.earliestOriginal === null ? "delete" : entry.latestModified === null ? "recreate" : "restore";
		plan.push({
			path: entry.path,
			display: entry.display,
			action,
			targetContent: entry.earliestOriginal,
			expectedCurrent: entry.latestModified,
			conflict,
			unsafe: entry.unsafe,
		});
	}
	return plan.sort((a, b) => a.display.localeCompare(b.display));
}

export interface TurnFileSummary {
	path: string;
	display: string;
	added: number;
	deleted: number;
	binary: boolean;
	oversized: boolean;
}

export interface TurnSummary {
	seq: number;
	startedAt: number;
	endedAt: number;
	cwd: string;
	files: TurnFileSummary[];
}

const MAX_FILES_PER_TURN = 64;
const MAX_FILE_BYTES = 1_000_000;
const MAX_TURNS = 20;
const MAX_PERSIST_BYTES = 8_000_000;
const BINARY_SNIFF_BYTES = 8192;

/** Canonical absolute form (dsh paths.ts parity): realpath when the target
 *  exists, else realpath of the parent + basename, else the input — so
 *  symlinked temp dirs, 8.3 names, and drive-letter casing cannot split one
 *  file into two merge keys. */
function canonicalPath(p: string): string {
	try {
		return fsSync.realpathSync(p);
	} catch {
		try {
			return path.join(fsSync.realpathSync(path.dirname(p)), path.basename(p));
		} catch {
			return p;
		}
	}
}

/** Whole-tree capture at one instant: the tracked tree as a stash-create
 *  commit (null = clean tree, i.e. HEAD's tree) plus untracked contents. */
export interface TreeCapture {
	sha: string | null;
	/** Canonical repository root enclosing the turn cwd, when inside one. */
	root?: string | null;
	/** Absolute path → text; null when oversized (see `oversized`). */
	untracked: Map<string, string | null>;
	oversized: Set<string>;
}

export interface TreeDiffEntry {
	/** Absolute path. */
	path: string;
	original: string | null;
	modified: string | null;
	oversized: boolean;
}

type CaptureTreeFn = (cwd: string) => Promise<TreeCapture | null>;
type TreeDiffFn = (cwd: string, start: TreeCapture, end: TreeCapture) => Promise<TreeDiffEntry[]>;

function isBinaryText(text: string | null): boolean {
	if (text === null) return false;
	return text.slice(0, BINARY_SNIFF_BYTES).includes("\0");
}

/** Parse `git diff --numstat` output (tab-separated; `-` counts = binary). */
export function parseNumstat(output: string): Map<string, { added: number; deleted: number; binary: boolean }> {
	const out = new Map<string, { added: number; deleted: number; binary: boolean }>();
	for (const line of output.split("\n")) {
		if (!line.trim()) continue;
		const [addedRaw, deletedRaw, ...rest] = line.split("\t");
		const filePath = rest.join("\t").trim();
		if (!filePath) continue;
		const binary = addedRaw === "-" || deletedRaw === "-";
		out.set(filePath, {
			added: binary ? 0 : Number.parseInt(addedRaw ?? "0", 10) || 0,
			deleted: binary ? 0 : Number.parseInt(deletedRaw ?? "0", 10) || 0,
			binary,
		});
	}
	return out;
}

type NumstatFn = (
	files: { display: string; original: string | null; modified: string | null }[],
) => Promise<Map<string, { added: number; deleted: number; binary: boolean }>>;

/** Exact line counts via `git diff --no-index` over temp pre/post trees.
 *  One invocation per finalized turn; temp files are always cleaned up.
 *  Files are written under synthetic tokens, never their display paths:
 *  a `../` display would escape the temp tree, and tokens make the
 *  numstat-output → file mapping unambiguous. */
const gitNumstat: NumstatFn = async files => {
	const usable = files.filter(f => f.original !== null || f.modified !== null);
	if (usable.length === 0) return new Map();
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-turndiff-"));
	try {
		const writeSide = async (side: "pre" | "post", token: string, content: string | null): Promise<void> => {
			const target = path.join(dir, side, token);
			await fs.mkdir(path.dirname(target), { recursive: true });
			await fs.writeFile(target, content ?? "", "utf8");
		};
		await Promise.all(
			usable.flatMap((f, i) => [writeSide("pre", `t${i}`, f.original), writeSide("post", `t${i}`, f.modified)]),
		);
		const res = await runGitRead(dir, ["diff", "--no-index", "--numstat", "pre", "post"], 15_000);
		const counts = parseNumstat(res.stdout);
		const normalized = new Map<string, { added: number; deleted: number; binary: boolean }>();
		for (const [filePath, value] of counts) {
			const token = filePath.replace(/^(?:pre|post)\//, "");
			const match = /^t(\d+)$/.exec(token);
			const index = match ? Number(match[1]) : Number.NaN;
			const file = usable[index];
			if (file) normalized.set(file.display, value);
		}
		return normalized;
	} finally {
		await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
	}
};

/** Default whole-tree capture: `git stash create` (index+worktree of tracked
 *  files as one commit, no side effects) plus bounded untracked contents.
 *  Repository discovery first (`rev-parse --show-toplevel`): capture runs
 *  at the repo root, so a turn cwd in a subdirectory still snapshots the
 *  whole tree and ls-files/diff paths are root-relative. Null when the cwd
 *  is not inside a usable repository. */
export const gitCaptureTree: CaptureTreeFn = async cwd => {
	const top = await runGitRead(cwd, ["rev-parse", "--show-toplevel"], 10_000).catch(() => null);
	if (top?.exitCode !== 0) return null;
	const root = canonicalPath(top.stdout.trim());
	const stash = await runGitRead(root, ["stash", "create"], 10_000).catch(() => null);
	if (stash?.exitCode !== 0) return null;
	const untracked = new Map<string, string | null>();
	const oversized = new Set<string>();
	const ls = await runGitRead(root, ["ls-files", "--others", "--exclude-standard", "-z"], 10_000).catch(() => null);
	if (ls && ls.exitCode === 0) {
		const rels = ls.stdout.split("\0").filter(Boolean).slice(0, MAX_FILES_PER_TURN);
		await Promise.all(
			rels.map(async rel => {
				const abs = canonicalPath(path.resolve(root, rel));
				try {
					const stat = await fs.stat(abs);
					if (!stat.isFile()) return;
					if (stat.size > MAX_FILE_BYTES) {
						untracked.set(abs, null);
						oversized.add(abs);
						return;
					}
					untracked.set(abs, await fs.readFile(abs, "utf8"));
				} catch {
					untracked.set(abs, null);
				}
			}),
		);
	}
	return { sha: stash.stdout.trim() || null, root, untracked, oversized };
};

/** One `git cat-file --batch` for every `rev:path`. Falls back to per-path
 *  `git show` only when the batch process itself fails, so a missing blob
 *  still becomes null rather than aborting the turn snapshot. */
async function readGitBlobs(root: string, rev: string, rels: readonly string[]): Promise<Array<string | null>> {
	if (rels.length === 0) return [];
	const stdin = `${rels.map(rel => `${rev}:${rel}`).join("\n")}\n`;
	const batch = await runGitReadBytes(root, ["cat-file", "--batch"], stdin, 15_000).catch(() => null);
	if (batch && batch.exitCode === 0) {
		return parseCatFileBatch(batch.stdout, rels.length).map(blob => (blob.missing ? null : blob.text));
	}
	const out: Array<string | null> = [];
	for (const rel of rels) {
		const res = await runGitRead(root, ["show", `${rev}:${rel}`], 10_000).catch(() => null);
		out.push(res && res.exitCode === 0 ? res.stdout : null);
	}
	return out;
}

/** Default tree delta: tracked changes between the two stash commits (null
 *  sha = HEAD's tree), plus the untracked symmetric/content delta. Texts
 *  come from the commits themselves, so the end state is the capture
 *  instant, not whatever the worktree does later. */
export const gitTreeDiff: TreeDiffFn = async (cwd, start, end) => {
	const out: TreeDiffEntry[] = [];
	// Diff/show run at the repository root: `--name-only` paths are
	// root-relative regardless of the turn cwd.
	const root = start.root ?? end.root ?? cwd;
	const revOf = (capture: TreeCapture): string => capture.sha ?? "HEAD";
	const [revA, revB] = [revOf(start), revOf(end)];
	if (revA !== revB) {
		const names = await runGitRead(root, ["diff", "--name-only", "-z", revA, revB], 15_000).catch(() => null);
		if (names && names.exitCode === 0) {
			const rels = names.stdout.split("\0").filter(Boolean).slice(0, MAX_FILES_PER_TURN);
			const [before, after] = await Promise.all([readGitBlobs(root, revA, rels), readGitBlobs(root, revB, rels)]);
			for (let i = 0; i < rels.length; i++) {
				const rel = rels[i]!;
				const original = before[i] ?? null;
				const modified = after[i] ?? null;
				const tooBig = (text: string | null): boolean =>
					text !== null && Buffer.byteLength(text, "utf8") > MAX_FILE_BYTES;
				const oversized = tooBig(original) || tooBig(modified);
				out.push({
					path: canonicalPath(path.resolve(root, rel)),
					original: oversized ? null : original,
					modified: oversized ? null : modified,
					oversized,
				});
			}
		}
	}
	const untrackedKeys = new Set([...start.untracked.keys(), ...end.untracked.keys()]);
	for (const abs of untrackedKeys) {
		const original = start.untracked.get(abs) ?? null;
		const modified = end.untracked.get(abs) ?? null;
		const oversized = start.oversized.has(abs) || end.oversized.has(abs);
		// An oversized untracked file present on both sides has no comparable
		// texts; assume untouched rather than reporting a phantom change.
		if (oversized && start.untracked.has(abs) && end.untracked.has(abs)) continue;
		if (!oversized && original === modified) continue;
		out.push({ path: abs, original: oversized ? null : original, modified: oversized ? null : modified, oversized });
	}
	return out;
};

/** Write one text as a git blob in the repository object store (dsh
 *  snapshot-storage parity): identical contents dedupe to one object
 *  across files and turns, and the sidecar then carries only the sha.
 *  The objects are ordinary loose objects — the same footprint
 *  `git stash create` already leaves — so an aggressive `git gc` can
 *  prune unreferenced blobs after its grace period; reads then degrade
 *  to null text (entry-derived fallback), never an error. */
async function writeGitBlob(root: string, text: string): Promise<string | null> {
	try {
		const proc = Bun.spawn({
			cmd: ["git", "-C", root, "hash-object", "-w", "--stdin"],
			stdin: new Blob([text]),
			stdout: "pipe",
			stderr: "pipe",
			windowsHide: true,
		});
		const [out, exitCode] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
		const sha = out.trim();
		return exitCode === 0 && /^[0-9a-f]{40,64}$/.test(sha) ? sha : null;
	} catch {
		return null;
	}
}

async function readGitBlob(root: string, sha: string): Promise<string | null> {
	const res = await runGitRead(root, ["cat-file", "blob", sha], 10_000).catch(() => null);
	return res && res.exitCode === 0 ? res.stdout : null;
}

/** Multiset line-diff fallback when git is unavailable: moved lines count as
 *  one removal + one addition (monotonic, never negative). */
function multisetCounts(original: string | null, modified: string | null): { added: number; deleted: number } {
	const countLines = (text: string | null): string[] => (text === null || text === "" ? [] : text.split("\n"));
	const before = countLines(original);
	const after = countLines(modified);
	const remaining = new Map<string, number>();
	for (const line of before) remaining.set(line, (remaining.get(line) ?? 0) + 1);
	let added = 0;
	for (const line of after) {
		const left = remaining.get(line) ?? 0;
		if (left > 0) remaining.set(line, left - 1);
		else added += 1;
	}
	let deleted = 0;
	for (const left of remaining.values()) deleted += left;
	return { added, deleted };
}

interface PendingTurn {
	seq: number;
	startedAt: number;
	/** Canonical turn-start directory (display paths are relative to it). */
	cwd: string;
	/** Canonical repo root from the tree capture, when inside a repository. */
	root: string | null;
	/** Absolute path → pre-image text (null = absent or oversized; oversized tracked separately). */
	pre: Map<string, string | null>;
	oversized: Set<string>;
	/** Whole-tree capture started at begin; awaited at finalize. */
	treeStart: Promise<TreeCapture | null>;
	/** Turn-end capture queued synchronously at agent_end (see
	 *  queueEndCapture); null until queued — finalize then captures lazily. */
	treeEnd: Promise<TreeCapture | null> | null;
}

export interface TurnChangeRecorderOptions {
	numstat?: NumstatFn;
	captureTree?: CaptureTreeFn;
	treeDiff?: TreeDiffFn;
	/** JSONL sidecar to persist finalized turns to / reload from. */
	persistPath?: string;
}

export class TurnChangeRecorder {
	#pending: PendingTurn | null = null;
	#turns: TurnSnapshot[] = [];
	#nextSeq = 1;
	readonly #numstat: NumstatFn;
	readonly #captureTree: CaptureTreeFn;
	readonly #treeDiff: TreeDiffFn;
	readonly #persistPath: string | undefined;

	constructor(options: TurnChangeRecorderOptions = {}) {
		this.#numstat = options.numstat ?? gitNumstat;
		this.#captureTree = options.captureTree ?? gitCaptureTree;
		this.#treeDiff = options.treeDiff ?? gitTreeDiff;
		this.#persistPath = options.persistPath;
		if (this.#persistPath) this.#loadPersisted(this.#persistPath);
	}

	/** Reload persisted turns (best effort: a corrupt/absent file means no
	 *  history, never a broken recorder). */
	#loadPersisted(filePath: string): void {
		try {
			const raw = fsSync.readFileSync(filePath, "utf8");
			const turns: TurnSnapshot[] = [];
			for (const line of raw.split("\n")) {
				if (!line.trim()) continue;
				try {
					const parsed = JSON.parse(line) as TurnSnapshot;
					if (typeof parsed.seq !== "number" || !Array.isArray(parsed.files)) continue;
					turns.push(parsed);
				} catch {
					// skip corrupt lines
				}
			}
			this.#turns = turns.slice(-MAX_TURNS);
			const maxSeq = this.#turns.reduce((max, t) => Math.max(max, t.seq), 0);
			this.#nextSeq = maxSeq + 1;
		} catch {
			// absent sidecar = fresh recorder
		}
	}

	/** Rewrite the sidecar with the retained turns, dropping oldest turns
	 *  until the byte cap fits. Fire-and-forget: persistence must never
	 *  fail a turn. */
	#savePersisted(): void {
		const filePath = this.#persistPath;
		if (!filePath) return;
		void (async () => {
			const kept = [...this.#turns];
			let body = `${kept.map(t => JSON.stringify(t)).join("\n")}\n`;
			while (Buffer.byteLength(body, "utf8") > MAX_PERSIST_BYTES && kept.length > 1) {
				kept.shift();
				body = `${kept.map(t => JSON.stringify(t)).join("\n")}\n`;
			}
			await fs.mkdir(path.dirname(filePath), { recursive: true });
			await fs.writeFile(filePath, body, "utf8");
		})().catch(() => {});
	}

	/** Serializes recording work (dsh TurnRecorder parity): tree captures
	 *  and finalizes run one at a time in turn order, so a fast next turn
	 *  can neither interleave its captures into the previous turn's
	 *  end-state nor append its snapshot before it. Pre-image capture
	 *  (notePreImage) stays synchronous outside the chain — it must land
	 *  before the tool runs. */
	#chain: Promise<void> = Promise.resolve();

	/** Open a turn at agent_start. An abandoned pending turn (previous run
	 *  never ended cleanly in this process) is dropped. The whole-tree
	 *  capture is queued on the recorder chain and runs concurrently with
	 *  the turn. */
	begin(cwd: string): void {
		const canonicalCwd = canonicalPath(cwd);
		const treeStart = this.#chain.then(() => this.#captureTree(canonicalCwd)).catch(() => null);
		this.#chain = treeStart.then(() => {});
		this.#pending = {
			seq: this.#nextSeq++,
			startedAt: Date.now(),
			cwd: canonicalCwd,
			root: null,
			pre: new Map(),
			oversized: new Set(),
			treeStart,
			treeEnd: null,
		};
	}

	/** Canonical paths tool-touched this turn, for the host's synchronous
	 *  post-image read at agent_end (attribution freeze, see finalize). */
	pendingPaths(): string[] {
		const pending = this.#pending;
		if (!pending) return [];
		return [...pending.pre.keys(), ...pending.oversized];
	}

	/** Queue the turn-end tree capture immediately (called synchronously at
	 *  agent_end, before finalize). The capture then runs on the chain slot
	 *  right after the turn-start one instead of whenever finalize reaches
	 *  the head of the chain — shrinking the window where a fast follow-up
	 *  turn's mutations could leak into this turn's end state from
	 *  chain-backlog duration to git spawn latency. Idempotent. */
	queueEndCapture(): void {
		const pending = this.#pending;
		if (!pending || pending.treeEnd) return;
		const treeEnd = this.#chain.then(() => this.#captureTree(pending.cwd)).catch(() => null);
		this.#chain = treeEnd.then(() => {});
		pending.treeEnd = treeEnd;
	}

	/** Whether a pre-image (or oversized mark) already exists for this path. */
	hasPreImage(absPath: string): boolean {
		if (this.#pending === null) return false;
		const key = canonicalPath(absPath);
		return this.#pending.pre.has(key) || this.#pending.oversized.has(key);
	}

	/** Record one file's pre-image. First touch wins — later touches in the
	 *  same turn keep the turn-start image. Paths are canonicalized so the
	 *  host's cwd-resolved form and the tree capture's root-resolved form
	 *  merge onto one key. */
	notePreImage(absPath: string, content: string | null, oversized = false): void {
		const pending = this.#pending;
		if (!pending) return;
		const key = canonicalPath(absPath);
		if (pending.pre.has(key) || pending.oversized.has(key)) return;
		if (pending.pre.size + pending.oversized.size >= MAX_FILES_PER_TURN) return;
		if (oversized) pending.oversized.add(key);
		else pending.pre.set(key, content);
	}

	/** Close the turn at agent_end: read post-images, compute exact counts,
	 *  keep the snapshot. Returns null when nothing was touched. Runs on
	 *  the recorder chain, after every earlier turn's recording work.
	 *  `preReadPostImages` (canonical path → text, read synchronously by the
	 *  host at agent_end) freezes tool post-images at turn end: without it
	 *  the lazy read could observe a fast follow-up turn's early mutation
	 *  and attribute it to this turn. Missing keys fall back to postReader. */
	async finalize(
		postReader: (absPath: string) => Promise<string | null>,
		preReadPostImages?: ReadonlyMap<string, string | null>,
	): Promise<TurnSnapshot | null> {
		const pending = this.#pending;
		this.#pending = null;
		if (!pending) return null;
		const run = this.#chain.then(() => this.#finalizeInner(pending, postReader, preReadPostImages));
		this.#chain = run.then(
			() => {},
			() => {},
		);
		return run;
	}

	async #finalizeInner(
		pending: PendingTurn,
		postReader: (absPath: string) => Promise<string | null>,
		preReadPostImages?: ReadonlyMap<string, string | null>,
	): Promise<TurnSnapshot | null> {
		const postImageOf = async (absPath: string): Promise<string | null> =>
			preReadPostImages?.has(absPath) ? (preReadPostImages.get(absPath) ?? null) : postReader(absPath);
		const displayOf = (absPath: string): string => {
			const rel = path.relative(pending.cwd, absPath);
			const toPosix = (p: string): string => p.split(path.sep).join("/");
			if (rel && !path.isAbsolute(rel)) {
				// Inside the turn cwd: plain relative. Above it (starts with
				// `..`) but still inside the repository: keep the `../` form
				// (dsh display parity). Outside the repo entirely: absolute.
				if (!rel.startsWith("..")) return toPosix(rel);
				if (pending.root) {
					const relRoot = path.relative(pending.root, absPath);
					if (relRoot && !relRoot.startsWith("..") && !path.isAbsolute(relRoot)) return toPosix(rel);
				}
			}
			return absPath;
		};

		// Merged by absolute path, tool-captured entries first (they win):
		// `original === "oversized"` is the sentinel that forces inclusion
		// of text-less oversized files in the changed filter below.
		const merged = new Map<string, { original: string | null; modified: string | null; oversized: boolean }>();
		for (const [absPath, original] of pending.pre) {
			merged.set(absPath, { original, modified: await postImageOf(absPath), oversized: false });
		}
		for (const absPath of pending.oversized) {
			if (merged.has(absPath)) continue;
			merged.set(absPath, { original: "oversized", modified: await postImageOf(absPath), oversized: true });
		}

		// Whole-tree supplement: changes no tool targeted (shell, external).
		const treeStart = await pending.treeStart.catch(() => null);
		if (treeStart?.root) pending.root = canonicalPath(treeStart.root);
		if (treeStart) {
			const treeEnd = pending.treeEnd
				? await pending.treeEnd.catch(() => null)
				: await this.#captureTree(pending.cwd).catch(() => null);
			if (treeEnd) {
				const diffs = await this.#treeDiff(pending.cwd, treeStart, treeEnd).catch(() => [] as TreeDiffEntry[]);
				for (const diff of diffs) {
					const key = canonicalPath(diff.path);
					if (merged.has(key)) continue;
					merged.set(key, {
						original: diff.oversized ? "oversized" : diff.original,
						modified: diff.modified,
						oversized: diff.oversized,
					});
				}
			}
		}

		const entries = [...merged.entries()]
			.slice(0, MAX_FILES_PER_TURN)
			.map(([absPath, e]) => ({ absPath, display: displayOf(absPath), ...e }));

		const changed = entries.filter(e => e.original !== e.modified);
		if (changed.length === 0) return null;

		let counts: Map<string, { added: number; deleted: number; binary: boolean }>;
		try {
			counts = await this.#numstat(
				changed.map(e => ({
					display: e.display,
					original: e.original === "oversized" ? null : e.original,
					modified: e.modified,
				})),
			);
		} catch {
			counts = new Map();
		}

		const files: TurnFileSnapshot[] = changed.map(entry => {
			const oversized =
				entry.oversized ||
				pending.oversized.has(entry.absPath) ||
				(entry.modified !== null && Buffer.byteLength(entry.modified, "utf8") > MAX_FILE_BYTES);
			const binary = !oversized && (isBinaryText(entry.original) || isBinaryText(entry.modified));
			const stat = counts.get(entry.display);
			const fallback = stat
				? { added: stat.added, deleted: stat.deleted }
				: multisetCounts(entry.original === "oversized" ? null : entry.original, entry.modified);
			return {
				path: entry.absPath,
				display: entry.display,
				added: binary ? 0 : fallback.added,
				deleted: binary ? 0 : fallback.deleted,
				binary,
				oversized,
				original: oversized || binary ? null : entry.original === "oversized" ? null : entry.original,
				modified: oversized || binary ? null : entry.modified,
			};
		});

		// Object-store both sides when the turn ran inside a repository:
		// texts become git blobs (deduped across files/turns), the retained
		// snapshot and its sidecar carry only shas. A failed write keeps
		// that side inline — mixed storage per file is supported.
		if (pending.root) {
			const root = pending.root;
			await Promise.all(
				files.map(async file => {
					if (file.original !== null) {
						const sha = await writeGitBlob(root, file.original);
						if (sha) {
							file.originalSha = sha;
							file.original = null;
						}
					}
					if (file.modified !== null) {
						const sha = await writeGitBlob(root, file.modified);
						if (sha) {
							file.modifiedSha = sha;
							file.modified = null;
						}
					}
				}),
			);
		}

		const snapshot: TurnSnapshot = {
			seq: pending.seq,
			startedAt: pending.startedAt,
			endedAt: Date.now(),
			cwd: pending.cwd,
			root: pending.root,
			files,
		};
		this.#turns = [...this.#turns, snapshot].slice(-MAX_TURNS);
		this.#savePersisted();
		return snapshot;
	}

	/** Summaries oldest-first, texts stripped (the diff RPC serves those). */
	summaries(): TurnSummary[] {
		return this.#turns.map(turn => ({
			seq: turn.seq,
			startedAt: turn.startedAt,
			endedAt: turn.endedAt,
			cwd: turn.cwd,
			files: turn.files.map(f => ({
				path: f.path,
				display: f.display,
				added: f.added,
				deleted: f.deleted,
				binary: f.binary,
				oversized: f.oversized,
			})),
		}));
	}

	getFile(seq: number, displayOrAbs: string): TurnFileSnapshot | null {
		const turn = this.#turns.find(t => t.seq === seq);
		if (!turn) return null;
		return turn.files.find(f => f.display === displayOrAbs || f.path === displayOrAbs) ?? null;
	}

	/** One file's turn texts, reading object-stored sides back from the
	 *  repository on demand. A pruned/unreadable blob degrades to null
	 *  text (the panel then falls back), never a throw. */
	async resolveFileTexts(
		seq: number,
		displayOrAbs: string,
	): Promise<{ original: string | null; modified: string | null; binary: boolean; oversized: boolean } | null> {
		const turn = this.#turns.find(t => t.seq === seq);
		if (!turn) return null;
		const file = turn.files.find(f => f.display === displayOrAbs || f.path === displayOrAbs);
		if (!file) return null;
		let { original, modified } = file;
		if (turn.root) {
			const root = turn.root;
			if (file.originalSha) original = await readGitBlob(root, file.originalSha);
			if (file.modifiedSha) modified = await readGitBlob(root, file.modifiedSha);
		}
		return { original, modified, binary: file.binary, oversized: file.oversized };
	}

	discard(): void {
		this.#pending = null;
		this.#turns = [];
		if (this.#persistPath) {
			const filePath = this.#persistPath;
			void fs.unlink(filePath).catch(() => {});
		}
	}
}

/** Cap for the recorder's per-file capture (shared with the host's sync
 *  pre-image read so both sides agree on what "oversized" means). */
export const TURN_SNAPSHOT_MAX_FILE_BYTES = MAX_FILE_BYTES;
