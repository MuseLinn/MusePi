import { Database, type Statement } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { withStatsSyncLock } from "@musepi/musepi-stats/aggregator";
import { type GcResult, runGc, runGcCommand } from "@musepi/pi-coding-agent/cli/gc-cli";
import { Settings } from "@musepi/pi-coding-agent/config/settings";
import { compressFileToZst } from "@musepi/pi-coding-agent/session/session-compression";
import {
	getAgentDir,
	getBlobsDir,
	getHistoryDbPath,
	getSessionsDir,
	setAgentDir,
	setProjectDir,
} from "@musepi/pi-utils";
import { runCli } from "../src/cli";
import { beginSettingsTest, restoreSettingsTestState, type SettingsTestState } from "./helpers/settings-test-state";

function openTestDatabase(dbPath: string): Database {
	const db = new Database(dbPath);
	const statements = new Set<Statement>();
	const prepare = db.prepare.bind(db);
	db.prepare = ((...args: unknown[]) => {
		const statement = Reflect.apply(prepare, db, args) as Statement;
		statements.add(statement);
		const finalize = statement.finalize.bind(statement);
		statement.finalize = () => {
			statements.delete(statement);
			finalize();
		};
		return statement;
	}) as Database["prepare"];
	const close = db.close.bind(db);
	db.close = () => {
		for (const statement of statements) statement.finalize();
		close();
	};
	return db;
}

let root: string;
let writes: string[] = [];
let stderrWrites: string[] = [];
let stdoutSpy: { mockRestore(): void } | undefined;
let stderrSpy: { mockRestore(): void } | undefined;
let settingsState: SettingsTestState | undefined;
const originalExitCode = process.exitCode;

beforeEach(async () => {
	settingsState = beginSettingsTest();
	root = await fs.mkdtemp(path.join(os.tmpdir(), "omp-gc-"));
	writes = [];
	stderrWrites = [];
	process.exitCode = 0;
	stdoutSpy = spyOn(process.stdout, "write").mockImplementation(chunk => {
		writes.push(String(chunk));
		return true;
	});
	stderrSpy = spyOn(process.stderr, "write").mockImplementation(chunk => {
		stderrWrites.push(String(chunk));
		return true;
	});
});

afterEach(async () => {
	stdoutSpy?.mockRestore();
	stdoutSpy = undefined;
	stderrSpy?.mockRestore();
	stderrSpy = undefined;
	process.exitCode = originalExitCode;
	restoreSettingsTestState(settingsState);
	settingsState = undefined;
	await fs.rm(root, { recursive: true, force: true });
});

function hashFor(label: string): string {
	return new Bun.SHA256().update(label).digest("hex");
}

async function writeSession(
	agentDir: string,
	project: string,
	id: string,
	status: "complete" | "pending" | "interrupted",
	options: { blobRef?: string; ageDays?: number; filename?: string } = {},
): Promise<string> {
	const sessionDir = path.join(getSessionsDir(agentDir), project);
	await fs.mkdir(sessionDir, { recursive: true });
	const file = path.join(sessionDir, `${options.filename ?? id}.jsonl`);
	const lines = [
		JSON.stringify({ type: "session", version: 3, id, timestamp: "2026-01-01T00:00:00.000Z", cwd: "/tmp" }),
	];
	if (options.blobRef) {
		lines.push(JSON.stringify({ type: "message", message: { role: "user", content: options.blobRef } }));
	}
	if (status === "complete") {
		lines.push(JSON.stringify({ type: "message", message: { role: "assistant", content: [] } }));
	} else if (status === "pending") {
		lines.push(JSON.stringify({ type: "message", message: { role: "user", content: "waiting" } }));
	} else {
		lines.push(
			JSON.stringify({
				type: "message",
				message: { role: "assistant", content: [{ type: "toolCall", id: "tool-1" }] },
			}),
		);
	}
	await Bun.write(file, `${lines.join("\n")}\n`);
	if (options.ageDays !== undefined) {
		const ts = new Date(Date.now() - options.ageDays * 86_400_000);
		await fs.utimes(file, ts, ts);
	}
	return file;
}

async function writeBlob(agentDir: string, hash: string, content: string): Promise<string> {
	const file = path.join(getBlobsDir(agentDir), hash);
	await fs.mkdir(path.dirname(file), { recursive: true });
	await Bun.write(file, content);
	return file;
}

async function agePath(file: string, ageDays = 1): Promise<void> {
	const ts = new Date(Date.now() - ageDays * 86_400_000);
	await fs.utimes(file, ts, ts);
}

async function writeConfig(agentDir: string, body: string): Promise<void> {
	await fs.mkdir(agentDir, { recursive: true });
	await Bun.write(path.join(agentDir, "config.yml"), body);
}

async function writeProjectConfig(projectDir: string, body: string): Promise<void> {
	const configDir = path.join(projectDir, ".omp");
	await fs.mkdir(configDir, { recursive: true });
	await Bun.write(path.join(configDir, "config.yml"), body);
}

describe("runGcCommand blob sweep", () => {
	test("uses the active configured agent dir when --agent-dir is omitted", async () => {
		const originalAgentDir = getAgentDir();
		try {
			setAgentDir(root);
			await agePath(await writeBlob(root, hashFor("orphan"), "orphan"));

			const result = await runGcCommand({ flags: { blobs: true } });

			expect(result.agentDir).toBe(root);
			expect(result.blobs?.wouldDelete).toBe(1);
		} finally {
			setAgentDir(originalAgentDir);
		}
	});

	test("dry-run reports unreferenced blobs without deleting them", async () => {
		const hash = hashFor("orphan");
		const blob = await writeBlob(root, hash, "orphan");
		await agePath(blob);

		const result = await runGcCommand({ flags: { agentDir: root, blobs: true } });

		expect(result.blobs?.wouldDelete).toBe(1);
		expect(result.blobs?.deleted).toBe(0);
		expect(await Bun.file(blob).exists()).toBe(true);
	});

	test("--apply deletes unreferenced blobs and keeps referenced blobs", async () => {
		const orphanHash = hashFor("orphan");
		const referencedHash = hashFor("referenced");
		const orphan = await writeBlob(root, orphanHash, "orphan");
		const referenced = await writeBlob(root, referencedHash, "referenced");
		await agePath(orphan);
		await agePath(referenced);
		await writeSession(root, "project", "session-1", "complete", {
			blobRef: `blob:sha256:${referencedHash}`,
		});

		const result = await runGcCommand({ flags: { agentDir: root, blobs: true, apply: true } });

		expect(result.blobs?.wouldDelete).toBe(1);
		expect(result.blobs?.deleted).toBe(1);
		expect(await Bun.file(orphan).exists()).toBe(false);
		expect(await Bun.file(referenced).exists()).toBe(true);
	});

	test("--apply keeps fresh unreferenced blobs out of sweep candidates", async () => {
		const blob = await writeBlob(root, hashFor("fresh-orphan"), "fresh");

		const result = await runGcCommand({ flags: { agentDir: root, blobs: true, apply: true } });

		expect(result.blobs?.wouldDelete).toBe(0);
		expect(result.blobs?.deleted).toBe(0);
		expect(await Bun.file(blob).exists()).toBe(true);
	});

	test("--apply scans recoverable session backups before deleting blobs", async () => {
		const referencedHash = hashFor("backup-reference");
		const referenced = await writeBlob(root, referencedHash, "referenced");
		await agePath(referenced);
		const sessionDir = path.join(getSessionsDir(root), "project");
		await fs.mkdir(sessionDir, { recursive: true });
		await Bun.write(
			path.join(sessionDir, "lost.jsonl.1234567890.bak"),
			[
				JSON.stringify({ type: "session", version: 3, id: "lost", timestamp: "2026-01-01T00:00:00.000Z" }),
				JSON.stringify({ type: "message", message: { role: "user", content: `blob:sha256:${referencedHash}` } }),
				"",
			].join("\n"),
		);

		const result = await runGcCommand({ flags: { agentDir: root, blobs: true, apply: true } });

		expect(result.blobs?.referenced).toBe(1);
		expect(result.blobs?.wouldDelete).toBe(0);
		expect(result.blobs?.deleted).toBe(0);
		expect(await Bun.file(referenced).exists()).toBe(true);
	});

	test("uses configured gc selectors and retention defaults", async () => {
		await agePath(await writeBlob(root, hashFor("orphan"), "orphan"));
		await writeSession(root, "project", "archive-me", "complete", { ageDays: 10 });
		await writeConfig(
			root,
			[
				"gc:",
				"  blobs: false",
				"  archive: true",
				"  wal: false",
				"  coldArchiveAfterDays: 7",
				"  retainNewestGlobal: 0",
				"  retainNewestPerCwd: 0",
				"",
			].join("\n"),
		);

		const result = await runGcCommand({ flags: { agentDir: root, apply: true } });

		expect(result.blobs).toBeUndefined();
		expect(result.wal).toBeUndefined();
		expect(result.archive?.archived).toBe(1);
		expect(await Bun.file(path.join(root, "archive", "sessions", "project", "archive-me.jsonl.gz")).exists()).toBe(
			true,
		);
	});

	test("--apply loads gc config from each requested agent dir", async () => {
		const initializedAgentDir = path.join(root, "initialized-agent");
		const targetAgentDir = path.join(root, "target-agent");
		await writeConfig(
			initializedAgentDir,
			["gc:", "  blobs: false", "  archive: false", "  wal: false", ""].join("\n"),
		);
		await Settings.init({ agentDir: initializedAgentDir });
		await writeSession(targetAgentDir, "project", "archive-me", "complete", { ageDays: 10 });
		await writeConfig(
			targetAgentDir,
			[
				"gc:",
				"  blobs: false",
				"  archive: true",
				"  wal: false",
				"  coldArchiveAfterDays: 7",
				"  retainNewestGlobal: 0",
				"  retainNewestPerCwd: 0",
				"",
			].join("\n"),
		);

		const result = await runGcCommand({ flags: { agentDir: targetAgentDir, apply: true } });

		expect(result.blobs).toBeUndefined();
		expect(result.wal).toBeUndefined();
		expect(result.archive?.archived).toBe(1);
		expect(
			await Bun.file(path.join(targetAgentDir, "archive", "sessions", "project", "archive-me.jsonl.gz")).exists(),
		).toBe(true);
	});

	test("invalid configured archive age falls back to schema default", async () => {
		const session = await writeSession(root, "project", "too-new", "complete", { ageDays: 1 });
		await writeConfig(
			root,
			[
				"gc:",
				"  blobs: false",
				"  archive: true",
				"  wal: false",
				"  coldArchiveAfterDays: nope",
				"  retainNewestGlobal: 0",
				"  retainNewestPerCwd: 0",
				"",
			].join("\n"),
		);

		const result = await runGcCommand({ flags: { agentDir: root, apply: true } });

		expect(result.archive?.wouldArchive).toBe(0);
		expect(result.archive?.archived).toBe(0);
		expect(await Bun.file(session).exists()).toBe(true);
	});

	test("invalid configured retention counts fall back to schema defaults", async () => {
		const session = await writeSession(root, "project", "kept-by-default", "complete", { ageDays: 90 });
		await writeConfig(
			root,
			[
				"gc:",
				"  blobs: false",
				"  archive: true",
				"  wal: false",
				"  coldArchiveAfterDays: 0",
				"  retainNewestGlobal: nope",
				"  retainNewestPerCwd: nope",
				"",
			].join("\n"),
		);

		const result = await runGcCommand({ flags: { agentDir: root, apply: true } });

		expect(result.archive?.keptNewestGlobal).toBe(1);
		expect(result.archive?.archived).toBe(0);
		expect(await Bun.file(session).exists()).toBe(true);
	});

	test("explicit selectors override disabled gc config", async () => {
		const blob = await writeBlob(root, hashFor("orphan"), "orphan");
		await agePath(blob);
		await writeConfig(root, ["gc:", "  blobs: false", "  archive: false", "  wal: false", ""].join("\n"));

		const result = await runGcCommand({ flags: { agentDir: root, blobs: true, apply: true } });

		expect(result.blobs?.deleted).toBe(1);
		expect(result.archive).toBeUndefined();
		expect(result.wal).toBeUndefined();
		expect(await Bun.file(blob).exists()).toBe(false);
	});

	test("dry-run reads gc config without initializing settings storage", async () => {
		await writeSession(root, "project", "archive-me", "complete", { ageDays: 10 });
		await writeConfig(
			root,
			[
				"gc:",
				"  blobs: false",
				"  archive: true",
				"  wal: false",
				"  coldArchiveAfterDays: 7",
				"  retainNewestGlobal: 0",
				"  retainNewestPerCwd: 0",
				"",
			].join("\n"),
		);

		const result = await runGcCommand({ flags: { agentDir: root } });

		expect(result.blobs).toBeUndefined();
		expect(result.archive?.wouldArchive).toBe(1);
		expect(result.archive?.archived).toBe(0);
		expect(result.wal).toBeUndefined();
		expect(await Bun.file(path.join(root, "agent.db")).exists()).toBe(false);
		expect(await Bun.file(path.join(root, "settings.json.bak")).exists()).toBe(false);
	});

	test("dry-run merges project gc settings like apply without initializing settings storage", async () => {
		const projectRoot = path.join(root, "project-root");
		await fs.mkdir(projectRoot, { recursive: true });
		setProjectDir(projectRoot);
		await writeSession(root, "project", "archive-me", "complete", { ageDays: 10 });
		await writeConfig(
			root,
			[
				"gc:",
				"  blobs: false",
				"  archive: false",
				"  wal: false",
				"  coldArchiveAfterDays: 30",
				"  retainNewestGlobal: 1",
				"  retainNewestPerCwd: 1",
				"",
			].join("\n"),
		);
		await writeProjectConfig(
			projectRoot,
			[
				"gc:",
				"  archive: true",
				"  coldArchiveAfterDays: 7",
				"  retainNewestGlobal: 0",
				"  retainNewestPerCwd: 0",
				"",
			].join("\n"),
		);

		const dryRun = await runGcCommand({ flags: { agentDir: root } });

		expect(dryRun.blobs).toBeUndefined();
		expect(dryRun.archive?.wouldArchive).toBe(1);
		expect(dryRun.archive?.archived).toBe(0);
		expect(dryRun.wal).toBeUndefined();
		expect(await Bun.file(path.join(root, "agent.db")).exists()).toBe(false);
		expect(await Bun.file(path.join(root, "settings.json.bak")).exists()).toBe(false);

		const applied = await runGcCommand({ flags: { agentDir: root, apply: true } });

		expect(applied.archive?.archived).toBe(1);
	});
});

