/**
 * W540: the workspace file index moves into `<agentDir>/cache/file-index.db`.
 * A legacy root file-index.db is migrated on first use (index preserved), and
 * a corrupt legacy file rebuilds silently at the cache path.
 */
import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { isolateDaemonDirForTest } from "../helpers/daemon-dir";

isolateDaemonDirForTest("file-index-cache-", import.meta.dir, "file index cache tests");
const { DaemonSessionHost } = await import("../../src/daemon/session-host");
const { getAgentDir, getFileIndexDbPath, getLegacyFileIndexDbPath } = await import("@musepi/pi-utils");
const { FileIndexService } = await import("../../src/file-index");
const { isolateAgentDirForTest, restoreAgentDirForTest } = await import("../helpers/isolate-agent-dir");

describe("file index derived-cache location", () => {
	test("migrates a legacy root file-index.db into cache/ and keeps serving its index", async () => {
		const isolatedDir = await isolateAgentDirForTest("file-index-cache-");
		const seedDir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-fi-seed-"));
		let index: InstanceType<typeof FileIndexService> | undefined;
		let host: InstanceType<typeof DaemonSessionHost> | undefined;
		try {
			fs.writeFileSync(path.join(seedDir, "note.ts"), "export const marker = 'legacyindexrow';\n");
			const legacy = getLegacyFileIndexDbPath();
			const seed = new FileIndexService(legacy);
			await seed.scan(seedDir);
			seed.setEnabled(true);
			seed.close();
			expect(fs.existsSync(legacy)).toBe(true);

			host = new DaemonSessionHost({ cwd: isolatedDir });
			index = host.ensureFileIndex();
			expect(getFileIndexDbPath()).toBe(path.join(getAgentDir(), "cache", "file-index.db"));
			expect(fs.existsSync(getFileIndexDbPath())).toBe(true);
			expect(fs.existsSync(legacy)).toBe(false);
			expect(index.enabled).toBe(true);
			const hits = index.search("legacyindexrow");
			expect(hits.length).toBeGreaterThan(0);
			expect(hits[0]?.path.endsWith("note.ts")).toBe(true);
			// Writes (scans) now land in the new cache database.
			await index.scan(seedDir);
			expect(index.status().files).toBe(1);
		} finally {
			try {
				index?.close();
			} catch {
				// already closed
			}
			try {
				host?.dispose();
			} catch {
				// already disposed
			}
			fs.rmSync(seedDir, { recursive: true, force: true });
			await restoreAgentDirForTest(isolatedDir);
		}
	}, 60_000);

	test("rebuilds at cache/file-index.db when the legacy file is corrupt, keeping the legacy file untouched", async () => {
		const isolatedDir = await isolateAgentDirForTest("file-index-cache-");
		let index: InstanceType<typeof FileIndexService> | undefined;
		let host: InstanceType<typeof DaemonSessionHost> | undefined;
		try {
			const legacy = getLegacyFileIndexDbPath();
			fs.writeFileSync(legacy, "not a sqlite database");
			host = new DaemonSessionHost({ cwd: isolatedDir });
			index = host.ensureFileIndex();
			expect(fs.existsSync(getFileIndexDbPath())).toBe(true);
			expect(fs.readFileSync(legacy, "utf8")).toBe("not a sqlite database");
			expect(index.search("anything")).toEqual([]);
		} finally {
			try {
				index?.close();
			} catch {
				// already closed
			}
			try {
				host?.dispose();
			} catch {
				// already disposed
			}
			await restoreAgentDirForTest(isolatedDir);
		}
	}, 60_000);
});
