import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import {
	getAgentCacheDir,
	getAttachmentUploadsDir,
	getFileIndexDbPath,
	getLegacyAttachmentUploadsDir,
	getLegacyFileIndexDbPath,
	getLegacyModelDbPath,
	getModelDbPath,
	resolveDerivedCacheDatabase,
	resolveDerivedCacheDirectory,
} from "@musepi/pi-utils";
import { verifySqliteDatabase } from "@musepi/pi-utils/sqlite-verify";

const DIRS_MODULE = pathToFileURL(path.resolve(import.meta.dir, "../src/dirs.ts")).href;

let root: string;
let agentDir: string;

function writeFile(filePath: string, content: string | Buffer): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	fs.writeFileSync(filePath, content);
}

function makeSqlite(filePath: string, value: string): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	const db = new Database(filePath, { create: true });
	try {
		db.run("CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY, value TEXT)");
		db.run("INSERT INTO items (value) VALUES (?)", [value]);
	} finally {
		db.close();
	}
}

function readSqliteValue(filePath: string): string | undefined {
	const db = new Database(filePath, { readonly: true });
	try {
		const row = db.query("SELECT value FROM items ORDER BY id LIMIT 1").get() as { value?: string } | null;
		return row?.value;
	} finally {
		db.close();
	}
}

beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-cache-paths-"));
	agentDir = path.join(root, "agent");
	fs.mkdirSync(agentDir, { recursive: true });
});

afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

describe("derived cache path helpers", () => {
	it("places the three derived caches under <agentDir>/cache and exposes legacy root paths", () => {
		expect(getAgentCacheDir(agentDir)).toBe(path.join(agentDir, "cache"));
		expect(getFileIndexDbPath(agentDir)).toBe(path.join(agentDir, "cache", "file-index.db"));
		expect(getModelDbPath(agentDir)).toBe(path.join(agentDir, "cache", "models.db"));
		expect(getAttachmentUploadsDir(agentDir)).toBe(path.join(agentDir, "cache", "attachment-uploads"));
		expect(getLegacyFileIndexDbPath(agentDir)).toBe(path.join(agentDir, "file-index.db"));
		expect(getLegacyModelDbPath(agentDir)).toBe(path.join(agentDir, "models.db"));
		expect(getLegacyAttachmentUploadsDir(agentDir)).toBe(path.join(agentDir, "attachment-uploads"));
	});
});

