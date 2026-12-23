const { describe, expect, test } = require("bun:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { assertExtractedTreeInside, containedPath } = require("../electron/zip-extract.cjs");

describe("confined zip extract paths", () => {
	test("containedPath refuses parent traversal and symlink escape", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-zip-"));
		const outside = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-zip-out-"));
		try {
			fs.writeFileSync(path.join(root, "ok.svg"), "<svg></svg>");
			fs.writeFileSync(path.join(outside, "secret.txt"), "secret");
			fs.symlinkSync(path.join(outside, "secret.txt"), path.join(root, "glyph.svg"));

			expect(containedPath(root, "ok.svg")).toBe(fs.realpathSync(path.join(root, "ok.svg")));
			expect(containedPath(root, "../secret.txt")).toBe(null);
			expect(containedPath(root, "glyph.svg")).toBe(null);
			expect(() => assertExtractedTreeInside(root)).toThrow(/symlink escapes/);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
			fs.rmSync(outside, { recursive: true, force: true });
		}
	});
});
