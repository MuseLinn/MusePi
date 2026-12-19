/**
 * W540: `musepi doctor --data` — read-only inventory of the agent data
 * directory (sizes, lifecycle categories, anomalies) with table and JSON
 * output.
 */

import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
	buildDataDoctorReport,
	classifyDataEntry,
	renderDataDoctorReport,
	runDoctorCommand,
} from "../src/cli/data-doctor";

let root: string;
let agentDir: string;
const openDbs: Database[] = [];

function writeFile(rel: string, content: string | Buffer): void {
	const target = path.join(agentDir, ...rel.split("/"));
	fs.mkdirSync(path.dirname(target), { recursive: true });
	fs.writeFileSync(target, content);
}

function openWalDb(rel: string, value: string): Database {
	const target = path.join(agentDir, ...rel.split("/"));
	fs.mkdirSync(path.dirname(target), { recursive: true });
	const db = new Database(target, { create: true });
	openDbs.push(db);
	db.run("PRAGMA busy_timeout = 3000");
	db.run("PRAGMA journal_mode = WAL");
	db.run("PRAGMA wal_autocheckpoint = 0");
	db.run("CREATE TABLE IF NOT EXISTS notes (value TEXT)");
	db.run("INSERT INTO notes (value) VALUES (?)", [value]);
	return db;
}

function makeBrokenLink(rel: string): void {
	const target = path.join(agentDir, "tmp-target");
	const link = path.join(agentDir, ...rel.split("/"));
	fs.mkdirSync(target, { recursive: true });
	if (process.platform === "win32") {
		fs.symlinkSync(target, link, "junction");
		fs.rmSync(target, { recursive: true, force: true });
	} else {
		fs.rmSync(target, { recursive: true, force: true });
		fs.symlinkSync(target, link, "dir");
	}
}

/** Content + metadata fingerprint of the data dir (directories, files, hashes, mtimes). */
function snapshotTree(dir: string): string[] {
	const lines: string[] = [];
	const walk = (current: string, rel: string): void => {
		const entries = fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
		for (const entry of entries) {
			const full = path.join(current, entry.name);
			const relPath = rel ? `${rel}/${entry.name}` : entry.name;
			const stat = fs.lstatSync(full);
			if (stat.isSymbolicLink()) {
				lines.push(`L ${relPath}`);
				continue;
			}
			lines.push(`${stat.isDirectory() ? "D" : "F"} ${relPath} ${stat.size} ${Math.trunc(stat.mtimeMs)}`);
			if (stat.isDirectory()) walk(full, relPath);
			else if (stat.isFile()) {
				const hash = createHash("sha256").update(fs.readFileSync(full)).digest("hex");
				lines.push(`H ${relPath} ${hash}`);
			}
		}
	};
	walk(dir, "");
	return lines;
}

beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-data-doctor-test-"));
	agentDir = path.join(root, "agent");
	fs.mkdirSync(agentDir, { recursive: true });
	writeFile("config.yml", "theme: dark\n");
	writeFile("models.yml", "providers: {}\n");
	writeFile(".master.key", "fake-key-material");
	writeFile("connectors/secrets.json", "{}");
	writeFile("sessions/-tmp-daemon-abc/part.jsonl", "abc");
	writeFile("sessions/-tmp-pi-sdk-move-cwd-1/part.jsonl", "defgh");
	writeFile("sessions/real-session/transcript.jsonl", "real");
	writeFile("blobs/aa/blob", "blob-bytes");
	writeFile("bots/bot1/bot.json", '{"id":"bot1"}');
	writeFile("cache/tiny-models/model.bin", "tiny");
	fs.mkdirSync(path.join(agentDir, "cache"), { recursive: true });
	{
		const db = new Database(path.join(agentDir, "cache", "models.db"), { create: true });
		db.run("CREATE TABLE IF NOT EXISTS model_cache (id TEXT PRIMARY KEY)");
		db.close();
	}
	fs.mkdirSync(path.join(agentDir, "empty-dir"));
	// Legacy root file-index is corrupt (garbage) → corrupt-db + legacy-cache-location.
	writeFile("file-index.db", "definitely not a sqlite database");
	makeBrokenLink("unreadable-dir");
});

afterEach(() => {
	for (const db of openDbs.splice(0)) {
		try {
			db.close();
		} catch {
			// already closed
		}
	}
	const link = path.join(agentDir, "unreadable-dir");
	try {
		fs.rmSync(link, { recursive: true, force: true });
	} catch {
		// best-effort
	}
	fs.rmSync(root, { recursive: true, force: true });
});

