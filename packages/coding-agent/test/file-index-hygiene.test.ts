import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { FileIndexService, shouldSkipIndexedFileName } from "../src/file-index/index";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) fs.rmSync(dir, { recursive: true, force: true });
	}
});

describe("FileIndexService hygiene & compaction", () => {
	it("skips generated, minified, lock, log, and binary-noise filenames", () => {
		expect(shouldSkipIndexedFileName("tool-views.generated.js")).toBe(true);
		expect(shouldSkipIndexedFileName("bundle.min.js")).toBe(true);
		expect(shouldSkipIndexedFileName("theme.min.css")).toBe(true);
		expect(shouldSkipIndexedFileName("bun.lock")).toBe(true);
		expect(shouldSkipIndexedFileName("Cargo.lock")).toBe(true);
		expect(shouldSkipIndexedFileName("session.jsonl")).toBe(true);
		expect(shouldSkipIndexedFileName("app.log")).toBe(true);
		expect(shouldSkipIndexedFileName("source.map")).toBe(true);
		expect(shouldSkipIndexedFileName("icon.svg")).toBe(true);
		expect(shouldSkipIndexedFileName("index.ts")).toBe(false);
		expect(shouldSkipIndexedFileName("README.md")).toBe(false);
	});

	it("skips noise directories, prunes deleted files, and keeps WAL truncated", async () => {
		const ws = makeTempDir("musepi-fi-ws-");
		const cacheDir = makeTempDir("musepi-fi-db-");
		const dbPath = path.join(cacheDir, "file-index.db");

		fs.mkdirSync(path.join(ws, "src"), { recursive: true });
		fs.mkdirSync(path.join(ws, ".worktrees", "wt1"), { recursive: true });
		fs.mkdirSync(path.join(ws, "release"), { recursive: true });
		fs.writeFileSync(path.join(ws, "src", "main.ts"), "export const needleAlpha = 42;\n");
		fs.writeFileSync(path.join(ws, "src", "temp.ts"), "export const needleBeta = 99;\n");
		fs.writeFileSync(path.join(ws, ".worktrees", "wt1", "dup.ts"), "export const needleNoise = 1;\n");
		fs.writeFileSync(path.join(ws, "release", "out.js"), "export const needleNoise2 = 2;\n");
		fs.writeFileSync(path.join(ws, "src", "app.generated.js"), "export const needleGen = 3;\n");

		const svc = new FileIndexService(dbPath);
		svc.setEnabled(true);
		await svc.scan(ws);
		expect(svc.status().files).toBe(2);
		expect(svc.search("needleAlpha").length).toBe(1);
		expect(svc.search("needleNoise").length).toBe(0);
		expect(svc.search("needleGen").length).toBe(0);

		// Remove one file and force a rescan (clear lastScan throttle by opening fresh instance).
		fs.rmSync(path.join(ws, "src", "temp.ts"));
		svc.close();

		const svc2 = new FileIndexService(dbPath);
		await svc2.scan(ws);
		expect(svc2.status().files).toBe(1);
		expect(svc2.search("needleBeta").length).toBe(0);
		expect(svc2.search("needleAlpha").length).toBe(1);

		const walPath = `${dbPath}-wal`;
		const walBytes = fs.existsSync(walPath) ? fs.statSync(walPath).size : 0;
		expect(walBytes).toBe(0);
		svc2.close();
	});
});