describe("runGcCommand history checkpoint", () => {
	test("dry-run reports WAL checkpoint without truncating it", async () => {
		const dbPath = getHistoryDbPath(root);
		await fs.mkdir(path.dirname(dbPath), { recursive: true });
		const db = openTestDatabase(dbPath);
		db.run("PRAGMA journal_mode=WAL");
		db.run("CREATE TABLE history (id INTEGER PRIMARY KEY, prompt TEXT)");
		db.run("INSERT INTO history (prompt) VALUES ('hello')");
		const walPath = `${dbPath}-wal`;
		const walBytes = (await fs.stat(walPath)).size;

		const result = await runGcCommand({ flags: { agentDir: root, wal: true } });
		const afterBytes = (await fs.stat(walPath)).size;
		db.close();

		expect(result.wal?.wouldCheckpoint).toBe(true);
		expect(result.wal?.checkpointed).toBe(false);
		expect(result.wal?.walBytes).toBeGreaterThan(0);
		expect(afterBytes).toBe(walBytes);
	});

	test("--apply checkpoints history WAL", async () => {
		const dbPath = getHistoryDbPath(root);
		await fs.mkdir(path.dirname(dbPath), { recursive: true });
		const db = openTestDatabase(dbPath);
		db.run("PRAGMA journal_mode=WAL");
		db.run("CREATE TABLE history (id INTEGER PRIMARY KEY, prompt TEXT)");
		db.run("INSERT INTO history (prompt) VALUES ('hello')");
		db.close();

		const result = await runGcCommand({ flags: { agentDir: root, wal: true, apply: true } });

		expect(result.wal?.checkpointed).toBe(true);
		expect(result.wal?.walBytes).toBe(0);
		const walBytesAfterCheckpoint = await fs.stat(`${dbPath}-wal`).then(
			stat => stat.size,
			error => {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
				throw error;
			},
		);
		expect(walBytesAfterCheckpoint).toBe(0);
	});

	test("--apply propagates WAL checkpoint failures and releases the gc lock", async () => {
		const dbPath = getHistoryDbPath(root);
		await fs.mkdir(dbPath, { recursive: true });

		await expect(runGcCommand({ flags: { agentDir: root, wal: true, apply: true } })).rejects.toThrow(
			"unable to open database file",
		);

		expect(await Bun.file(path.join(root, "gc.lock")).exists()).toBe(false);
	});

	test("--apply reports busy WAL checkpoints and releases the gc lock", async () => {
		const dbPath = getHistoryDbPath(root);
		await fs.mkdir(path.dirname(dbPath), { recursive: true });
		const writer = openTestDatabase(dbPath);
		const reader = openTestDatabase(dbPath);
		try {
			writer.run("PRAGMA journal_mode=WAL");
			writer.run("CREATE TABLE history (id INTEGER PRIMARY KEY, prompt TEXT)");
			writer.run("INSERT INTO history (prompt) VALUES ('before-reader')");
			reader.run("PRAGMA journal_mode=WAL");
			reader.run("BEGIN");
			reader.prepare("SELECT * FROM history").all();
			writer.run("INSERT INTO history (prompt) VALUES ('after-reader')");

			await expect(runGcCommand({ flags: { agentDir: root, wal: true, apply: true } })).rejects.toThrow(
				`WAL checkpoint failed for ${dbPath}: busy=1`,
			);

			expect(await Bun.file(path.join(root, "gc.lock")).exists()).toBe(false);
		} finally {
			try {
				reader.run("COMMIT");
			} catch {}
			reader.close();
			writer.close();
		}
	}, 10_000);
});