function findEntry(report: ReturnType<typeof buildDataDoctorReport>, name: string) {
	const entry = report.entries.find(item => item.name === name);
	if (!entry) throw new Error(`entry ${name} missing`);
	return entry;
}

describe("data doctor classification", () => {
	it("classifies known top-level items into lifecycle categories", () => {
		expect(classifyDataEntry("config.yml")).toBe("config");
		expect(classifyDataEntry("models.yml")).toBe("config");
		expect(classifyDataEntry(".master.key")).toBe("credential");
		expect(classifyDataEntry("connectors")).toBe("credential");
		expect(classifyDataEntry("git-tokens.dpapi")).toBe("credential");
		expect(classifyDataEntry(".env.local")).toBe("credential");
		expect(classifyDataEntry("sessions")).toBe("data");
		expect(classifyDataEntry("blobs")).toBe("data");
		expect(classifyDataEntry("archive")).toBe("data");
		expect(classifyDataEntry("reports")).toBe("state");
		expect(classifyDataEntry("bot.json")).toBe("unknown");
		expect(classifyDataEntry("history.db")).toBe("state");
		expect(classifyDataEntry("history.db-wal")).toBe("unknown");
		expect(classifyDataEntry("cache")).toBe("cache");
		expect(classifyDataEntry("file-index.db")).toBe("cache");
		expect(classifyDataEntry("models.db")).toBe("cache");
		expect(classifyDataEntry("attachment-uploads")).toBe("cache");
	});
});

