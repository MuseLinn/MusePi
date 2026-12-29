import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { getBlobsDir, getSessionsDir } from "@musepi/pi-utils";
import {
	beginSettingsTest,
	restoreSettingsTestState,
	type SettingsTestState,
} from "../../../test/helpers/settings-test-state";
import { StorageMaintenanceService } from "./storage-maintenance-service";

let tempDir: string;
let settingsState: SettingsTestState | undefined;

beforeEach(async () => {
	settingsState = beginSettingsTest();
	tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-storage-svc-"));
});

afterEach(async () => {
	restoreSettingsTestState(settingsState);
	settingsState = undefined;
	await fs.rm(tempDir, { recursive: true, force: true });
});

async function writeOldSession(id: string, ageDays: number): Promise<string> {
	const dir = path.join(getSessionsDir(tempDir), "proj");
	await fs.mkdir(dir, { recursive: true });
	const file = path.join(dir, `${id}.jsonl`);
	const lines = [
		JSON.stringify({ type: "session", version: 3, id, timestamp: "2026-01-01T00:00:00.000Z", cwd: tempDir }),
		JSON.stringify({ type: "message", message: { role: "user", content: "hello ".repeat(1200) } }),
		JSON.stringify({ type: "message", message: { role: "assistant", content: [] } }),
	];
	await Bun.write(file, `${lines.join("\n")}\n`);
	const ts = new Date(Date.now() - ageDays * 86_400_000);
	await fs.utimes(file, ts, ts);
	return file;
}

describe("StorageMaintenanceService", () => {
	test("reports usage breakdown, compresses on gc, and supports targeted session.compress", async () => {
		const s1 = await writeOldSession("s1", 20);
		const s2 = await writeOldSession("s2", 1);
		const artDir = s1.slice(0, -".jsonl".length);
		await fs.mkdir(artDir, { recursive: true });
		const spill = path.join(artDir, "0.bash.log");
		await Bun.write(spill, "output ".repeat(1000));
		const oldTs = new Date(Date.now() - 45 * 86_400_000);
		await fs.utimes(spill, oldTs, oldTs);

		const service = new StorageMaintenanceService({ agentDir: () => tempDir, autoRun: false });
		const before = await service.usage({ refresh: true });
		expect(before.sessions.plainFiles).toBe(2);
		expect(before.sessions.compressedFiles).toBe(0);
		expect(before.artifacts.spillFiles).toBe(1);

		const gcResp = await service.gc({ apply: true });
		expect(gcResp.errors).toEqual([]);
		expect(gcResp.result.compress?.compressedSessions).toBe(1);
		expect(gcResp.result.spills?.deleted).toBe(1);
		expect(gcResp.usage.sessions.compressedFiles).toBe(1);
		expect(gcResp.usage.sessions.plainFiles).toBe(1);
		expect(gcResp.usage.artifacts.spillFiles).toBe(0);

		// Targeted compression ignores compressAfterDays for explicitly archived sessions.
		const compressResp = await service.compressSessions({ sessionIds: ["s2"] });
		expect(compressResp.errors).toEqual([]);
		expect(compressResp.result.compressedSessions).toBe(1);
		expect(await Bun.file(`${s2}.zst`).exists()).toBe(true);
	});

	test("background auto-GC runs when stamp is absent/stale and stops cleanly", async () => {
		await writeOldSession("auto1", 20);
		const service = new StorageMaintenanceService({
			agentDir: () => tempDir,
			autoRun: true,
			initialDelayMs: 25,
			pollIntervalMs: 60_000,
		});
		service.start();
		await Bun.sleep(250);
		service.stop();

		const stamp = await Bun.file(path.join(tempDir, "gc-auto.stamp")).text();
		expect(Number(stamp.trim())).toBeGreaterThan(0);
		const usage = await service.usage({ refresh: true });
		expect(usage.sessions.compressedFiles).toBe(1);
		expect(usage.lastAutoGcAt).toBeGreaterThan(0);
	});

	test("deduplicates hardlinked blob sidecars and forked artifacts in usage()", async () => {
		const blobDir = getBlobsDir(tempDir);
		await fs.mkdir(blobDir, { recursive: true });
		const blobHash = "a".repeat(64);
		const canonicalBlob = path.join(blobDir, blobHash);
		const typedBlob = path.join(blobDir, `${blobHash}.png`);
		const blobPayload = Buffer.alloc(1024, 7);
		await Bun.write(canonicalBlob, blobPayload);
		await fs.link(canonicalBlob, typedBlob);

		const s1 = await writeOldSession("h1", 10);
		const s2 = await writeOldSession("h2", 10);
		const art1 = s1.slice(0, -".jsonl".length);
		const art2 = s2.slice(0, -".jsonl".length);
		await fs.mkdir(art1, { recursive: true });
		await fs.mkdir(art2, { recursive: true });
		const log1 = path.join(art1, "0.bash.log");
		const log2 = path.join(art2, "0.bash.log");
		await Bun.write(log1, Buffer.alloc(2048, 3));
		await fs.link(log1, log2);

		const service = new StorageMaintenanceService({ agentDir: () => tempDir, autoRun: false });
		const usage = await service.usage({ refresh: true });
		expect(usage.blobs.files).toBe(1);
		expect(usage.blobs.bytes).toBe(1024);
		expect(usage.artifacts.files).toBe(2);
		expect(usage.artifacts.bytes).toBe(2048);
	});
});