describe("resolveDerivedCacheDatabase", () => {
	it("migrates a valid legacy database to the cache path with verification and removes the legacy file", () => {
		const legacy = getLegacyModelDbPath(agentDir);
		makeSqlite(legacy, "legacy-row");
		const resolution = resolveDerivedCacheDatabase({
			currentPath: getModelDbPath(agentDir),
			legacyPath: legacy,
			verify: verifySqliteDatabase,
		});
		expect(resolution.source).toBe("migrated");
		expect(resolution.path).toBe(getModelDbPath(agentDir));
		expect(fs.existsSync(getModelDbPath(agentDir))).toBe(true);
		expect(fs.existsSync(legacy)).toBe(false);
		expect(readSqliteValue(getModelDbPath(agentDir))).toBe("legacy-row");
		expect(fs.readdirSync(getAgentCacheDir(agentDir)).filter(name => name.includes(".migrating-"))).toEqual([]);
	});

	it("copies database sidecars (wal/shm) with the migrated file", () => {
		const legacy = getLegacyFileIndexDbPath(agentDir);
		writeFile(legacy, "db-bytes");
		writeFile(`${legacy}-wal`, "wal-bytes");
		writeFile(`${legacy}-shm`, "shm-bytes");
		const resolution = resolveDerivedCacheDatabase({
			currentPath: getFileIndexDbPath(agentDir),
			legacyPath: legacy,
			verify: () => true,
		});
		expect(resolution.source).toBe("migrated");
		expect(fs.readFileSync(getFileIndexDbPath(agentDir), "utf8")).toBe("db-bytes");
		expect(fs.readFileSync(`${getFileIndexDbPath(agentDir)}-wal`, "utf8")).toBe("wal-bytes");
		expect(fs.existsSync(`${legacy}-wal`)).toBe(false);
	});

	it("migrates safely while the legacy database still has an open connection", () => {
		const legacy = getLegacyFileIndexDbPath(agentDir);
		fs.mkdirSync(path.dirname(legacy), { recursive: true });
		const db = new Database(legacy, { create: true });
		try {
			db.run("PRAGMA journal_mode = WAL");
			db.run("CREATE TABLE items (id INTEGER PRIMARY KEY, value TEXT)");
			db.run("INSERT INTO items (value) VALUES ('active-row')");
			const resolution = resolveDerivedCacheDatabase({
				currentPath: getFileIndexDbPath(agentDir),
				legacyPath: legacy,
				verify: verifySqliteDatabase,
			});
			expect(resolution.source).toBe("migrated");
			expect(readSqliteValue(getFileIndexDbPath(agentDir))).toBe("active-row");
			// The open legacy connection keeps working on its own handle.
			db.run("INSERT INTO items (value) VALUES ('later-row')");
			const row = db.query("SELECT COUNT(*) AS n FROM items").get() as { n: number };
			expect(row.n).toBe(2);
		} finally {
			db.close();
		}
	});

	it("prefers an existing canonical cache and leaves the legacy copy untouched", () => {
		makeSqlite(getModelDbPath(agentDir), "new-row");
		makeSqlite(getLegacyModelDbPath(agentDir), "old-row");
		const resolution = resolveDerivedCacheDatabase({
			currentPath: getModelDbPath(agentDir),
			legacyPath: getLegacyModelDbPath(agentDir),
			verify: verifySqliteDatabase,
		});
		expect(resolution.source).toBe("current");
		expect(readSqliteValue(getModelDbPath(agentDir))).toBe("new-row");
		expect(readSqliteValue(getLegacyModelDbPath(agentDir))).toBe("old-row");
	});

	it("returns the canonical path for a fresh install without creating anything", () => {
		const resolution = resolveDerivedCacheDatabase({
			currentPath: getFileIndexDbPath(agentDir),
			legacyPath: getLegacyFileIndexDbPath(agentDir),
		});
		expect(resolution.source).toBe("new");
		expect(resolution.path).toBe(getFileIndexDbPath(agentDir));
		expect(fs.existsSync(getAgentCacheDir(agentDir))).toBe(false);
	});

	it("rebuilds at the new path when the legacy database is corrupt, keeping the old file untouched", () => {
		const legacy = getLegacyModelDbPath(agentDir);
		writeFile(legacy, "not a sqlite database");
		const resolution = resolveDerivedCacheDatabase({
			currentPath: getModelDbPath(agentDir),
			legacyPath: legacy,
			verify: verifySqliteDatabase,
		});
		expect(resolution.source).toBe("rebuilt");
		expect(resolution.path).toBe(getModelDbPath(agentDir));
		expect(fs.existsSync(getModelDbPath(agentDir))).toBe(false);
		expect(fs.readFileSync(legacy, "utf8")).toBe("not a sqlite database");
		expect(fs.readdirSync(getAgentCacheDir(agentDir)).filter(name => name.includes(".migrating-"))).toEqual([]);
	});

	it("falls back to the legacy path when the cache directory cannot be created", () => {
		writeFile(getAgentCacheDir(agentDir), "cache is a file, not a directory");
		makeSqlite(getLegacyFileIndexDbPath(agentDir), "legacy-row");
		const resolution = resolveDerivedCacheDatabase({
			currentPath: getFileIndexDbPath(agentDir),
			legacyPath: getLegacyFileIndexDbPath(agentDir),
			verify: verifySqliteDatabase,
		});
		expect(resolution.source).toBe("legacy-fallback");
		expect(resolution.path).toBe(getLegacyFileIndexDbPath(agentDir));
		expect(readSqliteValue(getLegacyFileIndexDbPath(agentDir))).toBe("legacy-row");
	});

	it("waits for a live migration lock then falls back, and steals a stale lock", () => {
		makeSqlite(getLegacyFileIndexDbPath(agentDir), "row");
		const legacy = getLegacyFileIndexDbPath(agentDir);
		const current = getFileIndexDbPath(agentDir);
		fs.mkdirSync(getAgentCacheDir(agentDir), { recursive: true });
		const lockDir = `${current}.migrate-lock`;
		fs.mkdirSync(lockDir);
		const blocked = resolveDerivedCacheDatabase({
			currentPath: current,
			legacyPath: legacy,
			verify: verifySqliteDatabase,
			lockTimeoutMs: 30,
		});
		expect(blocked.source).toBe("legacy-fallback");
		expect(blocked.path).toBe(legacy);
		expect(fs.existsSync(current)).toBe(false);

		const past = new Date(Date.now() - 120_000);
		fs.utimesSync(lockDir, past, past);
		const stolen = resolveDerivedCacheDatabase({
			currentPath: current,
			legacyPath: legacy,
			verify: verifySqliteDatabase,
			lockTimeoutMs: 200,
		});
		expect(stolen.source).toBe("migrated");
		expect(readSqliteValue(current)).toBe("row");
	});

	it("survives concurrent migrations from two processes with one consistent result", async () => {
		const current = getModelDbPath(agentDir);
		const legacy = getLegacyModelDbPath(agentDir);
		makeSqlite(legacy, "concurrent-row");
		const script = path.join(root, "migrate-child.ts");
		writeFile(
			script,
			[
				`import { getLegacyModelDbPath, getModelDbPath, resolveDerivedCacheDatabase } from ${JSON.stringify(DIRS_MODULE)};`,
				"const agentDir = process.argv[2];",
				"const resolution = resolveDerivedCacheDatabase({",
				"  currentPath: getModelDbPath(agentDir),",
				"  legacyPath: getLegacyModelDbPath(agentDir),",
				"  lockTimeoutMs: 5000,",
				"});",
				"console.log(JSON.stringify(resolution));",
			].join("\n"),
		);
		const run = async (): Promise<{ code: number; json: { source: string; path: string } }> => {
			const proc = Bun.spawn({
				cmd: [process.execPath, script, agentDir],
				stdout: "pipe",
				stderr: "pipe",
			});
			const [stdout, stderr, code] = await Promise.all([
				new Response(proc.stdout).text(),
				new Response(proc.stderr).text(),
				proc.exited,
			]);
			if (code !== 0) throw new Error(`child failed (${code}): ${stderr || stdout}`);
			const line = stdout.trim().split(/\r?\n/).at(-1) ?? "{}";
			return { code, json: JSON.parse(line) as { source: string; path: string } };
		};
		const results = await Promise.all([run(), run()]);
		for (const result of results) {
			expect(result.code).toBe(0);
			expect(result.json.path).toBe(current);
			expect(["migrated", "current"]).toContain(result.json.source);
			expect(result.json.source).not.toBe("legacy-fallback");
		}
		expect(fs.existsSync(current)).toBe(true);
		expect(readSqliteValue(current)).toBe("concurrent-row");
		const leftovers = fs
			.readdirSync(getAgentCacheDir(agentDir))
			.filter(name => name.includes(".migrate-lock") || name.includes(".migrating-"));
		expect(leftovers).toEqual([]);
	});
});

