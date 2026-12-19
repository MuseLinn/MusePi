import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { strToU8, unzipSync, zipSync } from "fflate";
import {
	applyPendingFullRestore,
	commitFullRestore,
	createFullBackup,
	decryptFullBackupArchive,
	encryptFullBackupArchive,
	isFullBackupExcluded,
	stageFullBackup,
} from "../../src/daemon/full-backup";

const PASSWORD = "correct horse battery staple";

let base: string;
let agentDir: string;
let configRoot: string;

function writeFixture(rel: string, content: string): void {
	const target = path.join(agentDir, ...rel.split("/"));
	fs.mkdirSync(path.dirname(target), { recursive: true });
	fs.writeFileSync(target, content);
}

beforeEach(() => {
	base = fs.mkdtempSync(path.join(tmpdir(), "musepi-fullbackup-"));
	agentDir = path.join(base, "agent");
	configRoot = path.join(base, "root");
	fs.mkdirSync(agentDir, { recursive: true });
	fs.mkdirSync(configRoot, { recursive: true });
	writeFixture("bots/marvin/bot.json", JSON.stringify({ id: "marvin", name: "Marvin" }));
	writeFixture("bots/marvin/IDENTITY.md", "# Marvin\nhimself");
	writeFixture("bots/marvin/mcp-token", "mp_FAKE_TOKEN_VALUE\n");
	writeFixture("bots/marvin/webhook-secret", "whsec_FAKE_SECRET\n");
	writeFixture("groups/room1/group.json", JSON.stringify({ id: "room1", name: "Room" }));
	writeFixture("sessions/main.jsonl", '{"type":"message"}\n');
	writeFixture("skills/demo/SKILL.md", "---\nname: demo\ndescription: d\n---\nbody\n");
	writeFixture("models.yml", "providers:\n  fake:\n    apiKey: sk-FAKE-KEY\n");
	writeFixture("agent.db", "fake-db-bytes");
	writeFixture("agent.db-wal", "fake-wal");
	writeFixture(".env", "SECRET_TOKEN=fake\n");
	writeFixture("settings.json", "{}");
	writeFixture("node_modules/dep/index.js", "module.exports=1");
	fs.writeFileSync(
		path.join(configRoot, "crons.json"),
		JSON.stringify({
			tasks: [
				{
					id: "t1",
					name: "one",
					enabled: true,
					state: { createdAt: 1, nextRunAt: 123, lastStatus: "running", lastChatFireAt: 5 },
				},
				{ id: "t2", name: "two", enabled: false, state: { createdAt: 2 } },
			],
		}),
	);
});

afterEach(() => {
	fs.rmSync(base, { recursive: true, force: true });
});

describe("full backup exclusions", () => {
	it("keeps credential and runtime material out by construction", () => {
		for (const rel of [
			"models.yml",
			"agent.db",
			"agent.db-wal",
			"bots/marvin/mcp-token",
			"bots/marvin/webhook-secret",
			".env",
			".env.local",
			"auth/token.json",
			"git-tokens.dpapi/abc.dpapi",
			"node_modules/dep/index.js",
			".backups/exports/x.musebackup",
			"file-index.db",
			"file-index.db-wal",
			"file-index.db-shm",
			"models.db",
			"models.db-wal",
			"cache/file-index.db",
			"cache/models.db",
			"attachment-uploads/partial.part",
			"cache/attachment-uploads/partial.part",
			"reports/omp-report-old.tar.gz",
		]) {
			expect(isFullBackupExcluded(rel), rel).toBe(true);
		}
		for (const rel of [
			"bots/marvin/bot.json",
			"bots/marvin/IDENTITY.md",
			"sessions/a.jsonl",
			"archive/tmp-sessions/old/session.jsonl",
			"settings.json",
			"skills/demo/SKILL.md",
		]) {
			expect(isFullBackupExcluded(rel), rel).toBe(false);
		}
	});
});

