import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { runGcCommand } from "@musepi/pi-coding-agent/cli/gc-cli";
import { getDefault } from "@musepi/pi-coding-agent/config/settings-schema";
import { compressFileToZst } from "@musepi/pi-coding-agent/session/session-compression";
import {
	getArchivedTmpSessionsDir,
	getBlobsDir,
	getDaemonRuntimeDir,
	getLogsDir,
	getReportsDir,
	getSessionsDir,
	resolveEquivalentPath,
} from "@musepi/pi-utils";
import {
	isolateAgentDirForTest,
	isolateConfigRootForTest,
	restoreAgentDirForTest,
	restoreConfigRootForTest,
} from "./helpers/isolate-agent-dir";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

let configRoot: string;
let agentDir: string;
let originalDaemonDir: string | undefined;

beforeEach(async () => {
	originalDaemonDir = process.env.MUSEPI_DAEMON_DIR;
	configRoot = await isolateConfigRootForTest("musepi-gc-retention-config-");
	agentDir = await isolateAgentDirForTest("musepi-gc-retention-agent-");
});

afterEach(async () => {
	if (originalDaemonDir === undefined) delete process.env.MUSEPI_DAEMON_DIR;
	else process.env.MUSEPI_DAEMON_DIR = originalDaemonDir;
	await restoreAgentDirForTest(agentDir);
	await restoreConfigRootForTest(configRoot);
});

async function writeAgedFile(filePath: string, content: string, ageMs: number): Promise<void> {
	await fs.mkdir(path.dirname(filePath), { recursive: true });
	await Bun.write(filePath, content);
	const timestamp = new Date(Date.now() - ageMs);
	await fs.utimes(filePath, timestamp, timestamp);
}

function sessionJsonl(id: string, cwd: string, extra = ""): string {
	return [
		JSON.stringify({ type: "session", version: 3, id, timestamp: "2026-01-01T00:00:00.000Z", cwd }),
		extra,
		"",
	].join("\n");
}

async function writeTmpSessionDir(name: string, id: string, cwd: string, ageMs: number, extra = ""): Promise<string> {
	const dir = path.join(getSessionsDir(agentDir), name);
	await fs.mkdir(dir, { recursive: true });
	const file = path.join(dir, "20260101_session.jsonl");
	await writeAgedFile(file, sessionJsonl(id, cwd, extra), ageMs);
	const timestamp = new Date(Date.now() - ageMs);
	await fs.utimes(dir, timestamp, timestamp);
	return dir;
}

describe("gc report retention", () => {
	it("declares bounded retention defaults for all cleanup classes", () => {
		expect(getDefault("gc.reports")).toBe(true);
		expect(getDefault("gc.logs")).toBe(true);
		expect(getDefault("gc.tmpSessions")).toBe(true);
		expect(getDefault("gc.reportRetentionDays")).toBe(30);
		expect(getDefault("gc.logRetentionDays")).toBe(5);
		expect(getDefault("gc.tmpSessionRetentionHours")).toBe(168);
	});

	it("dry-run counts expired report bundles only; apply deletes them and keeps fresh/unrelated files", async () => {
		const reportsDir = getReportsDir();
		const oldReport = path.join(reportsDir, "omp-report-2026-01-01T00-00-00-000Z.tar.gz");
		const freshReport = path.join(reportsDir, "omp-report-2026-12-19T00-00-00-000Z.tar.gz");
		const unrelated = path.join(reportsDir, "notes-old.tar.gz");
		await writeAgedFile(oldReport, "old-report", 31 * DAY_MS);
		await writeAgedFile(freshReport, "fresh-report", 1 * DAY_MS);
		await writeAgedFile(unrelated, "unrelated", 90 * DAY_MS);

		const dryRun = await runGcCommand({
			flags: { agentDir, reports: true, reportRetentionDays: 30 },
		});
		expect(dryRun.reports).toMatchObject({
			dir: reportsDir,
			retentionDays: 30,
			scanned: 2,
			kept: 1,
			wouldDelete: 1,
			deleted: 0,
			bytes: 10,
		});
		expect(await Bun.file(oldReport).exists()).toBe(true);

		const applied = await runGcCommand({
			flags: { agentDir, reports: true, reportRetentionDays: 30, apply: true },
		});
		expect(applied.reports?.deleted).toBe(1);
		expect(await Bun.file(oldReport).exists()).toBe(false);
		expect(await Bun.file(freshReport).exists()).toBe(true);
		expect(await Bun.file(unrelated).exists()).toBe(true);
	});

	it("uses configured retention defaults and treats 0 as keep-all", async () => {
		const reportsDir = getReportsDir();
		const oldReport = path.join(reportsDir, "omp-report-old.tar.gz");
		await writeAgedFile(oldReport, "old", 3 * DAY_MS);
		await fs.mkdir(agentDir, { recursive: true });
		await Bun.write(path.join(agentDir, "config.yml"), "gc:\n  reports: true\n  reportRetentionDays: 1\n");

		const applied = await runGcCommand({ flags: { agentDir, apply: true, reports: true } });
		expect(applied.reports?.deleted).toBe(1);
		expect(await Bun.file(oldReport).exists()).toBe(false);

		const keptReport = path.join(reportsDir, "omp-report-kept.tar.gz");
		await writeAgedFile(keptReport, "kept", 100 * DAY_MS);
		const disabled = await runGcCommand({
			flags: { agentDir, reports: true, reportRetentionDays: 0, apply: true },
		});
		expect(disabled.reports?.wouldDelete).toBe(0);
		expect(await Bun.file(keptReport).exists()).toBe(true);
	});
});