describe("resolveDerivedCacheDirectory", () => {
	it("moves a legacy attachment-uploads directory into the cache directory", () => {
		const legacy = getLegacyAttachmentUploadsDir(agentDir);
		writeFile(path.join(legacy, "a.part"), "aaa");
		writeFile(path.join(legacy, "b.part"), "bbbb");
		const resolution = resolveDerivedCacheDirectory({
			currentPath: getAttachmentUploadsDir(agentDir),
			legacyPath: legacy,
		});
		expect(resolution.source).toBe("migrated");
		expect(resolution.path).toBe(getAttachmentUploadsDir(agentDir));
		expect(fs.readFileSync(path.join(getAttachmentUploadsDir(agentDir), "a.part"), "utf8")).toBe("aaa");
		expect(fs.readFileSync(path.join(getAttachmentUploadsDir(agentDir), "b.part"), "utf8")).toBe("bbbb");
		expect(fs.existsSync(legacy)).toBe(false);
	});

	it("keeps an existing canonical directory and leaves the legacy directory alone", () => {
		writeFile(path.join(getAttachmentUploadsDir(agentDir), "new.part"), "new");
		writeFile(path.join(getLegacyAttachmentUploadsDir(agentDir), "old.part"), "old");
		const resolution = resolveDerivedCacheDirectory({
			currentPath: getAttachmentUploadsDir(agentDir),
			legacyPath: getLegacyAttachmentUploadsDir(agentDir),
		});
		expect(resolution.source).toBe("current");
		expect(fs.existsSync(path.join(getLegacyAttachmentUploadsDir(agentDir), "old.part"))).toBe(true);
	});

	it("falls back to the legacy directory when the cache location is blocked", () => {
		writeFile(getAgentCacheDir(agentDir), "blocked");
		writeFile(path.join(getLegacyAttachmentUploadsDir(agentDir), "pending.part"), "data");
		const resolution = resolveDerivedCacheDirectory({
			currentPath: getAttachmentUploadsDir(agentDir),
			legacyPath: getLegacyAttachmentUploadsDir(agentDir),
		});
		expect(resolution.source).toBe("legacy-fallback");
		expect(resolution.path).toBe(getLegacyAttachmentUploadsDir(agentDir));
		expect(fs.readFileSync(path.join(resolution.path, "pending.part"), "utf8")).toBe("data");
	});
});