describe("create + decrypt round-trip", () => {
	it("round-trips, carries counts, and never lets fake secrets into the plaintext", async () => {
		const created = await createFullBackup(agentDir, configRoot, PASSWORD, "1.2.3");
		expect(created.summary.bots).toBe(1);
		expect(created.summary.groups).toBe(1);
		expect(created.summary.routines).toBe(2);
		const bytes = new Uint8Array(fs.readFileSync(created.path));
		const zip = await decryptFullBackupArchive(bytes, PASSWORD);
		const entries = unzipSync(zip);
		expect(Object.keys(entries)).toContain("manifest.json");
		expect(Object.keys(entries)).toContain("data/bots/marvin/bot.json");
		expect(Object.keys(entries)).toContain("crons.json");
		const joined = Object.values(entries)
			.map(e => new TextDecoder().decode(e))
			.join("\n");
		expect(joined).not.toContain("sk-FAKE-KEY");
		expect(joined).not.toContain("mp_FAKE_TOKEN_VALUE");
		expect(joined).not.toContain("whsec_FAKE_SECRET");
		expect(joined).not.toContain("fake-db-bytes");
		expect(joined).not.toContain("node_modules");
	});

	it("rejects a short password", async () => {
		await expect(createFullBackup(agentDir, configRoot, "short", "1.0.0")).rejects.toThrow(/at least 12/);
	});

	it("never includes derived caches from either the cache directory or the legacy root location", async () => {
		writeFixture("file-index.db", "FAKE-LEGACY-FILE-INDEX-BYTES");
		writeFixture("file-index.db-wal", "FAKE-LEGACY-FILE-INDEX-WAL");
		writeFixture("models.db", "FAKE-LEGACY-MODELS-CACHE-BYTES");
		writeFixture("cache/file-index.db", "FAKE-CACHE-FILE-INDEX-BYTES");
		writeFixture("cache/models.db", "FAKE-CACHE-MODELS-BYTES");
		writeFixture("cache/attachment-uploads/part.part", "FAKE-UPLOAD-PART");
		writeFixture("attachment-uploads/legacy.part", "FAKE-LEGACY-UPLOAD-PART");
		const created = await createFullBackup(agentDir, configRoot, PASSWORD, "1.2.3");
		const bytes = new Uint8Array(fs.readFileSync(created.path));
		const zip = await decryptFullBackupArchive(bytes, PASSWORD);
		const entries = unzipSync(zip);
		const names = Object.keys(entries);
		for (const excluded of [
			"data/file-index.db",
			"data/file-index.db-wal",
			"data/models.db",
			"data/cache/file-index.db",
			"data/cache/models.db",
			"data/cache/attachment-uploads/part.part",
			"data/attachment-uploads/legacy.part",
		]) {
			expect(names.includes(excluded), excluded).toBe(false);
		}
		const joined = Object.values(entries)
			.map(entry => new TextDecoder().decode(entry))
			.join("\n");
		for (const marker of [
			"FAKE-LEGACY-FILE-INDEX-BYTES",
			"FAKE-LEGACY-FILE-INDEX-WAL",
			"FAKE-LEGACY-MODELS-CACHE-BYTES",
			"FAKE-CACHE-FILE-INDEX-BYTES",
			"FAKE-CACHE-MODELS-BYTES",
			"FAKE-UPLOAD-PART",
			"FAKE-LEGACY-UPLOAD-PART",
		]) {
			expect(joined.includes(marker), marker).toBe(false);
		}
		// Normal user data still travels.
		expect(names).toContain("data/bots/marvin/bot.json");
	});

	it("rejects the wrong password and any tampering", async () => {
		const created = await createFullBackup(agentDir, configRoot, PASSWORD, "1.2.3");
		const bytes = new Uint8Array(fs.readFileSync(created.path));
		await expect(decryptFullBackupArchive(bytes, "wrong correct horse")).rejects.toThrow(
			/incorrect, or the backup file is damaged/,
		);
		const tampered = Uint8Array.from(bytes);
		tampered[Math.floor(tampered.length / 2)]! ^= 0xff;
		await expect(decryptFullBackupArchive(tampered, PASSWORD)).rejects.toThrow(
			/incorrect, or the backup file is damaged/,
		);
	});

	it("stages a valid backup and gates on a newer app version", async () => {
		const created = await createFullBackup(agentDir, configRoot, PASSWORD, "99.0.0");
		const bytes = new Uint8Array(fs.readFileSync(created.path));
		await expect(stageFullBackup(agentDir, bytes, PASSWORD, "1.0.0")).rejects.toThrow(/newer MusePi version/);
		const staged = await stageFullBackup(agentDir, bytes, PASSWORD, "99.0.0");
		expect(staged.summary.bots).toBe(1);
	});

	it("rejects a traversal entry inside an otherwise valid container", async () => {
		const evilZip = zipSync({
			"manifest.json": strToU8("{}"),
			"data/../evil.txt": strToU8("x"),
		});
		const encrypted = await encryptFullBackupArchive(evilZip, PASSWORD);
		await expect(stageFullBackup(agentDir, encrypted, PASSWORD, "1.0.0")).rejects.toThrow();
	});
});

