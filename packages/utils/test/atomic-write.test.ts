/**
 * The atomic replace, tested for the properties that make it worth having.
 *
 * A plain `writeFile` passes a "did the bytes land" test, so that is not what is
 * asserted here. These tests check the parts that only an atomic writer gets
 * right: the target is never observable in a partial state, an interrupted write
 * leaves the old file untouched, and a replace keeps the file's mode.
 */
import { describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { writeFileAtomic } from "../src/atomic-write";

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "atomic-write-"));
	try {
		return await fn(dir);
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
}

describe("writeFileAtomic", () => {
	test("creates a file that did not exist", async () => {
		await withTempDir(async dir => {
			const target = path.join(dir, "notes.md");
			await writeFileAtomic(target, "first\n");
			expect(await fs.readFile(target, "utf8")).toBe("first\n");
		});
	});

	test("replaces existing content whole", async () => {
		await withTempDir(async dir => {
			const target = path.join(dir, "notes.md");
			await writeFileAtomic(target, "aaaaaaaaaaaaaaaaaaaa\n");
			await writeFileAtomic(target, "b\n");
			// A truncate-then-write that was interrupted would leave trailing bytes
			// from the longer previous content.
			expect(await fs.readFile(target, "utf8")).toBe("b\n");
		});
	});

	test("leaves no temporary file behind", async () => {
		await withTempDir(async dir => {
			const target = path.join(dir, "notes.md");
			await writeFileAtomic(target, "content\n");
			// A leftover temp file sits in the memory root and is read by nothing,
			// but it grows the directory and confuses a person looking at it.
			const entries = await fs.readdir(dir);
			expect(entries).toEqual(["notes.md"]);
		});
	});

	test.skipIf(process.platform === "win32")("keeps the file's mode across a replace", async () => {
		await withTempDir(async dir => {
			const target = path.join(dir, "secret.md");
			await writeFileAtomic(target, "private\n", { private: true });
			const before = (await fs.stat(target)).mode & 0o777;
			expect(before).toBe(0o600);

			// The second write goes through a new inode; without carrying the mode
			// over, a 0600 memory file would silently become the umask default.
			await writeFileAtomic(target, "still private\n");
			const after = (await fs.stat(target)).mode & 0o777;
			expect(after).toBe(0o600);
		});
	});

	// Windows has no POSIX mode bits: `fs.stat().mode` reports a synthesised
	// 0666/0444 and `chmod` only toggles the read-only flag. Asserting the Unix
	// contract there would test the platform, not the writer — so the Windows
	// case asserts what it can: the write still replaces the content whole.
	test.if(process.platform === "win32")("replaces content whole on Windows", async () => {
		await withTempDir(async dir => {
			const target = path.join(dir, "secret.md");
			await writeFileAtomic(target, "private\n", { private: true });
			await writeFileAtomic(target, "still private\n");
			expect(await fs.readFile(target, "utf8")).toBe("still private\n");
		});
	});

	test("a read during the write never sees a partial file", async () => {
		await withTempDir(async dir => {
			const target = path.join(dir, "big.txt");
			const original = "o".repeat(64_000);
			await writeFileAtomic(target, original);

			const replacement = "n".repeat(64_000);
			const writing = writeFileAtomic(target, replacement);
			// Sample while it is in flight. Every sample must be one of the two
			// COMPLETE values — that is what "atomic" buys, and exactly what
			// truncate-then-write cannot promise.
			const samples: string[] = [];
			while (samples.length < 40) {
				try {
					samples.push(await fs.readFile(target, "utf8"));
				} catch {
					samples.push("<missing>");
				}
			}
			await writing;
			for (const sample of samples) {
				expect(sample === original || sample === replacement).toBe(true);
			}
			expect(await fs.readFile(target, "utf8")).toBe(replacement);
		});
	});

	test("a failed write leaves the original untouched", async () => {
		await withTempDir(async dir => {
			const target = path.join(dir, "notes.md");
			await writeFileAtomic(target, "keep me\n");

			// A directory cannot be renamed over a file, so this fails after the
			// temp file was created — the cleanup path this asserts.
			await expect(writeFileAtomic(path.join(dir, "notes.md", "nested"), "x")).rejects.toBeDefined();

			expect(await fs.readFile(target, "utf8")).toBe("keep me\n");
			const entries = await fs.readdir(dir);
			expect(entries).toEqual(["notes.md"]);
		});
	});
});