describe("buildDataDoctorReport (read-only)", () => {
	it("reports sizes, categories and every anomaly class without touching the data dir", () => {
		// Open WAL-mode databases with uncheckpointed rows so `-wal` sidecars exist.
		openWalDb("history.db", "hello-history");
		openWalDb("agent.db", "hello-agent");
		// Make cache/models.db look stale (2 days old; models cache threshold is 24h).
		const stale = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
		fs.utimesSync(path.join(agentDir, "cache", "models.db"), stale, stale);

		const before = snapshotTree(agentDir);
		const logs: string[] = [];
		const logSpy = spyOn(console, "log").mockImplementation((...args: unknown[]) => {
			logs.push(args.map(String).join(" "));
		});
		let result: ReturnType<typeof runDoctorCommand>;
		try {
			result = runDoctorCommand({ data: true, json: true, agentDir });
		} finally {
			logSpy.mockRestore();
		}
		const after = snapshotTree(agentDir);
		// Read-only: no data file, sidecar, mtime or content changed, and no new files appeared.
		expect(after).toEqual(before);
		expect(result.exitCode).toBe(0);
		expect(logs).toHaveLength(1);
		const report = JSON.parse(logs[0]!) as ReturnType<typeof buildDataDoctorReport>;
		expect(report.format).toBe("musepi.data-doctor");
		expect(report.readOnly).toBe(true);
		expect(report.exists).toBe(true);
		expect(report.agentDir).toBe(agentDir);
		expect(report.cacheDir).toBe(path.join(agentDir, "cache"));

		// Categories + sizes.
		expect(findEntry(report, "config.yml").category).toBe("config");
		expect(findEntry(report, "models.yml").category).toBe("config");
		expect(findEntry(report, ".master.key").category).toBe("credential");
		expect(findEntry(report, "connectors").category).toBe("credential");
		expect(findEntry(report, "sessions").category).toBe("data");
		expect(findEntry(report, "blobs").category).toBe("data");
		expect(findEntry(report, "history.db").category).toBe("state");
		expect(findEntry(report, "cache").category).toBe("cache");
		expect(findEntry(report, "file-index.db").category).toBe("cache");
		expect(findEntry(report, "empty-dir").category).toBe("unknown");
		expect(report.totals.byCategory.data).toBeGreaterThanOrEqual(findEntry(report, "sessions").bytes);
		expect(report.totals.bytes).toBe(report.entries.reduce((sum, entry) => sum + entry.bytes, 0));
		expect(Object.values(report.totals.byCategory).reduce((sum, value) => sum + value, 0)).toBe(report.totals.bytes);
		expect(report.totals.anomalies).toBe(report.anomalies.length);

		// Corrupt legacy DB at the root.
		const corrupt = findEntry(report, "file-index.db");
		expect(corrupt.sqlite).toBe("corrupt");
		expect(corrupt.anomalies.some(item => item.code === "corrupt-db" && item.severity === "error")).toBe(true);
		expect(corrupt.anomalies.some(item => item.code === "legacy-cache-location")).toBe(true);

		// Valid WAL databases: integrity ok, WAL size + last write time reported.
		for (const name of ["history.db", "agent.db"]) {
			const entry = findEntry(report, name);
			expect(entry.sqlite).toBe("ok");
			expect(entry.walBytes).toBeGreaterThan(0);
			expect(entry.walLastWriteAt).toBeTruthy();
			const wal = entry.anomalies.find(item => item.code === "wal");
			expect(wal).toBeDefined();
			expect(wal?.message).toContain("WAL");
			// Grouped entry bytes include the WAL sidecar, which is not a separate top-level entry.
			expect(report.entries.some(item => item.name === `${name}-wal`)).toBe(false);
		}

		// Stale cache inside the canonical cache directory (attached to the `cache` entry).
		const cacheEntry = findEntry(report, "cache");
		expect(cacheEntry.category).toBe("cache");
		const staleModel = cacheEntry.anomalies.find(
			item => item.code === "stale-cache" && item.path === "cache/models.db",
		);
		expect(staleModel?.severity).toBe("warning");
		expect(staleModel?.message).toContain("2 day");

		// Empty directory.
		expect(findEntry(report, "empty-dir").anomalies[0]?.code).toBe("empty-directory");
		expect(findEntry(report, "empty-dir").anomalies[0]?.severity).toBe("info");

		// `-tmp-*` session directories: counted and sized, real session untouched.
		const sessions = findEntry(report, "sessions");
		expect(sessions.sessions).toMatchObject({ totalEntries: 3, tmpCount: 2, tmpBytes: 8 });
		expect(sessions.sessions?.tmpNames).toEqual(["-tmp-daemon-abc", "-tmp-pi-sdk-move-cwd-1"]);
		const tmpAnomaly = sessions.anomalies.find(item => item.code === "tmp-session");
		expect(tmpAnomaly?.severity).toBe("warning");
		expect(tmpAnomaly?.message).toContain("2");

		// Broken junction/symlink → unreadable anomaly.
		const unreadable = findEntry(report, "unreadable-dir");
		expect(unreadable.kind).toBe("symlink");
		expect(unreadable.anomalies.some(item => item.code === "unreadable" && item.severity === "error")).toBe(true);

		// The table rendering carries the same facts.
		const table = renderDataDoctorReport(report);
		expect(table).toContain("MusePi data doctor (read-only)");
		expect(table).toContain("CATEGORY");
		expect(table).toContain("corrupt-db");
		expect(table).toContain("-tmp-*");
		expect(table).toContain("Totals:");
	});

	it("reports the legacy attachment-uploads directory and the new cache models.db as cache", () => {
		fs.mkdirSync(path.join(agentDir, "attachment-uploads"), { recursive: true });
		fs.writeFileSync(path.join(agentDir, "attachment-uploads", "a.part"), "123");
		const report = buildDataDoctorReport(agentDir, { now: () => Date.now() });
		const legacyUploads = findEntry(report, "attachment-uploads");
		expect(legacyUploads.category).toBe("cache");
		expect(legacyUploads.anomalies.some(item => item.code === "legacy-cache-location")).toBe(true);
		expect(legacyUploads.bytes).toBe(3);
	});

	it("is read-only for corrupt databases too and keeps the readable table usable", () => {
		const before = snapshotTree(agentDir);
		const report = buildDataDoctorReport(agentDir);
		expect(snapshotTree(agentDir)).toEqual(before);
		const table = renderDataDoctorReport(report);
		expect(table).toContain("file-index.db");
		expect(table).toContain("unreadable");
	});

	it("returns exit code 1 with a JSON report when the data directory is missing", () => {
		const missing = path.join(root, "does-not-exist");
		const logs: string[] = [];
		const logSpy = spyOn(console, "log").mockImplementation((...args: unknown[]) => {
			logs.push(args.map(String).join(" "));
		});
		try {
			const result = runDoctorCommand({ data: true, json: true, agentDir: missing });
			expect(result.exitCode).toBe(1);
		} finally {
			logSpy.mockRestore();
		}
		const report = JSON.parse(logs[0]!) as ReturnType<typeof buildDataDoctorReport>;
		expect(report.exists).toBe(false);
		expect(report.anomalies[0]?.code).toBe("agent-dir-missing");
		expect(fs.existsSync(missing)).toBe(false);
	});

	it("prints usage and exits 2 without --data", () => {
		const errors: string[] = [];
		const errorSpy = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
			errors.push(args.map(String).join(" "));
		});
		try {
			const result = runDoctorCommand({ data: false });
			expect(result.exitCode).toBe(2);
		} finally {
			errorSpy.mockRestore();
		}
		expect(errors.join("\n")).toContain("doctor --data");
	});
});