describe("staged restore (REPLACE semantics)", () => {
	it("commit moves nothing; startup apply swaps in the staged tree, pauses routines, keeps a safety copy", async () => {
		const created = await createFullBackup(agentDir, configRoot, PASSWORD, "1.2.3");
		const bytes = new Uint8Array(fs.readFileSync(created.path));
		const staged = await stageFullBackup(agentDir, bytes, PASSWORD, "1.2.3");
		// Target tree starts from a DIFFERENT live install.
		const targetAgent = path.join(base, "target-agent");
		const targetRoot = path.join(base, "target-root");
		fs.mkdirSync(path.join(targetAgent, "bots", "old"), { recursive: true });
		fs.mkdirSync(targetRoot, { recursive: true });
		fs.writeFileSync(path.join(targetAgent, "bots", "old", "bot.json"), JSON.stringify({ id: "old", name: "Old" }));
		fs.writeFileSync(
			path.join(targetRoot, "crons.json"),
			JSON.stringify({ tasks: [{ id: "keepme", enabled: true, state: { createdAt: 1 } }] }),
		);

		// Stage was built from agentDir; point the same job dir at the target by
		// staging from the target's own .backups root instead.
		const targetStaged = await stageFullBackup(targetAgent, bytes, PASSWORD, "1.2.3");
		const committed = commitFullRestore(targetAgent, targetStaged.id);
		expect(committed.restartRequired).toBe(true);
		// Nothing moved yet.
		expect(fs.existsSync(path.join(targetAgent, "bots", "old", "bot.json"))).toBe(true);
		expect(fs.existsSync(path.join(targetAgent, "bots", "marvin", "bot.json"))).toBe(false);

		const applied = applyPendingFullRestore(targetAgent, targetRoot);
		expect(applied.applied).toBe(true);
		expect(fs.existsSync(path.join(targetAgent, "bots", "marvin", "bot.json"))).toBe(true);
		expect(fs.existsSync(path.join(targetAgent, "bots", "old", "bot.json"))).toBe(false);
		// Safety copy preserved the replaced tree.
		expect(
			fs.existsSync(
				path.join(targetAgent, ".backups", `safety-${targetStaged.id}`, "current", "bots", "old", "bot.json"),
			),
		).toBe(true);
		// Routines restored paused with no next run.
		const crons = JSON.parse(fs.readFileSync(path.join(targetRoot, "crons.json"), "utf8")) as {
			tasks: Array<{ enabled: boolean; state: Record<string, unknown> }>;
		};
		expect(crons.tasks).toHaveLength(2);
		for (const task of crons.tasks) {
			expect(task.enabled).toBe(false);
			expect(task.state.nextRunAt).toBeUndefined();
			expect(task.state.lastChatFireAt).toBeUndefined();
		}
		// Second startup is a no-op.
		expect(applyPendingFullRestore(targetAgent, targetRoot).applied).toBe(false);
	});

	it("rolls back to the safety copy when the swap died mid-apply", async () => {
		const created = await createFullBackup(agentDir, configRoot, PASSWORD, "1.2.3");
		const bytes = new Uint8Array(fs.readFileSync(created.path));
		const staged = await stageFullBackup(agentDir, bytes, PASSWORD, "1.2.3");
		commitFullRestore(agentDir, staged.id);
		// Simulate a crash mid-apply, after the applying journal landed and
		// the first top-level entry (bots) had already moved to safety.
		const safetyDir = path.join(agentDir, ".backups", `safety-${staged.id}`);
		const safetyCurrent = path.join(safetyDir, "current");
		fs.mkdirSync(safetyCurrent, { recursive: true });
		fs.renameSync(path.join(agentDir, "bots"), path.join(safetyCurrent, "bots"));
		fs.renameSync(path.join(configRoot, "crons.json"), path.join(safetyDir, "crons.json"));
		fs.writeFileSync(
			path.join(agentDir, ".backups", staged.id, "restore-journal.json"),
			JSON.stringify({
				id: staged.id,
				phase: "applying",
				existing: ["bots", "groups", "sessions", "skills", "settings.json"],
				incoming: ["bots", "groups", "sessions", "skills", "settings.json"],
				cronsExisted: true,
			}),
		);
		const result = applyPendingFullRestore(agentDir, configRoot);
		expect(result.applied).toBe(false);
		expect(fs.existsSync(path.join(agentDir, "bots", "marvin", "bot.json"))).toBe(true);
		expect(fs.existsSync(path.join(configRoot, "crons.json"))).toBe(true);
	});
});