describe("runGcCommand cold-session archive", () => {
	test("archives old completed sessions while honoring keep-count and active-status skips", async () => {
		const archiveMe = await writeSession(root, "project", "archive-me", "complete", { ageDays: 90 });
		// 60d keeps keep-recent cold-eligible (>30d cutoff) yet unambiguously newer than
		// archive-me's 90d, so retainNewestGlobal:1 deterministically protects it regardless
		// of readdir order when two sessions would otherwise share an mtime millisecond.
		const keepRecent = await writeSession(root, "project", "keep-recent", "complete", { ageDays: 60 });
		const pending = await writeSession(root, "project", "pending", "pending", { ageDays: 90 });
		const interrupted = await writeSession(root, "project", "interrupted", "interrupted", { ageDays: 90 });
		await fs.mkdir(archiveMe.slice(0, -".jsonl".length), { recursive: true });
		await Bun.write(path.join(archiveMe.slice(0, -".jsonl".length), "0.bash.log"), "artifact");

		const result = await runGcCommand({
			flags: {
				agentDir: root,
				archive: true,
				coldArchiveAfterDays: 30,
				retainNewestGlobal: 1,
				retainNewestPerCwd: 0,
				apply: true,
			},
		});
		const archived = path.join(root, "archive", "sessions", "project", "archive-me.jsonl.gz");

		expect(result.archive?.archived).toBe(1);
		expect(result.archive?.skippedActive).toBe(2);
		expect(await Bun.file(archiveMe).exists()).toBe(false);
		expect(await Bun.file(archived).exists()).toBe(true);
		expect(new TextDecoder().decode(gunzipSync(await Bun.file(archived).bytes()))).toContain('"archive-me"');
		expect(await Bun.file(path.join(archived.slice(0, -".jsonl.gz".length), "0.bash.log")).exists()).toBe(true);
		expect(await Bun.file(keepRecent).exists()).toBe(true);
		expect(await Bun.file(pending).exists()).toBe(true);
		expect(await Bun.file(interrupted).exists()).toBe(true);
	});

	test("skips archiving parent sessions with live nested sessions", async () => {
		const parent = await writeSession(root, "project", "parent", "complete", { ageDays: 90 });
		const artifactsDir = parent.slice(0, -".jsonl".length);
		const nested = path.join(artifactsDir, "Tan-nested.jsonl");
		await fs.mkdir(artifactsDir, { recursive: true });
		await Bun.write(
			nested,
			[
				JSON.stringify({ type: "session", version: 3, id: "Tan-nested", timestamp: "2026-01-01T00:00:00.000Z" }),
				JSON.stringify({ type: "message", message: { role: "user", content: "waiting" } }),
				"",
			].join("\n"),
		);
		await agePath(nested, 90);

		const result = await runGcCommand({
			flags: {
				agentDir: root,
				archive: true,
				coldArchiveAfterDays: 30,
				retainNewestGlobal: 0,
				retainNewestPerCwd: 0,
				apply: true,
			},
		});

		expect(result.archive?.skippedActive).toBe(1);
		expect(result.archive?.archived).toBe(0);
		expect(await Bun.file(parent).exists()).toBe(true);
		expect(await Bun.file(nested).exists()).toBe(true);
		expect(await Bun.file(path.join(root, "archive", "sessions", "project", "parent.jsonl.gz")).exists()).toBe(false);
	});

	test("removes archived session rows from history and rebuilds FTS", async () => {
		await writeSession(root, "project", "archive-me", "complete", { ageDays: 90 });
		const dbPath = getHistoryDbPath(root);
		await fs.mkdir(path.dirname(dbPath), { recursive: true });
		const db = openTestDatabase(dbPath);
		db.run("CREATE TABLE history (id INTEGER PRIMARY KEY AUTOINCREMENT, prompt TEXT NOT NULL, session_id TEXT)");
		db.run("CREATE VIRTUAL TABLE history_fts USING fts5(prompt, content='history', content_rowid='id')");
		db.run("INSERT INTO history (prompt, session_id) VALUES ('old prompt', 'archive-me')");
		db.run("INSERT INTO history (prompt, session_id) VALUES ('new prompt', 'keep-me')");
		db.run("INSERT INTO history_fts(history_fts) VALUES('rebuild')");
		db.close();

		const result = await runGcCommand({
			flags: {
				agentDir: root,
				archive: true,
				coldArchiveAfterDays: 30,
				retainNewestGlobal: 0,
				retainNewestPerCwd: 0,
				apply: true,
			},
		});

		const check = openTestDatabase(dbPath);
		const rows = check.prepare("SELECT session_id FROM history ORDER BY id").all() as Array<{ session_id: string }>;
		const ftsRows = check
			.prepare("SELECT h.session_id FROM history_fts f JOIN history h ON h.id = f.rowid ORDER BY h.id")
			.all() as Array<{ session_id: string }>;
		check.close();

		expect(result.archive?.historyRowsDeleted).toBe(1);
		expect(result.archive?.ftsRebuilt).toBe(true);
		expect(rows.map(row => row.session_id)).toEqual(["keep-me"]);
		expect(ftsRows.map(row => row.session_id)).toEqual(["keep-me"]);
	});

	test("removes archived main and nested session rows from stats", async () => {
		const session = await writeSession(root, "project", "archive-me", "complete", { ageDays: 90 });
		const nestedSession = path.join(session.slice(0, -".jsonl".length), "nested.jsonl");
		const keepSession = path.join(getSessionsDir(root), "project", "keep.jsonl");
		const statsDbPath = path.join(root, "stats.db");
		const tables = ["messages", "user_messages", "tool_calls", "file_offsets"] as const;
		const db = openTestDatabase(statsDbPath);
		for (const table of tables) {
			db.run(`CREATE TABLE ${table} (session_file TEXT NOT NULL)`);
			const insert = db.prepare(`INSERT INTO ${table} (session_file) VALUES (?)`);
			insert.run(session);
			insert.run(nestedSession);
			insert.run(keepSession);
		}
		db.close();

		const dryRun = await runGcCommand({
			flags: {
				agentDir: root,
				archive: true,
				coldArchiveAfterDays: 30,
				retainNewestGlobal: 0,
				retainNewestPerCwd: 0,
			},
		});
		const dryCheck = openTestDatabase(statsDbPath);
		for (const table of tables) {
			const row = dryCheck.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number };
			expect(row.count).toBe(3);
		}
		dryCheck.close();
		expect(dryRun.archive?.statsRowsDeleted).toBe(0);

		const result = await runGcCommand({
			flags: {
				agentDir: root,
				archive: true,
				coldArchiveAfterDays: 30,
				retainNewestGlobal: 0,
				retainNewestPerCwd: 0,
				apply: true,
			},
		});

		const check = openTestDatabase(statsDbPath);
		const remaining = Object.fromEntries(
			tables.map(table => [
				table,
				(check.prepare(`SELECT session_file FROM ${table}`).all() as Array<{ session_file: string }>).map(
					row => row.session_file,
				),
			]),
		);
		check.close();

		expect(result.archive?.statsRowsDeleted).toBe(8);
		expect(remaining).toEqual(Object.fromEntries(tables.map(table => [table, [keepSession]])));
	});

	test("transfers shared stats among retained branches while pruning archived lineage members", async () => {
		const sessionsDir = path.join(getSessionsDir(root), "project");
		await fs.mkdir(sessionsDir, { recursive: true });
		const parent = path.join(sessionsDir, "20260626_parent-session.jsonl");
		const child = path.join(sessionsDir, "20260726_child-session.jsonl");
		const sibling = path.join(sessionsDir, "20260725_sibling-session.jsonl");
		const timestamp = "2026-06-26T12:00:00.000Z";
		const timestampMs = Date.parse(timestamp);
		const collisionTimestamp = "2026-06-27T12:00:00.000Z";
		const sharedUser = {
			type: "message",
			id: "shared-user",
			parentId: null,
			timestamp,
			message: { role: "user", content: "shared" },
		};
		const sharedAssistant = {
			type: "message",
			id: "shared-assistant",
			parentId: "shared-user",
			timestamp,
			message: {
				role: "assistant",
				model: "test-model",
				provider: "test-provider",
				content: [{ type: "toolCall", id: "shared-tool", name: "read" }],
			},
		};
		const parentOnlyUser = {
			type: "message",
			id: "parent-only-user",
			parentId: "shared-assistant",
			timestamp,
			message: { role: "user", content: "abandoned branch" },
		};
		const parentOnlyAssistant = {
			type: "message",
			id: "parent-only-assistant",
			parentId: "parent-only-user",
			timestamp,
			message: { role: "assistant", content: [] },
		};
		const archivedCollisionUser = {
			type: "message",
			id: "collision-user",
			parentId: "parent-only-assistant",
			timestamp,
			message: { role: "user", content: "archived collision" },
		};
		const archivedCollisionAssistant = {
			type: "message",
			id: "collision-assistant",
			parentId: "collision-user",
			timestamp,
			message: {
				role: "assistant",
				model: "test-model",
				provider: "test-provider",
				content: [{ type: "toolCall", id: "collision-tool", name: "read" }],
			},
		};
		const retainedCollisionUser = {
			...archivedCollisionUser,
			timestamp: collisionTimestamp,
			message: { role: "user", content: "different retained entry" },
		};
		const retainedCollisionAssistant = {
			...archivedCollisionAssistant,
			timestamp: collisionTimestamp,
		};
		const terminalAssistant = {
			type: "message",
			id: "terminal-assistant",
			parentId: null,
			timestamp,
			message: { role: "assistant", content: [] },
		};
		await Bun.write(
			parent,
			[
				JSON.stringify({
					type: "session",
					version: 3,
					id: "parent-session",
					timestamp,
					cwd: "/tmp",
				}),
				sharedUser,
				sharedAssistant,
				parentOnlyUser,
				parentOnlyAssistant,
				archivedCollisionUser,
				archivedCollisionAssistant,
				terminalAssistant,
				"",
			]
				.map(entry => (typeof entry === "string" ? entry : JSON.stringify(entry)))
				.join("\n"),
		);
		await agePath(parent, 90);
		await Bun.write(
			child,
			[
				JSON.stringify({
					type: "session",
					version: 3,
					id: "child-session",
					timestamp,
					cwd: "/tmp",
					parentSession: parent,
				}),
				JSON.stringify(sharedUser),
				JSON.stringify(sharedAssistant),
				JSON.stringify(retainedCollisionUser),
				JSON.stringify(retainedCollisionAssistant),
				JSON.stringify(terminalAssistant),
				"",
			].join("\n"),
		);
		await Bun.write(
			sibling,
			[
				JSON.stringify({
					type: "session",
					version: 3,
					id: "sibling-session",
					timestamp,
					cwd: "/tmp",
					parentSession: parent,
				}),
				JSON.stringify(sharedUser),
				JSON.stringify(sharedAssistant),
				JSON.stringify(terminalAssistant),
				"",
			].join("\n"),
		);
		await agePath(sibling, 1);
		const siblingStat = await fs.stat(sibling);
		const childStat = await fs.stat(child);

		const statsDbPath = path.join(root, "stats.db");
		const db = openTestDatabase(statsDbPath);
		db.run(
			"CREATE TABLE messages (session_file TEXT NOT NULL, entry_id TEXT NOT NULL, timestamp INTEGER NOT NULL, UNIQUE(session_file, entry_id))",
		);
		db.run(
			"CREATE TABLE user_messages (session_file TEXT NOT NULL, entry_id TEXT NOT NULL, timestamp INTEGER NOT NULL, UNIQUE(session_file, entry_id))",
		);
		db.run(
			"CREATE TABLE tool_calls (session_file TEXT NOT NULL, entry_id TEXT NOT NULL, timestamp INTEGER NOT NULL, tool_call_id TEXT NOT NULL, UNIQUE(session_file, tool_call_id))",
		);
		db.run(
			"CREATE TABLE file_offsets (session_file TEXT PRIMARY KEY, offset INTEGER NOT NULL, last_modified INTEGER NOT NULL)",
		);
		for (const [table, sharedId, parentOnlyId] of [
			["messages", "shared-assistant", "parent-only-assistant"],
			["user_messages", "shared-user", "parent-only-user"],
		] as const) {
			const insert = db.prepare(`INSERT INTO ${table} (session_file, entry_id, timestamp) VALUES (?, ?, ?)`);
			insert.run(parent, sharedId, timestampMs);
			insert.run(parent, parentOnlyId, timestampMs);
			insert.run(parent, table === "messages" ? "collision-assistant" : "collision-user", timestampMs);
		}
		const insertToolCall = db.prepare(
			"INSERT INTO tool_calls (session_file, entry_id, timestamp, tool_call_id) VALUES (?, ?, ?, ?)",
		);
		insertToolCall.run(parent, "shared-assistant", timestampMs, "shared-tool");
		insertToolCall.run(parent, "parent-only-assistant", timestampMs, "parent-only-tool");
		insertToolCall.run(parent, "collision-assistant", timestampMs, "collision-tool");
		db.prepare("INSERT INTO file_offsets (session_file, offset, last_modified) VALUES (?, ?, ?)").run(parent, 444, 1);
		const insertOffset = db.prepare(
			"INSERT INTO file_offsets (session_file, offset, last_modified) VALUES (?, ?, ?)",
		);
		insertOffset.run(child, childStat.size, childStat.mtimeMs);
		insertOffset.run(sibling, siblingStat.size, siblingStat.mtimeMs);
		db.close();

		const result = await runGcCommand({
			flags: {
				agentDir: root,
				archive: true,
				coldArchiveAfterDays: 30,
				retainNewestGlobal: 0,
				retainNewestPerCwd: 0,
				apply: true,
			},
		});

		const check = openTestDatabase(statsDbPath);
		const messages = check.prepare("SELECT session_file, entry_id FROM messages").all();
		const userMessages = check.prepare("SELECT session_file, entry_id FROM user_messages").all();
		const toolCalls = check.prepare("SELECT session_file, entry_id, tool_call_id FROM tool_calls").all();
		const offsets = check
			.prepare("SELECT session_file, offset, last_modified FROM file_offsets ORDER BY session_file")
			.all();
		check.close();

		expect(result.archive?.archived).toBe(1);
		expect(result.archive?.statsRowsDeleted).toBe(7);
		expect(result.archive?.errors).toEqual([]);
		expect(messages).toEqual([{ session_file: child, entry_id: "shared-assistant" }]);
		expect(userMessages).toEqual([{ session_file: child, entry_id: "shared-user" }]);
		expect(toolCalls).toEqual([{ session_file: child, entry_id: "shared-assistant", tool_call_id: "shared-tool" }]);
		expect(offsets).toEqual([
			{ session_file: sibling, offset: siblingStat.size, last_modified: siblingStat.mtimeMs },
			{ session_file: child, offset: childStat.size, last_modified: childStat.mtimeMs },
		]);

		await agePath(child, 90);
		const second = await runGcCommand({
			flags: {
				agentDir: root,
				archive: true,
				coldArchiveAfterDays: 30,
				retainNewestGlobal: 0,
				retainNewestPerCwd: 0,
				apply: true,
			},
		});
		const secondCheck = openTestDatabase(statsDbPath);
		const secondMessages = secondCheck.prepare("SELECT session_file, entry_id FROM messages").all();
		const secondUserMessages = secondCheck.prepare("SELECT session_file, entry_id FROM user_messages").all();
		const secondToolCalls = secondCheck.prepare("SELECT session_file, entry_id, tool_call_id FROM tool_calls").all();
		const secondOffsets = secondCheck.prepare("SELECT session_file, offset, last_modified FROM file_offsets").all();
		secondCheck.close();

		expect(second.archive?.archived).toBe(1);
		expect(second.archive?.statsRowsDeleted).toBe(1);
		expect(second.archive?.errors).toEqual([]);
		expect(secondMessages).toEqual([{ session_file: sibling, entry_id: "shared-assistant" }]);
		expect(secondUserMessages).toEqual([{ session_file: sibling, entry_id: "shared-user" }]);
		expect(secondToolCalls).toEqual([
			{ session_file: sibling, entry_id: "shared-assistant", tool_call_id: "shared-tool" },
		]);
		expect(secondOffsets).toEqual([
			{ session_file: sibling, offset: siblingStat.size, last_modified: siblingStat.mtimeMs },
		]);
	});

	test("scopes incompatible retained-entry deletion decisions to each cleanup plan", async () => {
		const sessionsDir = path.join(getSessionsDir(root), "project");
		await fs.mkdir(sessionsDir, { recursive: true });
		const parent = path.join(sessionsDir, "20260626_partial-parent.jsonl");
		const child = path.join(sessionsDir, "20260726_partial-child.jsonl");
		const timestamp = "2026-06-26T12:00:00.000Z";
		const sharedAssistant = {
			type: "message",
			id: "shared-assistant",
			parentId: null,
			timestamp,
			message: { role: "assistant", content: [] },
		};
		await Bun.write(
			parent,
			[
				JSON.stringify({ type: "session", version: 3, id: "partial-parent", timestamp, cwd: "/tmp" }),
				JSON.stringify(sharedAssistant),
				"",
			].join("\n"),
		);
		await agePath(parent, 90);
		await Bun.write(
			child,
			[
				JSON.stringify({
					type: "session",
					version: 3,
					id: "partial-child",
					timestamp,
					cwd: "/tmp",
					parentSession: parent,
				}),
				JSON.stringify(sharedAssistant),
				"",
			].join("\n"),
		);
		const unrelated = await writeSession(root, "project", "partial-unrelated", "complete", {
			ageDays: 90,
			filename: "20260625_partial-unrelated",
		});

		const statsDbPath = path.join(root, "stats.db");
		const db = openTestDatabase(statsDbPath);
		db.run(
			"CREATE TABLE messages (session_file TEXT NOT NULL, entry_id TEXT NOT NULL, timestamp INTEGER NOT NULL, UNIQUE(session_file, entry_id))",
		);
		db.run("CREATE TABLE user_messages (session_file TEXT NOT NULL)");
		db.run(
			"CREATE TABLE file_offsets (session_file TEXT PRIMARY KEY, offset INTEGER NOT NULL, last_modified INTEGER NOT NULL)",
		);
		db.prepare("INSERT INTO messages (session_file, entry_id, timestamp) VALUES (?, ?, ?)").run(
			parent,
			"shared-assistant",
			Date.parse(timestamp),
		);
		db.prepare("INSERT INTO user_messages (session_file) VALUES (?)").run(parent);
		db.prepare("INSERT INTO user_messages (session_file) VALUES (?)").run(unrelated);
		db.prepare("INSERT INTO file_offsets (session_file, offset, last_modified) VALUES (?, ?, ?)").run(parent, 10, 1);
		db.close();

		const result = await runGcCommand({
			flags: {
				agentDir: root,
				archive: true,
				coldArchiveAfterDays: 30,
				retainNewestGlobal: 0,
				retainNewestPerCwd: 0,
				apply: true,
			},
		});
		const check = openTestDatabase(statsDbPath);
		const messages = check.prepare("SELECT session_file, entry_id FROM messages").all();
		const legacyRows = check.prepare("SELECT session_file FROM user_messages").all();
		const offsets = check.prepare("SELECT session_file FROM file_offsets").all();
		check.close();

		expect(result.archive?.archived).toBe(2);
		expect(result.archive?.statsRowsDeleted).toBe(2);
		expect(result.archive?.errors).toEqual([]);
		expect(messages).toEqual([{ session_file: child, entry_id: "shared-assistant" }]);
		expect(legacyRows).toEqual([{ session_file: parent }]);
		expect(offsets).toEqual([]);
	});

	test("prunes stats still owned by a session's paths from before it moved", async () => {
		const original = await writeSession(root, "before-move", "moved-session", "complete", {
			filename: "20260626_moved-session",
		});
		const moved = path.join(getSessionsDir(root), "after-move", path.basename(original));
		await fs.mkdir(path.dirname(moved), { recursive: true });
		await fs.rename(original, moved);
		await agePath(moved, 90);
		const historicalNested = path.join(original.slice(0, -".jsonl".length), "nested.jsonl");

		const statsDbPath = path.join(root, "stats.db");
		const tables = ["messages", "user_messages", "tool_calls", "file_offsets"] as const;
		const db = openTestDatabase(statsDbPath);
		for (const table of tables) {
			db.run(`CREATE TABLE ${table} (session_file TEXT NOT NULL)`);
			const insert = db.prepare(`INSERT INTO ${table} (session_file) VALUES (?)`);
			insert.run(original);
			insert.run(historicalNested);
		}
		db.prepare("INSERT INTO file_offsets (session_file) VALUES (?)").run(moved);
		db.close();

		const result = await runGcCommand({
			flags: {
				agentDir: root,
				archive: true,
				coldArchiveAfterDays: 30,
				retainNewestGlobal: 0,
				retainNewestPerCwd: 0,
				apply: true,
			},
		});

		const check = openTestDatabase(statsDbPath);
		const remaining = Object.fromEntries(
			tables.map(table => [
				table,
				(check.prepare(`SELECT session_file FROM ${table}`).all() as Array<{ session_file: string }>).map(
					row => row.session_file,
				),
			]),
		);
		check.close();

		expect(result.archive?.archived).toBe(1);
		expect(result.archive?.statsRowsDeleted).toBe(9);
		expect(result.archive?.errors).toEqual([]);
		expect(remaining).toEqual(Object.fromEntries(tables.map(table => [table, []])));
	});

	test("uses persisted move history to prune custom names without claiming identity collisions", async () => {
		const timestamp = "2026-06-26T12:00:00.000Z";
		const timestampMs = Date.parse(timestamp);
		const original = await writeSession(root, "before-move", "custom-session-id", "complete", {
			filename: "custom-name",
		});
		const sharedAssistant = {
			type: "message",
			id: "custom-entry",
			parentId: null,
			timestamp,
			message: { role: "assistant", content: [] },
		};
		await Bun.write(
			original,
			[
				JSON.stringify({
					type: "session",
					version: 3,
					id: "custom-session-id",
					timestamp,
					cwd: "/tmp",
					previousSessionFiles: [original],
				}),
				JSON.stringify(sharedAssistant),
				"",
			].join("\n"),
		);
		const moved = path.join(getSessionsDir(root), "after-move", path.basename(original));
		await fs.mkdir(path.dirname(moved), { recursive: true });
		await fs.rename(original, moved);
		await agePath(moved, 90);
		const historicalNested = path.join(original.slice(0, -".jsonl".length), "nested.jsonl");
		const unrelated = path.join(getSessionsDir(root), "unrelated", path.basename(original));

		const statsDbPath = path.join(root, "stats.db");
		const db = openTestDatabase(statsDbPath);
		db.run(
			"CREATE TABLE messages (session_file TEXT NOT NULL, entry_id TEXT NOT NULL, timestamp INTEGER NOT NULL, UNIQUE(session_file, entry_id))",
		);
		db.run(
			"CREATE TABLE file_offsets (session_file TEXT PRIMARY KEY, offset INTEGER NOT NULL, last_modified INTEGER NOT NULL)",
		);
		const insertMessage = db.prepare("INSERT INTO messages (session_file, entry_id, timestamp) VALUES (?, ?, ?)");
		insertMessage.run(original, sharedAssistant.id, timestampMs);
		insertMessage.run(historicalNested, "nested-entry", timestampMs);
		insertMessage.run(unrelated, sharedAssistant.id, timestampMs);
		const insertOffset = db.prepare(
			"INSERT INTO file_offsets (session_file, offset, last_modified) VALUES (?, ?, ?)",
		);
		insertOffset.run(original, 1, 1);
		insertOffset.run(moved, 2, 2);
		db.close();

		const result = await runGcCommand({
			flags: {
				agentDir: root,
				archive: true,
				coldArchiveAfterDays: 30,
				retainNewestGlobal: 0,
				retainNewestPerCwd: 0,
				apply: true,
			},
		});
		const check = openTestDatabase(statsDbPath);
		const messages = check.prepare("SELECT session_file, entry_id FROM messages").all();
		const offsets = check.prepare("SELECT session_file FROM file_offsets").all();
		check.close();

		expect(result.archive?.archived).toBe(1);
		expect(result.archive?.statsRowsDeleted).toBe(4);
		expect(result.archive?.errors).toEqual([]);
		expect(messages).toEqual([{ session_file: unrelated, entry_id: sharedAssistant.id }]);
		expect(offsets).toEqual([]);
	});

	test("preserves a historical path claimed by multiple archived sessions", async () => {
		const timestamp = "2026-06-26T12:00:00.000Z";
		const previousSessionFile = path.join(getSessionsDir(root), "before-move", "custom-name.jsonl");
		for (const [project, id] of [
			["archive-one", "session-one"],
			["archive-two", "session-two"],
		] as const) {
			const current = path.join(getSessionsDir(root), project, "custom-name.jsonl");
			await fs.mkdir(path.dirname(current), { recursive: true });
			await Bun.write(
				current,
				[
					JSON.stringify({
						type: "session",
						version: 3,
						id,
						timestamp,
						cwd: "/tmp",
						previousSessionFiles: [previousSessionFile],
					}),
					JSON.stringify({ type: "message", message: { role: "assistant", content: [] } }),
					"",
				].join("\n"),
			);
			await agePath(current, 90);
		}

		const statsDbPath = path.join(root, "stats.db");
		const db = openTestDatabase(statsDbPath);
		db.run("CREATE TABLE messages (session_file TEXT NOT NULL)");
		db.prepare("INSERT INTO messages (session_file) VALUES (?)").run(previousSessionFile);
		db.close();

		const result = await runGcCommand({
			flags: {
				agentDir: root,
				archive: true,
				coldArchiveAfterDays: 30,
				retainNewestGlobal: 0,
				retainNewestPerCwd: 0,
				apply: true,
			},
		});
		const check = openTestDatabase(statsDbPath);
		const rows = check.prepare("SELECT session_file FROM messages").all();
		check.close();

		expect(result.archive?.archived).toBe(2);
		expect(result.archive?.statsRowsDeleted).toBe(0);
		expect(result.archive?.errors).toEqual([]);
		expect(rows).toEqual([{ session_file: previousSessionFile }]);
	});

	test("does not claim an unrelated historical path by basename alone", async () => {
		const session = await writeSession(root, "project", "actual-session-id", "complete", {
			ageDays: 90,
			filename: "custom-name",
		});
		const unrelated = path.join(root, "unrelated", path.basename(session));
		const statsDbPath = path.join(root, "stats.db");
		const db = openTestDatabase(statsDbPath);
		db.run("CREATE TABLE messages (session_file TEXT NOT NULL)");
		const insert = db.prepare("INSERT INTO messages (session_file) VALUES (?)");
		insert.run(session);
		insert.run(unrelated);
		db.close();

		const result = await runGcCommand({
			flags: {
				agentDir: root,
				archive: true,
				coldArchiveAfterDays: 30,
				retainNewestGlobal: 0,
				retainNewestPerCwd: 0,
				apply: true,
			},
		});
		const check = openTestDatabase(statsDbPath);
		const rows = check.prepare("SELECT session_file FROM messages").all();
		check.close();

		expect(result.archive?.archived).toBe(1);
		expect(result.archive?.statsRowsDeleted).toBe(1);
		expect(result.archive?.errors).toEqual([]);
		expect(rows).toEqual([{ session_file: unrelated }]);
	});

	test("continues stats cleanup past a corrupt historical archive", async () => {
		const session = await writeSession(root, "project", "archive-me", "complete", { ageDays: 90 });
		const corruptArchive = path.join(root, "archive", "sessions", "older", "corrupt.jsonl.gz");
		await fs.mkdir(path.dirname(corruptArchive), { recursive: true });
		await Bun.write(corruptArchive, "not gzip");
		const statsDbPath = path.join(root, "stats.db");
		const db = openTestDatabase(statsDbPath);
		db.run("CREATE TABLE messages (session_file TEXT NOT NULL)");
		db.prepare("INSERT INTO messages (session_file) VALUES (?)").run(session);
		db.close();

		const result = await runGcCommand({
			flags: {
				agentDir: root,
				archive: true,
				coldArchiveAfterDays: 30,
				retainNewestGlobal: 0,
				retainNewestPerCwd: 0,
				apply: true,
			},
		});
		const check = openTestDatabase(statsDbPath);
		const rows = check.prepare("SELECT session_file FROM messages").all();
		check.close();

		expect(result.archive?.archived).toBe(1);
		expect(result.archive?.statsRowsDeleted).toBe(1);
		expect(result.archive?.errors.some(error => error.startsWith(`stats cleanup scan ${corruptArchive}: `))).toBe(
			true,
		);
		expect(rows).toEqual([]);
	});

	test("preserves shared stats through an unreadable intermediate archive", async () => {
		const sessionsDir = path.join(getSessionsDir(root), "project");
		const archiveDir = path.join(root, "archive", "sessions", "project");
		await fs.mkdir(sessionsDir, { recursive: true });
		await fs.mkdir(archiveDir, { recursive: true });
		const ancestorPath = path.join(sessionsDir, "20260625_ancestor.jsonl");
		const intermediatePath = path.join(sessionsDir, "20260626_intermediate.jsonl");
		const retainedPath = path.join(sessionsDir, "20260726_retained.jsonl");
		const ancestorArchive = path.join(archiveDir, `${path.basename(ancestorPath)}.gz`);
		const corruptArchive = path.join(archiveDir, `${path.basename(intermediatePath)}.gz`);
		const timestamp = "2026-06-25T12:00:00.000Z";
		const timestampMs = Date.parse(timestamp);
		const sharedAssistant = {
			type: "message",
			id: "shared-assistant",
			parentId: null,
			timestamp,
			message: { role: "assistant", content: [] },
		};
		await Bun.write(
			ancestorArchive,
			gzipSync(
				[
					JSON.stringify({ type: "session", version: 3, id: "ancestor", timestamp, cwd: "/tmp" }),
					JSON.stringify(sharedAssistant),
					"",
				].join("\n"),
			),
		);
		await Bun.write(corruptArchive, "not gzip");
		await Bun.write(
			retainedPath,
			[
				JSON.stringify({
					type: "session",
					version: 3,
					id: "retained",
					timestamp,
					cwd: "/tmp",
					parentSession: intermediatePath,
				}),
				JSON.stringify(sharedAssistant),
				"",
			].join("\n"),
		);
		const retainedStat = await fs.stat(retainedPath);

		const statsDbPath = path.join(root, "stats.db");
		const db = openTestDatabase(statsDbPath);
		db.run(
			"CREATE TABLE messages (session_file TEXT NOT NULL, entry_id TEXT NOT NULL, timestamp INTEGER NOT NULL, UNIQUE(session_file, entry_id))",
		);
		db.run(
			"CREATE TABLE file_offsets (session_file TEXT PRIMARY KEY, offset INTEGER NOT NULL, last_modified INTEGER NOT NULL)",
		);
		db.prepare("INSERT INTO messages (session_file, entry_id, timestamp) VALUES (?, ?, ?)").run(
			ancestorPath,
			sharedAssistant.id,
			timestampMs,
		);
		const insertOffset = db.prepare(
			"INSERT INTO file_offsets (session_file, offset, last_modified) VALUES (?, ?, ?)",
		);
		insertOffset.run(ancestorPath, 1, 1);
		insertOffset.run(retainedPath, retainedStat.size, retainedStat.mtimeMs);
		db.close();

		const first = await runGcCommand({
			flags: {
				agentDir: root,
				archive: true,
				coldArchiveAfterDays: 30,
				retainNewestGlobal: 0,
				retainNewestPerCwd: 0,
				apply: true,
			},
		});
		const firstCheck = openTestDatabase(statsDbPath);
		const firstMessages = firstCheck.prepare("SELECT session_file, entry_id FROM messages").all();
		const firstOffsets = firstCheck
			.prepare("SELECT session_file, offset, last_modified FROM file_offsets ORDER BY session_file")
			.all();
		firstCheck.close();

		expect(first.archive?.archived).toBe(0);
		expect(first.archive?.statsRowsDeleted).toBe(0);
		expect(first.archive?.errors.some(error => error.startsWith(`stats cleanup scan ${corruptArchive}: `))).toBe(
			true,
		);
		expect(firstMessages).toEqual([{ session_file: ancestorPath, entry_id: sharedAssistant.id }]);
		expect(firstOffsets).toEqual([
			{ session_file: ancestorPath, offset: 1, last_modified: 1 },
			{ session_file: retainedPath, offset: retainedStat.size, last_modified: retainedStat.mtimeMs },
		]);

		await Bun.write(
			corruptArchive,
			gzipSync(
				[
					JSON.stringify({
						type: "session",
						version: 3,
						id: "intermediate",
						timestamp,
						cwd: "/tmp",
						parentSession: ancestorPath,
					}),
					JSON.stringify(sharedAssistant),
					"",
				].join("\n"),
			),
		);
		const second = await runGcCommand({
			flags: {
				agentDir: root,
				archive: true,
				coldArchiveAfterDays: 30,
				retainNewestGlobal: 0,
				retainNewestPerCwd: 0,
				apply: true,
			},
		});
		const secondCheck = openTestDatabase(statsDbPath);
		const secondMessages = secondCheck.prepare("SELECT session_file, entry_id FROM messages").all();
		const secondOffsets = secondCheck.prepare("SELECT session_file, offset, last_modified FROM file_offsets").all();
		secondCheck.close();

		expect(second.archive?.archived).toBe(0);
		expect(second.archive?.statsRowsDeleted).toBe(1);
		expect(second.archive?.errors).toEqual([]);
		expect(secondMessages).toEqual([{ session_file: retainedPath, entry_id: sharedAssistant.id }]);
		expect(secondOffsets).toEqual([
			{ session_file: retainedPath, offset: retainedStat.size, last_modified: retainedStat.mtimeMs },
		]);
	});

	test("transfers shared tool calls with empty ids before pruning archived ownership", async () => {
		const sessionsDir = path.join(getSessionsDir(root), "project");
		const archiveDir = path.join(root, "archive", "sessions", "project");
		await fs.mkdir(sessionsDir, { recursive: true });
		await fs.mkdir(archiveDir, { recursive: true });
		const parentPath = path.join(sessionsDir, "20260625_parent.jsonl");
		const childPath = path.join(sessionsDir, "20260726_child.jsonl");
		const parentArchive = path.join(archiveDir, `${path.basename(parentPath)}.gz`);
		const timestamp = "2026-06-25T12:00:00.000Z";
		const timestampMs = Date.parse(timestamp);
		const assistant = {
			type: "message",
			id: "assistant",
			parentId: null,
			timestamp,
			message: {
				role: "assistant",
				content: [{ type: "toolCall", id: "", name: "read" }],
			},
		};
		await Bun.write(
			parentArchive,
			gzipSync(
				[
					JSON.stringify({ type: "session", version: 3, id: "parent", timestamp, cwd: "/tmp" }),
					JSON.stringify(assistant),
					"",
				].join("\n"),
			),
		);
		await Bun.write(
			childPath,
			[
				JSON.stringify({
					type: "session",
					version: 3,
					id: "child",
					timestamp,
					cwd: "/tmp",
					parentSession: parentPath,
				}),
				JSON.stringify(assistant),
				"",
			].join("\n"),
		);
		const childStat = await fs.stat(childPath);

		const statsDbPath = path.join(root, "stats.db");
		const db = openTestDatabase(statsDbPath);
		db.run(
			"CREATE TABLE tool_calls (session_file TEXT NOT NULL, entry_id TEXT NOT NULL, timestamp INTEGER NOT NULL, tool_call_id TEXT NOT NULL, UNIQUE(session_file, tool_call_id))",
		);
		db.run(
			"CREATE TABLE file_offsets (session_file TEXT PRIMARY KEY, offset INTEGER NOT NULL, last_modified INTEGER NOT NULL)",
		);
		db.prepare("INSERT INTO tool_calls (session_file, entry_id, timestamp, tool_call_id) VALUES (?, ?, ?, ?)").run(
			parentPath,
			assistant.id,
			timestampMs,
			"",
		);
		const insertOffset = db.prepare(
			"INSERT INTO file_offsets (session_file, offset, last_modified) VALUES (?, ?, ?)",
		);
		insertOffset.run(parentPath, 1, 1);
		insertOffset.run(childPath, childStat.size, childStat.mtimeMs);
		db.close();

		const result = await runGcCommand({
			flags: {
				agentDir: root,
				archive: true,
				coldArchiveAfterDays: 30,
				retainNewestGlobal: 0,
				retainNewestPerCwd: 0,
				apply: true,
			},
		});
		const check = openTestDatabase(statsDbPath);
		const toolCalls = check.prepare("SELECT session_file, entry_id, tool_call_id FROM tool_calls").all();
		const offsets = check.prepare("SELECT session_file, offset, last_modified FROM file_offsets").all();
		check.close();

		expect(result.archive?.archived).toBe(0);
		expect(result.archive?.statsRowsDeleted).toBe(1);
		expect(result.archive?.errors).toEqual([]);
		expect(toolCalls).toEqual([{ session_file: childPath, entry_id: assistant.id, tool_call_id: "" }]);
		expect(offsets).toEqual([{ session_file: childPath, offset: childStat.size, last_modified: childStat.mtimeMs }]);
	});

	test("skips decompressible historical archives without a valid session header", async () => {
		const archive = path.join(root, "archive", "sessions", "older", "headerless-session.jsonl.gz");
		await fs.mkdir(path.dirname(archive), { recursive: true });
		await Bun.write(
			archive,
			gzipSync(`${JSON.stringify({ type: "message", message: { role: "assistant", content: [] } })}\n`),
		);
		const historicalStatsPath = path.join(root, "unrelated", "headerless-session.jsonl");
		const statsDbPath = path.join(root, "stats.db");
		const stats = openTestDatabase(statsDbPath);
		stats.run("CREATE TABLE messages (session_file TEXT NOT NULL)");
		stats.prepare("INSERT INTO messages (session_file) VALUES (?)").run(historicalStatsPath);
		stats.close();
		const historyDbPath = getHistoryDbPath(root);
		const history = openTestDatabase(historyDbPath);
		history.run("CREATE TABLE history (id INTEGER PRIMARY KEY, prompt TEXT NOT NULL, session_id TEXT)");
		history.run("INSERT INTO history (prompt, session_id) VALUES ('keep me', 'headerless-session')");
		history.close();

		const result = await runGcCommand({
			flags: {
				agentDir: root,
				archive: true,
				coldArchiveAfterDays: 30,
				retainNewestGlobal: 0,
				retainNewestPerCwd: 0,
				apply: true,
			},
		});
		const statsCheck = openTestDatabase(statsDbPath);
		const statsRows = statsCheck.prepare("SELECT session_file FROM messages").all();
		statsCheck.close();
		const historyCheck = openTestDatabase(historyDbPath);
		const historyRows = historyCheck.prepare("SELECT session_id FROM history").all();
		historyCheck.close();

		expect(result.archive?.statsRowsDeleted).toBe(0);
		expect(result.archive?.historyRowsDeleted).toBe(0);
		expect(result.archive?.errors).toContain(
			`stats cleanup scan ${archive}: archive is missing a valid session header`,
		);
		expect(statsRows).toEqual([{ session_file: historicalStatsPath }]);
		expect(historyRows).toEqual([{ session_id: "headerless-session" }]);
	});

	test("waits for the shared stats lock before archive reconciliation", async () => {
		const session = await writeSession(root, "project", "archive-me", "complete", { ageDays: 90 });
		const statsDbPath = path.join(root, "stats.db");
		const db = openTestDatabase(statsDbPath);
		db.run("CREATE TABLE messages (session_file TEXT NOT NULL)");
		db.prepare("INSERT INTO messages (session_file) VALUES (?)").run(session);
		db.close();
		const sessionMoved = (async () => {
			for await (const event of fs.watch(path.dirname(session))) {
				if (event.filename === path.basename(session)) return true;
			}
			return false;
		})();

		let gcPromise: Promise<GcResult> | undefined;
		let archivedWhileLocked = false;
		let rowsWhileLocked: unknown[] = [];
		await withStatsSyncLock(statsDbPath, async () => {
			gcPromise = runGcCommand({
				flags: {
					agentDir: root,
					archive: true,
					coldArchiveAfterDays: 30,
					retainNewestGlobal: 0,
					retainNewestPerCwd: 0,
					apply: true,
				},
			});
			archivedWhileLocked = await sessionMoved;
			const lockedCheck = openTestDatabase(statsDbPath);
			rowsWhileLocked = lockedCheck.prepare("SELECT session_file FROM messages").all();
			lockedCheck.close();
		});
		if (!gcPromise) throw new Error("GC did not start");
		const result = await gcPromise;
		const check = openTestDatabase(statsDbPath);
		const rows = check.prepare("SELECT session_file FROM messages").all();
		check.close();

		expect(archivedWhileLocked).toBe(true);
		expect(rowsWhileLocked).toEqual([{ session_file: session }]);
		expect(result.archive?.statsRowsDeleted).toBe(1);
		expect(rows).toEqual([]);
	});

	test("reports stats cleanup failures and retries rows for already archived sessions", async () => {
		const session = await writeSession(root, "project", "archive-me", "complete", {
			ageDays: 90,
			filename: "20260626_archive-me",
		});
		const statsDbPath = path.join(root, "stats.db");
		await Bun.write(statsDbPath, "not sqlite");

		const first = await runGcCommand({
			flags: {
				agentDir: root,
				archive: true,
				coldArchiveAfterDays: 30,
				retainNewestGlobal: 0,
				retainNewestPerCwd: 0,
				apply: true,
			},
		});

		expect(first.archive?.archived).toBe(1);
		expect(first.archive?.errors.some(error => error.startsWith("stats cleanup: "))).toBe(true);

		await fs.rm(statsDbPath, { force: true });
		const db = openTestDatabase(statsDbPath);
		db.run("CREATE TABLE messages (session_file TEXT NOT NULL)");
		db.prepare("INSERT INTO messages (session_file) VALUES (?)").run(session);
		db.close();

		const second = await runGcCommand({
			flags: {
				agentDir: root,
				archive: true,
				coldArchiveAfterDays: 30,
				retainNewestGlobal: 0,
				retainNewestPerCwd: 0,
				apply: true,
			},
		});
		const check = openTestDatabase(statsDbPath);
		const rows = check.prepare("SELECT session_file FROM messages").all();
		check.close();

		expect(second.archive?.archived).toBe(0);
		expect(second.archive?.statsRowsDeleted).toBe(1);
		expect(second.archive?.errors).toEqual([]);
		expect(rows).toEqual([]);
	});

	test("reports history cleanup failures and retries rows for already archived sessions", async () => {
		await writeSession(root, "project", "archive-me", "complete", {
			ageDays: 90,
			filename: "20260626_archive-me",
		});
		const dbPath = getHistoryDbPath(root);
		await fs.mkdir(path.dirname(dbPath), { recursive: true });
		await Bun.write(dbPath, "not sqlite");

		const first = await runGcCommand({
			flags: {
				agentDir: root,
				archive: true,
				coldArchiveAfterDays: 30,
				retainNewestGlobal: 0,
				retainNewestPerCwd: 0,
				apply: true,
			},
		});
		const archived = path.join(root, "archive", "sessions", "project", "20260626_archive-me.jsonl.gz");

		expect(first.archive?.archived).toBe(1);
		expect(first.archive?.errors.some(error => error.startsWith("history cleanup: "))).toBe(true);
		expect(await Bun.file(archived).exists()).toBe(true);

		await fs.rm(dbPath, { force: true });
		const db = openTestDatabase(dbPath);
		db.run("CREATE TABLE history (id INTEGER PRIMARY KEY AUTOINCREMENT, prompt TEXT NOT NULL, session_id TEXT)");
		db.run("INSERT INTO history (prompt, session_id) VALUES ('old prompt', 'archive-me')");
		db.close();

		const second = await runGcCommand({
			flags: {
				agentDir: root,
				archive: true,
				coldArchiveAfterDays: 30,
				retainNewestGlobal: 0,
				retainNewestPerCwd: 0,
				apply: true,
			},
		});

		const check = openTestDatabase(dbPath);
		const rows = check.prepare("SELECT session_id FROM history ORDER BY id").all();
		check.close();

		expect(second.archive?.archived).toBe(0);
		expect(second.archive?.historyRowsDeleted).toBe(1);
		expect(second.archive?.errors).toEqual([]);
		expect(rows).toEqual([]);
	});

	test("CLI returns nonzero status when apply records GC errors", async () => {
		await writeSession(root, "project", "archive-me", "complete", { ageDays: 90 });
		const dbPath = getHistoryDbPath(root);
		await fs.mkdir(path.dirname(dbPath), { recursive: true });
		await Bun.write(dbPath, "not sqlite");

		await runCli([
			"gc",
			"--agent-dir",
			root,
			"--archive",
			"--cold-archive-after-days",
			"30",
			"--retain-newest-global",
			"0",
			"--retain-newest-per-cwd",
			"0",
			"--apply",
		]);

		const stderr = stderrWrites.join("");
		expect(process.exitCode).toBe(1);
		expect(stderr).toContain("GC completed with 1 error:");
		expect(stderr).toContain("archive: history cleanup:");
	});

	test("archives sessions when legacy history has no session_id column", async () => {
		const session = await writeSession(root, "project", "legacy-history", "complete", { ageDays: 90 });
		const dbPath = getHistoryDbPath(root);
		await fs.mkdir(path.dirname(dbPath), { recursive: true });
		const db = openTestDatabase(dbPath);
		db.run("CREATE TABLE history (id INTEGER PRIMARY KEY AUTOINCREMENT, prompt TEXT NOT NULL)");
		db.run("INSERT INTO history (prompt) VALUES ('old prompt')");
		db.close();

		const result = await runGcCommand({
			flags: {
				agentDir: root,
				archive: true,
				coldArchiveAfterDays: 30,
				retainNewestGlobal: 0,
				retainNewestPerCwd: 0,
				apply: true,
			},
		});

		expect(result.archive?.archived).toBe(1);
		expect(result.archive?.historyRowsDeleted).toBe(0);
		expect(result.archive?.errors).toEqual([]);
		expect(await Bun.file(session).exists()).toBe(false);
	});

	test("does not archive fresh completed sessions that may still be live", async () => {
		const session = await writeSession(root, "project", "fresh-complete", "complete");

		const result = await runGcCommand({
			flags: {
				agentDir: root,
				archive: true,
				coldArchiveAfterDays: 0,
				retainNewestGlobal: 0,
				retainNewestPerCwd: 0,
				apply: true,
			},
		});

		expect(result.archive?.archived).toBe(0);
		expect(result.archive?.skippedActive).toBe(1);
		expect(await Bun.file(session).exists()).toBe(true);
	});

	test("dry-run does not recover orphaned session backups", async () => {
		const sessionDir = path.join(getSessionsDir(root), "project");
		await fs.mkdir(sessionDir, { recursive: true });
		const primary = path.join(sessionDir, "lost.jsonl");
		const backup = path.join(sessionDir, "lost.jsonl.1234567890.bak");
		await Bun.write(
			backup,
			`${JSON.stringify({ type: "session", version: 3, id: "lost", timestamp: "2026-01-01T00:00:00.000Z" })}\n`,
		);

		const result = await runGcCommand({ flags: { agentDir: root, archive: true } });

		expect(result.archive?.scanned).toBe(0);
		expect(await Bun.file(backup).exists()).toBe(true);
		expect(await Bun.file(primary).exists()).toBe(false);
	});

	test("sweeps blobs only after scanning references in compressed archived sessions", async () => {
		const referencedHash = hashFor("archived-reference");
		const referenced = await writeBlob(root, referencedHash, "referenced");
		await writeBlob(root, hashFor("orphan"), "orphan");
		await agePath(path.join(getBlobsDir(root), hashFor("orphan")));
		await writeSession(root, "project", "archive-me", "complete", {
			ageDays: 90,
			blobRef: `blob:sha256:${referencedHash}`,
		});

		await runGcCommand({
			flags: {
				agentDir: root,
				archive: true,
				coldArchiveAfterDays: 30,
				retainNewestGlobal: 0,
				retainNewestPerCwd: 0,
				apply: true,
			},
		});
		const result = await runGcCommand({ flags: { agentDir: root, blobs: true, apply: true } });

		expect(result.blobs?.wouldDelete).toBe(1);
		expect(await Bun.file(referenced).exists()).toBe(true);
	});
});

