/**
 * Workspace file-content index (settings → 索引库 → 代码库).
 *
 * Zed-style local code indexing: a background scan walks the workspace,
 * stores text-file contents in a SQLite FTS5 table (unicode61 tokenizer —
 * CJK-aware prefix queries), and the GUI queries it for instant search.
 * All data stays local (~/.musepi/agent/cache/file-index.db).
 *
 * Design notes:
 * - FTS5 unicode61 keeps a contiguous CJK run as ONE token, so a Chinese
 *   query like `看板*` (no quotes) is a token prefix match and works for
 *   any length ≥2 — verified against bun:sqlite.
 * - Incremental: rows carry mtime/size; unchanged files are skipped.
 * - Bounds: text files ≤ 2 MiB, at most MAX_FILES (50_000, mirroring the
 *   reference "索引新文件夹 <50,000 文件" cap); binary files (NUL byte)
 *   and the standard heavy directories are skipped.
 */

import { Database } from "bun:sqlite";
import * as fs from "node:fs";
import * as path from "node:path";
import { expandForIndex, expandForQuery } from "../utils/fts-text";

const MAX_FILES = 50_000;
const MAX_FILE_BYTES = 512 * 1024;
/** Soft cap on cumulative raw source bytes kept inside file-index.db. */
const MAX_TOTAL_INDEXED_BYTES = 256 * 1024 * 1024;
/** Directories never indexed (workspace noise, worktrees, build artifacts). */
const SKIP_DIRS = new Set([
	".git",
	".hg",
	".svn",
	"node_modules",
	".venv",
	"venv",
	"dist",
	"build",
	"target",
	".next",
	".cache",
	"__pycache__",
	".turbo",
	".yarn",
	".worktrees",
	".wt",
	"release",
	"vendor",
	"out",
	"coverage",
	".tmp",
	".agent-tmp",
	".kimi-tmp",
]);
const SKIP_EXT = new Set([
	".png",
	".jpg",
	".jpeg",
	".gif",
	".webp",
	".avif",
	".ico",
	".svg",
	".pdf",
	".zip",
	".gz",
	".tar",
	".mp4",
	".mp3",
	".wav",
	".woff",
	".woff2",
	".ttf",
	".otf",
	".icns",
	".sqlite",
	".db",
	".wasm",
	".map",
	".lock",
	".jsonl",
	".log",
	".parquet",
	".bin",
	".node",
	".dll",
	".exe",
	".so",
	".dylib",
	".pdb",
]);
const SKIP_BASENAMES = new Set(["bun.lock", "Cargo.lock", "package-lock.json", "pnpm-lock.yaml", "yarn.lock"]);

/** True for generated/minified bundles that bloat FTS5 without aiding code search. */
export function shouldSkipIndexedFileName(fileName: string): boolean {
	if (SKIP_BASENAMES.has(fileName)) return true;
	const lower = fileName.toLowerCase();
	const ext = path.extname(lower);
	if (SKIP_EXT.has(ext)) return true;
	if (lower.endsWith(".min.js") || lower.endsWith(".min.css")) return true;
	if (lower.includes(".generated.")) return true;
	return false;
}

export interface IndexStatus {
	enabled: boolean;
	dir: string | null;
	files: number;
	lastScan: number | null;
	scanning: boolean;
	skipped: number;
	truncated: boolean;
}

export interface IndexHit {
	path: string;
	snippet: string;
}

/** Convert a raw user query into an FTS5 prefix MATCH (CJK-safe). */
export function prefixQuery(q: string): string {
	return `${q.trim().replace(/\s+/g, " ")}*`;
}