describe("gc log retention", () => {
	it("deletes only expired completed-process logs, never active-process or non-log files", async () => {
		const logsDir = getLogsDir();
		const oldDead = path.join(logsDir, "musepi.2000-01-01.2147483647.log");
		const oldRollover = path.join(logsDir, "musepi.2000-01-01.2147483647.log.1");
		const active = path.join(logsDir, `musepi.2000-01-01.${process.pid}.log`);
		const freshDead = path.join(logsDir, "musepi.2000-01-01.2147483646.log");
		const unrelated = path.join(logsDir, "other-old.log");
		await writeAgedFile(oldDead, "old", 10 * DAY_MS);
		await writeAgedFile(oldRollover, "rollover", 10 * DAY_MS);
		await writeAgedFile(active, "active", 10 * DAY_MS);
		await writeAgedFile(freshDead, "fresh", 1 * HOUR_MS);
		await writeAgedFile(unrelated, "unrelated", 10 * DAY_MS);

		const dryRun = await runGcCommand({ flags: { agentDir, logs: true, logRetentionDays: 5 } });
		expect(dryRun.logs).toMatchObject({
			dir: logsDir,
			retentionDays: 5,
			scanned: 4,
			kept: 1,
			skippedActive: 1,
			wouldDelete: 2,
			deleted: 0,
		});
		expect(await Bun.file(oldDead).exists()).toBe(true);

		const applied = await runGcCommand({
			flags: { agentDir, logs: true, logRetentionDays: 5, apply: true },
		});
		expect(applied.logs?.deleted).toBe(2);
		expect(await Bun.file(oldDead).exists()).toBe(false);
		expect(await Bun.file(oldRollover).exists()).toBe(false);
		expect(await Bun.file(active).exists()).toBe(true);
		expect(await Bun.file(freshDead).exists()).toBe(true);
		expect(await Bun.file(unrelated).exists()).toBe(true);
	});
});