describe("runGcCommand lock handling", () => {
	test("refuses an active gc lock", async () => {
		const lockPath = path.join(root, "gc.lock");
		await Bun.write(lockPath, `${process.pid}\n${new Date().toISOString()}\n`);

		await expect(runGcCommand({ flags: { agentDir: root, blobs: true } })).rejects.toThrow(
			`GC already running: ${lockPath}`,
		);
		expect(await Bun.file(lockPath).exists()).toBe(true);
	});

	test("breaks stale gc locks before running", async () => {
		const lockPath = path.join(root, "gc.lock");
		await Bun.write(lockPath, "999999999\n2026-01-01T00:00:00.000Z\n");
		const blob = await writeBlob(root, hashFor("orphan"), "orphan");
		await agePath(blob);

		const result = await runGcCommand({ flags: { agentDir: root, blobs: true } });

		expect(result.blobs?.wouldDelete).toBe(1);
		expect(await Bun.file(lockPath).exists()).toBe(false);
	});

	test("does not break gc locks while stale-lock takeover is already in progress", async () => {
		const lockPath = path.join(root, "gc.lock");
		const breakerPath = `${lockPath}.break`;
		await Bun.write(lockPath, "999999999\n2026-01-01T00:00:00.000Z\n");
		await Bun.write(breakerPath, `${process.pid}\n${new Date().toISOString()}\n`);

		await expect(runGcCommand({ flags: { agentDir: root, blobs: true } })).rejects.toThrow(
			`GC already running: ${lockPath}`,
		);
		expect(await Bun.file(lockPath).exists()).toBe(true);
		expect(await Bun.file(breakerPath).exists()).toBe(true);
	});
});