// Bigram expansion lives in utils/fts-text.ts — the daemon's message index
// needs the identical transform, and a second copy would drift.
export { expandCjk, expandForIndex as indexText, expandForQuery as indexQuery } from "../utils/fts-text";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS idx_meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS idx_files (
	path TEXT PRIMARY KEY,
	mtime REAL NOT NULL,
	size INTEGER NOT NULL
);
CREATE VIRTUAL TABLE IF NOT EXISTS idx_fts USING fts5(
	path UNINDEXED,
	content,
	expanded
);
`;

export class FileIndexService {
	#db: Database;
	#dir: string | null = null;
	#enabled = false;
	#files = 0;
	#lastScan: number | null = null;
	#scanning = false;
	#skipped = 0;
	#truncated = false;

	constructor(dbPath: string) {
		fs.mkdirSync(path.dirname(dbPath), { recursive: true });
		this.#db = new Database(dbPath);
		this.#db.run("PRAGMA busy_timeout = 5000");
		this.#db.run("PRAGMA auto_vacuum = INCREMENTAL");
		this.#db.run("PRAGMA journal_mode = WAL");
		this.#db.run("PRAGMA wal_autocheckpoint = 1000");
		this.#db.run(SCHEMA);
		using enabledStatement = this.#db.query("SELECT value FROM idx_meta WHERE key = 'enabled'");
		const row = enabledStatement.get() as { value: string } | undefined;
		this.#enabled = row?.value === "1";
		using countStatement = this.#db.query("SELECT COUNT(*) AS n FROM idx_files");
		this.#files = (countStatement.get() as { n: number }).n;
	}

	get enabled(): boolean {
		return this.#enabled;
	}

	status(): IndexStatus {
		return {
			enabled: this.#enabled,
			dir: this.#dir,
			files: this.#files,
			lastScan: this.#lastScan,
			scanning: this.#scanning,
			skipped: this.#skipped,
			truncated: this.#truncated,
		};
	}

	/** Enable/disable (persisted in idx_meta). */
	setEnabled(on: boolean): void {
		this.#enabled = on;
		using statement = this.#db.query(
			"INSERT INTO idx_meta (key, value) VALUES ('enabled', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
		);
		statement.run(on ? "1" : "0");
	}

	/**
	 * Background incremental scan of `dir`. Walks the tree, upserts changed
	 * text files into FTS5, drops rows whose files vanished. Returns once
	 * the scan finishes (callers may fire-and-forget; status().scanning
	 * reflects the running pass). Safe to call again while running — the
	 * second call awaits the in-flight one.
	 */
	async scan(dir: string): Promise<void> {
		// Throttle: the GUI polls every 2s and re-triggers scans; skip a
		// fresh pass shortly after a completed one (incremental anyway, but
		// the walk itself costs a full readdir sweep on big repos).
		if (this.#lastScan && Date.now() - this.#lastScan < 10_000) return;
		this.#dir = dir;
		if (this.#scanning) {
			// Wait for the running pass to finish, then re-scan (the second
			// call carries a newer snapshot of the tree).
			await this.#inflight;
			return this.scan(dir);
		}
		this.#scanning = true;
		this.#skipped = 0;
		this.#truncated = false;
		const started = Date.now();
		try {
			this.#inflight = this.#scanDir(dir);
			await this.#inflight;
		} finally {
			this.#inflight = null;
			this.#scanning = false;
			this.#lastScan = Date.now();
		}
		console.log(
			`[file-index] scan done: ${this.#files} files, ${this.#skipped} skipped, ${Date.now() - started}ms (${dir})`,
		);
	}

	#inflight: Promise<void> | null = null;

	async #scanDir(dir: string): Promise<void> {
		const seen = new Set<string>();
		let skipped = 0;
		using upsert = this.#db.prepare(
			"INSERT INTO idx_files (path, mtime, size) VALUES (?, ?, ?) ON CONFLICT(path) DO UPDATE SET mtime = excluded.mtime, size = excluded.size",
		);
		using insertFts = this.#db.prepare("INSERT INTO idx_fts (path, content, expanded) VALUES (?, ?, ?)");
		using updateContent = this.#db.prepare("UPDATE idx_fts SET content = ?, expanded = ? WHERE path = ?");
		using deleteRow = this.#db.prepare("DELETE FROM idx_files WHERE path = ?");
		using deleteFts = this.#db.prepare("DELETE FROM idx_fts WHERE path = ?");

		let files = 0;
		let tx = 0;
		let indexedBytes = 0;

		// COMMIT the current batch and open a fresh transaction. Callers
		// must re-run BEGIN themselves (a dangling open transaction makes
		// the next scan's BEGIN throw "within a transaction").
		const commit = (): void => {
			this.#db.run("COMMIT");
			tx = 0;
		};

		const walk = async (abs: string): Promise<void> => {
			let entries: fs.Dirent[];
			try {
				entries = await fs.promises.readdir(abs, { withFileTypes: true });
			} catch {
				return; // unreadable — skip silently
			}
			for (const ent of entries) {
				if (files >= MAX_FILES || indexedBytes >= MAX_TOTAL_INDEXED_BYTES) {
					this.#truncated = true;
					return;
				}
				const p = path.join(abs, ent.name);
				if (ent.isDirectory()) {
					if (!SKIP_DIRS.has(ent.name)) await walk(p);
					continue;
				}
				if (!ent.isFile()) continue;
				if (shouldSkipIndexedFileName(ent.name)) continue;
				seen.add(p);
				files++;
				try {
					const st = await fs.promises.stat(p);
					if (st.size > MAX_FILE_BYTES) {
						skipped++;
						continue;
					}
					if (indexedBytes + st.size > MAX_TOTAL_INDEXED_BYTES) {
						this.#truncated = true;
						return;
					}
					indexedBytes += st.size;
					using existingStatement = this.#db.query("SELECT mtime, size FROM idx_files WHERE path = ?");
					const existing = existingStatement.get(p) as { mtime: number; size: number } | undefined;
					if (existing && existing.mtime === st.mtimeMs && existing.size === st.size) {
						continue; // unchanged
					}
					const buf = await fs.promises.readFile(p);
					if (buf.includes(0)) {
						skipped++;
						continue; // binary
					}
					const text = buf.toString("utf8");
					if (existing) {
						updateContent.run(text, expandForIndex(text), p);
						upsert.run(p, st.mtimeMs, st.size);
					} else {
						insertFts.run(p, text, expandForIndex(text));
						upsert.run(p, st.mtimeMs, st.size);
					}
					if (++tx >= 500) {
						commit();
						this.#db.run("BEGIN");
					}
				} catch {
					// unreadable/vanished mid-scan — skip
				}
			}
		};

		this.#db.run("BEGIN");
		try {
			await walk(dir);
			if (tx > 0) commit();
			else this.#db.run("COMMIT");
		} catch {
			try {
				this.#db.run("ROLLBACK");
			} catch {
				// already committed
			}
		}

		// Drop rows whose files disappeared since the last scan (chunked —
		// SQLite binds at most 999 params per statement) inside one transaction.
		using allStatement = this.#db.query("SELECT path FROM idx_files");
		const all = allStatement.all() as { path: string }[];
		const gone = all.filter(r => !seen.has(r.path));
		if (gone.length > 0) {
			const chunkSize = 400;
			this.#db.run("BEGIN");
			try {
				for (let i = 0; i < gone.length; i += chunkSize) {
					const chunk = gone.slice(i, i + chunkSize);
					const placeholders = chunk.map(() => "?").join(",");
					using deleteFilesStatement = this.#db.query(`DELETE FROM idx_files WHERE path IN (${placeholders})`);
					deleteFilesStatement.run(...chunk.map(r => r.path));
					using deleteFtsStatement = this.#db.query(`DELETE FROM idx_fts WHERE path IN (${placeholders})`);
					deleteFtsStatement.run(...chunk.map(r => r.path));
				}
				this.#db.run("COMMIT");
			} catch {
				try {
					this.#db.run("ROLLBACK");
				} catch {
					// ignore
				}
			}
			this.compact();
		} else if (indexedBytes > 0) {
			this.checkpointWal();
		}

		using countStatement = this.#db.query("SELECT COUNT(*) AS n FROM idx_files");
		this.#files = (countStatement.get() as { n: number }).n;
		this.#skipped += skipped;
	}

	/** Checkpoint WAL to keep the `-wal` sidecar small after large scans. */
	checkpointWal(): void {
		try {
			this.#db.run("PRAGMA wal_checkpoint(TRUNCATE)");
		} catch {
			// busy reader — defer until next scan
		}
	}

	/** Reclaim freed pages and truncate WAL without blocking normal queries. */
	compact(maxPages = 2048): void {
		try {
			this.#db.run(`PRAGMA incremental_vacuum(${Math.max(1, Math.floor(maxPages))})`);
		} catch {
			// auto_vacuum may not be INCREMENTAL on legacy DBs
		}
		this.checkpointWal();
	}

	/** FTS5 prefix search over indexed file contents (snippet from the
	 *  original content column; matching on the bigram-expanded column).
	 *  Gated on `#enabled`: with the index switched off the FTS table is
	 *  left untouched (clearing data is a product decision) but queries
	 *  report no matches — "索引关闭" means the feature is dark, not that
	 *  stale rows keep answering searches. */
	search(query: string, limit = 30): IndexHit[] {
		if (!this.#enabled) return [];
		if (!query.trim()) return [];
		try {
			using statement = this.#db.query(
				`SELECT path, snippet(idx_fts, 1, '\u0001', '\u0002', '…', 16) AS snip
				 FROM idx_fts WHERE expanded MATCH ? ORDER BY rank LIMIT ?`,
			);
			const rows = statement.all(expandForQuery(query), limit) as { path: string; snip: string }[];
			return rows.map(r => ({ path: r.path, snippet: r.snip }));
		} catch {
			// Malformed query (e.g. bare `*`) — treat as no matches.
			return [];
		}
	}

	close(): void {
		try {
			this.#db.close();
		} catch {
			// already closed
		}
	}
}
