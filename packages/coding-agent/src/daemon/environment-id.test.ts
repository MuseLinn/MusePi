import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { readOrCreateEnvironmentId } from "./environment-id";

const tmpDirs: string[] = [];

function makeTempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-env-id-"));
	tmpDirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of tmpDirs.splice(0)) {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

describe("readOrCreateEnvironmentId", () => {
	test("creates a valid UUID once and returns the same id on subsequent reads", () => {
		const dir = makeTempDir();
		const first = readOrCreateEnvironmentId(dir);
		const second = readOrCreateEnvironmentId(dir);
		expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
		expect(second).toBe(first);
		expect(fs.readFileSync(path.join(dir, "environment-id"), "utf8").trim()).toBe(first);
	});

	test("preserves an existing valid environment-id file", () => {
		const dir = makeTempDir();
		const existing = "11111111-2222-4333-8444-555555555555";
		fs.writeFileSync(path.join(dir, "environment-id"), `${existing}\n`);
		expect(readOrCreateEnvironmentId(dir)).toBe(existing);
	});

	test("replaces a corrupt or empty environment-id file with a fresh UUID", () => {
		const dir = makeTempDir();
		fs.writeFileSync(path.join(dir, "environment-id"), "not-a-uuid\n");
		const replaced = readOrCreateEnvironmentId(dir);
		expect(replaced).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
		expect(readOrCreateEnvironmentId(dir)).toBe(replaced);
	});
});