describe("gc stale -tmp-* session cleanup", () => {
	it("archives an old inactive tmp-session directory recoverably and leaves real sessions alone", async () => {
		const tmpDir = await writeTmpSessionDir(
			"-tmp-old-inactive",
			"tmp-old-inactive",
			path.join(configRoot, "missing-project"),
			10 * DAY_MS,
		);
		const realDir = path.join(getSessionsDir(agentDir), "real-project");
		await fs.mkdir(realDir, { recursive: true });
		await writeAgedFile(
			path.join(realDir, "20260101_real.jsonl"),
			sessionJsonl("real-session", path.join(configRoot, "real-project")),
			10 * DAY_MS,
		);
		const archiveDir = getArchivedTmpSessionsDir(agentDir);

		const dryRun = await runGcCommand({
			flags: { agentDir, tmpSessions: true, tmpSessionRetentionHours: 168 },
		});
		expect(dryRun.tmpSessions).toMatchObject({
			scanned: 1,
			wouldArchive: 1,
			archived: 0,
			skippedActive: 0,
			skippedRecent: 0,
			skippedUnsafe: 0,
		});
		expect(await Bun.file(path.join(tmpDir, "20260101_session.jsonl")).exists()).toBe(true);

		const applied = await runGcCommand({
			flags: { agentDir, tmpSessions: true, tmpSessionRetentionHours: 168, apply: true },
		});
		expect(applied.tmpSessions?.archived).toBe(1);
		expect(await Bun.file(path.join(tmpDir, "20260101_session.jsonl")).exists()).toBe(false);
		expect(await Bun.file(path.join(archiveDir, "-tmp-old-inactive", "20260101_session.jsonl")).exists()).toBe(true);
		expect(await Bun.file(path.join(realDir, "20260101_real.jsonl")).exists()).toBe(true);
	});

	it("skips recent, unsafe, owner-locked and daemon-present tmp session directories", async () => {
		const recent = await writeTmpSessionDir(
			"-tmp-recent",
			"tmp-recent",
			path.join(configRoot, "missing-recent"),
			1 * HOUR_MS,
		);
		const unsafeDir = path.join(getSessionsDir(agentDir), "-tmp-unsafe");
		await fs.mkdir(unsafeDir, { recursive: true });
		await writeAgedFile(path.join(unsafeDir, "broken.jsonl"), "not json", 10 * DAY_MS);

		const ownerId = "tmp-owner-active";
		const ownerDir = await writeTmpSessionDir(
			"-tmp-owner-active",
			ownerId,
			path.join(configRoot, "missing-owner"),
			10 * DAY_MS,
		);
		const daemonDir = path.join(configRoot, "daemon-locks");
		process.env.MUSEPI_DAEMON_DIR = daemonDir;
		const locksDir = path.join(daemonDir, "session-locks");
		await fs.mkdir(locksDir, { recursive: true });
		await Bun.write(
			path.join(locksDir, `${ownerId}.owner`),
			JSON.stringify({
				token: "test-token",
				pid: process.pid,
				hostname: os.hostname(),
				startedAt: Date.now(),
				instanceId: "test-instance",
				heartbeatAt: Date.now(),
			}),
		);

		const presenceCwd = path.join(configRoot, "missing-presence");
		const presenceDir = await writeTmpSessionDir(
			"-tmp-daemon-presence",
			"tmp-daemon-presence",
			presenceCwd,
			10 * DAY_MS,
		);
		const runtimeDir = getDaemonRuntimeDir(resolveEquivalentPath(path.resolve(presenceCwd)));
		const clientsDir = path.join(runtimeDir, "clients");
		await fs.mkdir(clientsDir, { recursive: true });
		await Bun.write(
			path.join(clientsDir, `${process.pid}-test.json`),
			JSON.stringify({ pid: process.pid, id: "test", projectDir: presenceCwd }),
		);

		const result = await runGcCommand({
			flags: { agentDir, tmpSessions: true, tmpSessionRetentionHours: 168, apply: true },
		});
		expect(result.tmpSessions).toMatchObject({
			scanned: 4,
			wouldArchive: 0,
			archived: 0,
			skippedRecent: 1,
			skippedActive: 2,
			skippedUnsafe: 1,
		});
		expect(await Bun.file(path.join(recent, "20260101_session.jsonl")).exists()).toBe(true);
		expect(await Bun.file(path.join(unsafeDir, "broken.jsonl")).exists()).toBe(true);
		expect(await Bun.file(path.join(ownerDir, "20260101_session.jsonl")).exists()).toBe(true);
		expect(await Bun.file(path.join(presenceDir, "20260101_session.jsonl")).exists()).toBe(true);
	});

	it("keeps blob references from archived tmp sessions during a later blob sweep", async () => {
		const hash = "a".repeat(64);
		const blob = path.join(getBlobsDir(agentDir), hash);
		await writeAgedFile(blob, "blob-content", 10 * DAY_MS);
		await writeTmpSessionDir(
			"-tmp-with-blob",
			"tmp-with-blob",
			path.join(configRoot, "missing-blob-project"),
			10 * DAY_MS,
			JSON.stringify({ type: "message", message: { role: "user", content: `blob:sha256:${hash}` } }),
		);

		const archived = await runGcCommand({
			flags: { agentDir, tmpSessions: true, tmpSessionRetentionHours: 168, apply: true },
		});
		expect(archived.tmpSessions?.archived).toBe(1);
		const swept = await runGcCommand({ flags: { agentDir, blobs: true, apply: true } });
		expect(swept.blobs?.wouldDelete).toBe(0);
		expect(await Bun.file(blob).exists()).toBe(true);
	});

	it("archives aged tmp session directories whose transcripts are compressed as .jsonl.zst", async () => {
		const dir = await writeTmpSessionDir(
			"-tmp-zst-session",
			"tmp-zst-session",
			path.join(configRoot, "missing-zst-project"),
			10 * DAY_MS,
			JSON.stringify({ type: "message", message: { role: "assistant", content: "pad ".repeat(200) } }),
		);
		const sessionFile = path.join(dir, "20260101_session.jsonl");
		await compressFileToZst(sessionFile, { minBytes: 64 });
		const oldTime = new Date(Date.now() - 10 * DAY_MS);
		await fs.utimes(`${sessionFile}.zst`, oldTime, oldTime);
		await fs.utimes(dir, oldTime, oldTime);

		const result = await runGcCommand({
			flags: { agentDir, tmpSessions: true, tmpSessionRetentionHours: 168, apply: true },
		});
		expect(result.tmpSessions).toMatchObject({
			scanned: 1,
			wouldArchive: 1,
			archived: 1,
			skippedUnsafe: 0,
		});
		expect(
			await Bun.file(
				path.join(getArchivedTmpSessionsDir(agentDir), "-tmp-zst-session", "20260101_session.jsonl.zst"),
			).exists(),
		).toBe(true);
	});
});