describe("runGc compression, spills, zstd blob safety, and stats WAL", () => {
	test("compresses cold sessions and immutable artifacts while preserving mtime and skipping recent/active", async () => {
		const cold = await writeSession(root, "project", "cold-one", "complete", { ageDays: 20 });
		await Bun.write(cold, `${await Bun.file(cold).text()}${"padding ".repeat(800)}\n`);
		await agePath(cold, 20);
		const coldStatBefore = await fs.stat(cold);
		const coldArtifacts = cold.slice(0, -".jsonl".length);
		await fs.mkdir(coldArtifacts, { recursive: true });
		const coldLog = path.join(coldArtifacts, "0.bash.log");
		await Bun.write(coldLog, "log line\n".repeat(600));
		await agePath(coldLog, 20);

		const recent = await writeSession(root, "project", "recent-one", "complete", { ageDays: 1 });
		await Bun.write(recent, `${await Bun.file(recent).text()}${"padding ".repeat(800)}\n`);
		await agePath(recent, 1);

		const pending = await writeSession(root, "project", "pending-one", "pending", { ageDays: 20 });
		await Bun.write(pending, `${await Bun.file(pending).text()}${"padding ".repeat(800)}\n`);
		await agePath(pending, 20);

		const result = await runGc({
			agentDir: root,
			compress: true,
			compressAfterDays: 7,
			compressMinBytes: 1024,
			apply: true,
		});

		expect(result.compress?.compressedSessions).toBe(1);
		expect(result.compress?.compressedArtifacts).toBe(1);
		expect(result.compress?.savedBytes).toBeGreaterThan(0);
		expect(await Bun.file(cold).exists()).toBe(false);
		expect(await Bun.file(`${cold}.zst`).exists()).toBe(true);
		expect(await Bun.file(`${coldLog}.zst`).exists()).toBe(true);
		expect(Math.abs((await fs.stat(`${cold}.zst`)).mtimeMs - coldStatBefore.mtimeMs)).toBeLessThan(1000);
		expect(await Bun.file(recent).exists()).toBe(true);
		expect(await Bun.file(pending).exists()).toBe(true);
	});

	test("blob GC keeps blobs referenced only by .jsonl.zst sessions", async () => {
		const referencedHash = hashFor("kept-by-zstd");
		const orphanHash = hashFor("orphan-blob");
		const referencedBlob = await writeBlob(root, referencedHash, "img-data");
		const orphanBlob = await writeBlob(root, orphanHash, "orphan-data");
		await agePath(referencedBlob, 2);
		await agePath(orphanBlob, 2);

		const session = await writeSession(root, "project", "zstd-ref", "complete", {
			blobRef: `blob:sha256:${referencedHash}`,
			ageDays: 20,
		});
		await Bun.write(session, `${await Bun.file(session).text()}${"repeat ".repeat(200)}\n`);
		await agePath(session, 20);
		await compressFileToZst(session, { minBytes: 64 });

		const result = await runGc({ agentDir: root, blobs: true, apply: true });
		expect(result.blobs?.deleted).toBe(1);
		expect(await Bun.file(referencedBlob).exists()).toBe(true);
		expect(await Bun.file(orphanBlob).exists()).toBe(false);
	});

	test("spills GC removes only expired numeric tool logs and preserves .md/.jsonl/recent", async () => {
		const session = await writeSession(root, "project", "spill-host", "complete", { ageDays: 60 });
		const artDir = session.slice(0, -".jsonl".length);
		await fs.mkdir(artDir, { recursive: true });
		const oldLog = path.join(artDir, "0.bash.log");
		const oldLogZst = path.join(artDir, "1.read.log");
		const recentLog = path.join(artDir, "2.bash.log");
		const agentMd = path.join(artDir, "Reviewer.md");
		await Bun.write(oldLog, "old spill");
		await agePath(oldLog, 45);
		await Bun.write(oldLogZst, "old compressed spill\n".repeat(100));
		await agePath(oldLogZst, 45);
		await compressFileToZst(oldLogZst, { minBytes: 64 });
		await Bun.write(recentLog, "recent spill");
		await agePath(recentLog, 2);
		await Bun.write(agentMd, "important summary");
		await agePath(agentMd, 45);

		const result = await runGc({
			agentDir: root,
			spills: true,
			spillRetentionDays: 30,
			apply: true,
		});

		expect(result.spills?.deleted).toBe(2);
		expect(result.spills?.kept).toBe(1);
		expect(await Bun.file(oldLog).exists()).toBe(false);
		expect(await Bun.file(`${oldLogZst}.zst`).exists()).toBe(false);
		expect(await Bun.file(recentLog).exists()).toBe(true);
		expect(await Bun.file(agentMd).exists()).toBe(true);
	});

	test("archive handles already-compressed .jsonl.zst sessions cleanly", async () => {
		const session = await writeSession(root, "project", "cold-arch", "complete", { ageDays: 90 });
		await Bun.write(session, `${await Bun.file(session).text()}${"payload ".repeat(200)}\n`);
		await agePath(session, 90);
		await compressFileToZst(session, { minBytes: 64 });

		const result = await runGc({
			agentDir: root,
			archive: true,
			coldArchiveAfterDays: 30,
			retainNewestGlobal: 0,
			retainNewestPerCwd: 0,
			apply: true,
		});

		const archived = path.join(root, "archive", "sessions", "project", "cold-arch.jsonl.gz");
		expect(result.archive?.archived).toBe(1);
		expect(await Bun.file(`${session}.zst`).exists()).toBe(false);
		expect(await Bun.file(archived).exists()).toBe(true);
		expect(new TextDecoder().decode(gunzipSync(await Bun.file(archived).bytes()))).toContain('"cold-arch"');
	});

	test("wal GC includes stats.db and reclaims freelist pages", async () => {
		const statsDbPath = path.join(root, "stats.db");
		const db = openTestDatabase(statsDbPath);
		db.run("PRAGMA journal_mode=WAL");
		db.run("CREATE TABLE items (id INTEGER PRIMARY KEY, body TEXT)");
		const insert = db.prepare("INSERT INTO items (body) VALUES (?)");
		const big = "x".repeat(4000);
		for (let i = 0; i < 400; i += 1) insert.run(big);
		db.run("DELETE FROM items");
		db.close();

		const result = await runGc({ agentDir: root, wal: true, apply: true });
		const statsEntry = result.wal?.databases.find(entry => entry.dbPath === statsDbPath);
		expect(statsEntry?.checkpointed).toBe(true);
		expect(statsEntry?.reclaimedBytes ?? 0).toBeGreaterThan(0);
	});

	test("wal GC includes views.db when present", async () => {
		const viewsDbPath = path.join(root, "views.db");
		const db = openTestDatabase(viewsDbPath);
		db.run("PRAGMA journal_mode=WAL");
		db.run("CREATE TABLE v (id INTEGER PRIMARY KEY, payload TEXT)");
		db.run("INSERT INTO v (payload) VALUES ('hello')");
		db.close();

		const result = await runGc({ agentDir: root, wal: true, apply: true });
		const viewsEntry = result.wal?.databases.find(entry => entry.dbPath === viewsDbPath);
		expect(viewsEntry?.checkpointed).toBe(true);
		expect(viewsEntry?.walBytes).toBe(0);
	});

	test("archive transfers shared stats when retained branch is compressed as .jsonl.zst", async () => {
		const sessionsDir = path.join(getSessionsDir(root), "project");
		await fs.mkdir(sessionsDir, { recursive: true });
		const parent = path.join(sessionsDir, "20260101_parent.jsonl");
		const child = path.join(sessionsDir, "20260201_child.jsonl");
		const timestamp = "2026-01-01T12:00:00.000Z";
		const timestampMs = Date.parse(timestamp);
		const sharedUser = {
			type: "message",
			id: "shared-u1",
			parentId: null,
			timestamp,
			message: { role: "user", content: `shared ${"pad ".repeat(200)}` },
		};
		const sharedAssistant = {
			type: "message",
			id: "shared-a1",
			parentId: "shared-u1",
			timestamp,
			message: { role: "assistant", model: "m", provider: "p", content: [] },
		};
		await Bun.write(
			parent,
			`${[
				JSON.stringify({ type: "session", version: 3, id: "parent", timestamp, cwd: "/tmp" }),
				JSON.stringify(sharedUser),
				JSON.stringify(sharedAssistant),
			].join("\n")}\n`,
		);
		await Bun.write(
			child,
			`${[
				JSON.stringify({
					type: "session",
					version: 3,
					id: "child",
					parentSession: parent,
					timestamp: "2026-02-01T12:00:00.000Z",
					cwd: "/tmp",
				}),
				JSON.stringify(sharedUser),
				JSON.stringify(sharedAssistant),
			].join("\n")}\n`,
		);
		await agePath(parent, 120);
		await agePath(child, 10);
		await compressFileToZst(child, { minBytes: 64 });

		const statsDbPath = path.join(root, "stats.db");
		const db = openTestDatabase(statsDbPath);
		db.run("CREATE TABLE messages (session_file TEXT NOT NULL, entry_id TEXT NOT NULL, timestamp INTEGER NOT NULL)");
		db.run(
			"CREATE TABLE user_messages (session_file TEXT NOT NULL, entry_id TEXT NOT NULL, timestamp INTEGER NOT NULL)",
		);
		db.run(
			"CREATE TABLE tool_calls (session_file TEXT NOT NULL, entry_id TEXT NOT NULL, timestamp INTEGER NOT NULL, tool_call_id TEXT NOT NULL)",
		);
		db.run("CREATE TABLE file_offsets (session_file TEXT NOT NULL)");
		db.prepare("INSERT INTO messages (session_file, entry_id, timestamp) VALUES (?, ?, ?)").run(
			parent,
			"shared-a1",
			timestampMs,
		);
		db.prepare("INSERT INTO user_messages (session_file, entry_id, timestamp) VALUES (?, ?, ?)").run(
			parent,
			"shared-u1",
			timestampMs,
		);
		db.prepare("INSERT INTO file_offsets (session_file) VALUES (?)").run(parent);
		db.close();

		const result = await runGc({
			agentDir: root,
			archive: true,
			coldArchiveAfterDays: 30,
			retainNewestGlobal: 1,
			retainNewestPerCwd: 0,
			apply: true,
		});
		expect(result.archive?.archived).toBe(1);

		const check = openTestDatabase(statsDbPath);
		const msgOwners = (
			check.prepare("SELECT session_file FROM messages").all() as Array<{ session_file: string }>
		).map(r => r.session_file);
		check.close();
		expect(msgOwners).toEqual([child]);
	});

	test("blob GC deduplicates hardlinked sidecar bytes on dry-run and apply", async () => {
		const hash = hashFor("hardlink-blob");
		const payload = "png-bytes-".repeat(128);
		const expectedBytes = Buffer.byteLength(payload);
		const canonical = await writeBlob(root, hash, payload);
		const sidecar = `${canonical}.png`;
		await fs.link(canonical, sidecar);
		await agePath(canonical, 2);
		await agePath(sidecar, 2);

		const dryRun = await runGc({ agentDir: root, blobs: true, apply: false });
		expect(dryRun.blobs?.wouldDelete).toBe(2);
		expect(dryRun.blobs?.deleted).toBe(0);
		expect(dryRun.blobs?.bytes).toBe(expectedBytes);
		expect(await Bun.file(canonical).exists()).toBe(true);
		expect(await Bun.file(sidecar).exists()).toBe(true);

		const applied = await runGc({ agentDir: root, blobs: true, apply: true });
		expect(applied.blobs?.wouldDelete).toBe(2);
		expect(applied.blobs?.deleted).toBe(2);
		expect(applied.blobs?.bytes).toBe(expectedBytes);
		expect(await Bun.file(canonical).exists()).toBe(false);
		expect(await Bun.file(sidecar).exists()).toBe(false);
	});

	test("compress dry-run reports raw candidate bytes in JSON and text output", async () => {
		const cold = await writeSession(root, "project", "dry-compress", "complete", { ageDays: 20 });
		await Bun.write(cold, `${await Bun.file(cold).text()}${"padding ".repeat(800)}\n`);
		await agePath(cold, 20);
		const coldSize = (await fs.stat(cold)).size;

		const coldArtifacts = cold.slice(0, -".jsonl".length);
		await fs.mkdir(coldArtifacts, { recursive: true });
		const coldLog = path.join(coldArtifacts, "0.bash.log");
		await Bun.write(coldLog, "log line\n".repeat(600));
		await agePath(coldLog, 20);
		const coldLogSize = (await fs.stat(coldLog)).size;

		const result = await runGcCommand({
			flags: {
				agentDir: root,
				compress: true,
				compressAfterDays: 7,
				compressMinBytes: 1024,
				apply: false,
			},
		});

		expect(result.compress?.wouldCompressSessions).toBe(1);
		expect(result.compress?.wouldCompressArtifacts).toBe(1);
		expect(result.compress?.wouldCompressBytes).toBe(coldSize + coldLogSize);
		expect(result.compress?.savedBytes).toBe(0);
		expect(writes.join("")).toContain("raw ");
		expect(await Bun.file(cold).exists()).toBe(true);
		expect(await Bun.file(coldLog).exists()).toBe(true);
	});

	test("spills GC sweeps aged orphan artifact dirs while protecting backed, journaled, draft, nested, fresh, and non-session dirs", async () => {
		const projectDir = path.join(getSessionsDir(root), "project");
		await fs.mkdir(projectDir, { recursive: true });
		const oldDate = new Date(Date.now() - 2 * 86_400_000);
		const makeAgedDir = async (name: string, files: Record<string, string> = {}, mtime: Date = oldDate) => {
			const dir = path.join(projectDir, name);
			await fs.mkdir(dir, { recursive: true });
			for (const [rel, body] of Object.entries(files)) {
				const target = path.join(dir, rel);
				await fs.mkdir(path.dirname(target), { recursive: true });
				await Bun.write(target, body);
				await fs.utimes(target, mtime, mtime);
			}
			await fs.utimes(dir, mtime, mtime);
			return dir;
		};

		const orphanWithSpillBody = "spill-payload-".repeat(200);
		const orphanWithSpill = await makeAgedDir("2026-01-01T00-00-00-000Z_orphan-spill", {
			"0.bash.log": orphanWithSpillBody,
		});
		const orphanEmpty = await makeAgedDir("2026-01-01T00-00-00-000Z_orphan-empty");

		// Protected: sibling .jsonl transcript
		const jsonlBacked = await makeAgedDir("2026-01-01T00-00-00-000Z_has-jsonl", { "0.bash.log": "keep" });
		await Bun.write(
			`${jsonlBacked}.jsonl`,
			`${JSON.stringify({ type: "session", version: 3, id: "has-jsonl", timestamp: "2026-01-01T00:00:00.000Z", cwd: "/tmp" })}\n`,
		);
		await agePath(`${jsonlBacked}.jsonl`, 2);

		// Protected: sibling .jsonl.zst transcript
		const zstBacked = await makeAgedDir("2026-01-01T00-00-00-000Z_has-zst", { "0.bash.log": "keep" });
		await Bun.write(
			`${zstBacked}.jsonl`,
			`${JSON.stringify({ type: "session", version: 3, id: "has-zst", timestamp: "2026-01-01T00:00:00.000Z", cwd: "/tmp" })}\n${"pad ".repeat(100)}\n`,
		);
		await compressFileToZst(`${zstBacked}.jsonl`, { minBytes: 64 });
		await agePath(`${zstBacked}.jsonl.zst`, 2);

		// Protected: sibling .jsonl.*.bak backup
		const bakBacked = await makeAgedDir("2026-01-01T00-00-00-000Z_has-bak", { "0.bash.log": "keep" });
		await Bun.write(`${bakBacked}.jsonl.1.bak`, "backup");

		// Protected: matching journal file under <agentDir>/journal
		const journalBacked = await makeAgedDir("2026-01-01T00-00-00-000Z_has-journal", { "0.bash.log": "keep" });
		const journalDir = path.join(root, "journal");
		await fs.mkdir(journalDir, { recursive: true });
		await Bun.write(path.join(journalDir, "has-journal.journal.jsonl"), "{}\n");

		// Protected: draft.txt and .draft-only
		const draftTxtDir = await makeAgedDir("2026-01-01T00-00-00-000Z_has-draft", { "draft.txt": "wip" });
		const draftMarkerDir = await makeAgedDir("2026-01-01T00-00-00-000Z_has-draft-marker", { ".draft-only": "" });

		// Protected: nested .jsonl and .jsonl.zst
		const nestedJsonlDir = await makeAgedDir("2026-01-01T00-00-00-000Z_has-nested-jsonl", { "sub.jsonl": "{}\n" });
		const nestedZstDir = await makeAgedDir("2026-01-01T00-00-00-000Z_has-nested-zst", { "sub.jsonl.zst": "zst" });

		// Protected: recently modified within write grace window
		const freshOrphan = await makeAgedDir(
			"2026-01-01T00-00-00-000Z_fresh-orphan",
			{ "0.bash.log": "recent" },
			new Date(),
		);

		// Protected: directory name does not match session artifact pattern
		const nonSessionDir = await makeAgedDir("misc-cache-dir", { "0.bash.log": "keep" });

		const dryRun = await runGc({ agentDir: root, spills: true, spillRetentionDays: 30, apply: false });
		expect(dryRun.spills?.orphanDirsScanned).toBe(7);
		expect(dryRun.spills?.wouldDeleteOrphanDirs).toBe(2);
		expect(dryRun.spills?.deletedOrphanDirs).toBe(0);
		expect(dryRun.spills?.orphanBytes).toBe(Buffer.byteLength(orphanWithSpillBody));
		expect(dryRun.spills?.bytes).toBe(Buffer.byteLength(orphanWithSpillBody));
		expect(
			await fs.stat(orphanWithSpill).then(
				() => true,
				() => false,
			),
		).toBe(true);

		const applied = await runGc({ agentDir: root, spills: true, spillRetentionDays: 30, apply: true });
		expect(applied.spills?.deletedOrphanDirs).toBe(2);
		expect(applied.spills?.orphanBytes).toBe(Buffer.byteLength(orphanWithSpillBody));
		expect(applied.spills?.bytes).toBe(Buffer.byteLength(orphanWithSpillBody));
		expect(
			await fs.stat(orphanWithSpill).then(
				() => true,
				() => false,
			),
		).toBe(false);
		expect(
			await fs.stat(orphanEmpty).then(
				() => true,
				() => false,
			),
		).toBe(false);

		for (const protectedDir of [
			jsonlBacked,
			zstBacked,
			bakBacked,
			journalBacked,
			draftTxtDir,
			draftMarkerDir,
			nestedJsonlDir,
			nestedZstDir,
			freshOrphan,
			nonSessionDir,
		]) {
			expect(
				await fs.stat(protectedDir).then(
					() => true,
					() => false,
				),
			).toBe(true);
		}
	});
});
