/**
 * Enforce transparent session-compression boundaries on logical session paths.
 *
 * Why: persisted transcripts may live on disk as `<name>.jsonl` or cold-compressed
 * `<name>.jsonl.zst`, while code passes the logical `.jsonl` string around. Calling
 * raw `fs.existsSync`/`stat`/`open`/`readFile` or `Bun.file` directly on
 * `sessionFile`, `transcriptPath`, or `sessionPath` treats cold-compressed files
 * as missing (ghost pruning, broken transcript panels, duplicate imports).
 *
 * Route session-path probing and reads through `resolveExistingPhysicalPath[Sync]`,
 * `readMaybeCompressed*`, `readTranscriptChunk`, or `SessionStorage`.
 *
 *   bun scripts/check-session-fs-boundary.ts
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { $ } from "bun";
import { stripNonCode } from "./check-no-module-mocking";

export interface SessionFsBoundaryHit {
	/** Repo-relative POSIX path. */
	file: string;
	/** 1-based line number of the call. */
	line: number;
	/** Matched call expression. */
	call: string;
}

/**
 * Modules allowed to touch raw session paths on disk directly because they own
 * physical path resolution, compression, storage backends, or tail-sync reads.
 */
export const ALLOWLISTED_FILES: ReadonlySet<string> = new Set([
	"packages/coding-agent/src/session/session-compression.ts",
	"packages/coding-agent/src/session/session-storage.ts",
	"packages/coding-agent/src/modes/components/agent-transcript-viewer.ts",
	// `@musepi/musepi-stats` sits outside `coding-agent` and handles `.jsonl` -> `.jsonl.zst` fallback directly.
	"packages/stats/src/aggregator.ts",
]);

const RAW_FS_CALL =
	/(?:^|[^\w$.])((?:fs\s*\.\s*(?:promises\s*\.\s*)?|fsp\s*\.\s*)?(?:existsSync|statSync|lstatSync|stat|lstat|openSync|open|readFileSync|readFile)|Bun\s*\.\s*file)\s*\(\s*([^,\n)]+)/g;
const LOGICAL_SESSION_PATH_ARG =
	/^(?:(?:this\s*\.\s*)?(?:#?[A-Za-z_$][\w$]*\s*\??\.\s*)*)#?(?:sessionFile|transcriptPath|sessionPath)$/;
const SCANNED_SOURCE_RE = /^(?:packages|apps)\/[^/]+\/src\/.+\.tsx?$/;
const TEST_FILE_RE = /\.(?:test|spec)\.tsx?$/;

function normalizeRepoPath(file: string): string {
	return file.replace(/\\/g, "/");
}

export function findRawSessionFsCalls(file: string, source: string): SessionFsBoundaryHit[] {
	const normalized = normalizeRepoPath(file);
	if (ALLOWLISTED_FILES.has(normalized)) return [];

	const hits: SessionFsBoundaryHit[] = [];
	const lines = stripNonCode(source).split("\n");
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index] ?? "";
		for (const match of line.matchAll(RAW_FS_CALL)) {
			const call = (match[1] ?? "").replace(/\s+/g, "");
			const arg = (match[2] ?? "").trim();
			if (LOGICAL_SESSION_PATH_ARG.test(arg)) {
				hits.push({ file: normalized, line: index + 1, call });
			}
		}
	}
	return hits;
}

async function main(): Promise<void> {
	const listed = await $`git ls-files ${"*.ts"} ${"*.tsx"}`.quiet().nothrow();
	if (listed.exitCode !== 0) throw new Error("git ls-files failed");
	const files = listed
		.text()
		.split("\n")
		.map(line => normalizeRepoPath(line.trim()))
		.filter(file => SCANNED_SOURCE_RE.test(file) && !TEST_FILE_RE.test(file));

	const hits: SessionFsBoundaryHit[] = [];
	for (const file of files) {
		let source: string;
		try {
			source = await fs.promises.readFile(path.resolve(file), "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
			throw error;
		}
		hits.push(...findRawSessionFsCalls(file, source));
	}

	if (hits.length > 0) {
		for (const hit of hits) {
			console.error(`  ${hit.file}:${hit.line}: ${hit.call}(<session path>)`);
		}
		console.error(
			"\nsession-fs-boundary: raw fs/Bun.file access on logical session paths bypasses cold-compressed" +
				"\n.jsonl.zst siblings. Use resolveExistingPhysicalPath[Sync], readMaybeCompressed*," +
				"\nreadTranscriptChunk, or SessionStorage instead.",
		);
		process.exit(1);
	}
	console.log("session-fs-boundary: OK — no raw fs/Bun.file calls on logical session paths");
}

if (import.meta.main) await main();
