import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
	assertWritableUnder,
	isWithinWorkspace,
	WorkspaceBoundaryError,
} from "../../../src/tools/execution/workspace-boundary";

/**
 * The workspace boundary for file tools.
 *
 * Process confinement does not reach these: a file tool hands a path to the filesystem
 * directly, never spawning a process the sandbox could wrap. Under `review` a write
 * outside the workspace would otherwise land with nothing having asked the question.
 *
 * The dangerous mistakes in a path check are the near-misses — a sibling directory that
 * shares a prefix, a `..` that escapes — so those are what the tests are built around.
 */
describe("isWithinWorkspace", () => {
	test("a path inside the workspace is inside", () => {
		expect(isWithinWorkspace("/work/project/src/a.ts", "/work/project")).toBe(true);
	});

	test("the workspace root itself is inside", () => {
		expect(isWithinWorkspace("/work/project", "/work/project")).toBe(true);
	});

	test("a SIBLING that shares a prefix is NOT inside", () => {
		// The classic prefix bug: `/work/project-other` starts with `/work/project`.
		// String-prefix comparison accepts it; `relative` does not.
		expect(isWithinWorkspace("/work/project-other/a.ts", "/work/project")).toBe(false);
	});

	test("a path that escapes with .. is outside", () => {
		expect(isWithinWorkspace("/work/project/../secrets/key", "/work/project")).toBe(false);
		expect(isWithinWorkspace("/etc/passwd", "/work/project")).toBe(false);
	});

	test("a dot-dot that stays inside is inside", () => {
		// `/work/project/src/../lib` normalises to `/work/project/lib`.
		expect(isWithinWorkspace("/work/project/src/../lib/a.ts", "/work/project")).toBe(true);
	});

	test("a deeper .. still outside", () => {
		expect(isWithinWorkspace("/work/project/a/b/../../../x", "/work/project")).toBe(false);
	});
});

describe("assertWritableUnder", () => {
	test("review refuses a write outside the workspace", () => {
		expect(() => assertWritableUnder("/etc/passwd", "/work/project", "review")).toThrow(WorkspaceBoundaryError);
	});

	test("review allows a write inside", () => {
		expect(() => assertWritableUnder("/work/project/a.ts", "/work/project", "review")).not.toThrow();
	});

	test("levels that prompt before writing are not checked here", () => {
		// `always-ask` and `write` stop at the prompt; `yolo` promises no boundary. Adding a
		// check for them would change what an existing session does.
		for (const mode of ["always-ask", "write", "yolo"] as const) {
			expect(() => assertWritableUnder("/etc/passwd", "/work/project", mode)).not.toThrow();
		}
	});

	test("the error names the path, the root and the way out", () => {
		// A refusal a person cannot act on is a dead end.
		try {
			assertWritableUnder("/etc/passwd", "/work/project", "review");
			throw new Error("should have thrown");
		} catch (error) {
			expect(error).toBeInstanceOf(WorkspaceBoundaryError);
			const boundary = error as WorkspaceBoundaryError;
			expect(boundary.code).toBe("WORKSPACE_BOUNDARY");
			expect(boundary.message).toContain("/etc/passwd");
			expect(boundary.message).toContain("/work/project");
			expect(boundary.message).toContain("yolo");
		}
	});

	test("a read-only sandbox refuses writes even inside the workspace", () => {
		expect(() => assertWritableUnder("/work/project/a.ts", "/work/project", "yolo", "read-only")).toThrow(
			WorkspaceBoundaryError,
		);
	});

	test("a workspace-write sandbox fences file tools even at yolo", () => {
		expect(() => assertWritableUnder("/etc/passwd", "/work/project", "yolo", "workspace-write")).toThrow(
			WorkspaceBoundaryError,
		);
		expect(() => assertWritableUnder("/work/project/a.ts", "/work/project", "yolo", "workspace-write")).not.toThrow();
	});

	test("any of several writable roots counts as inside", () => {
		expect(() => assertWritableUnder("/work/extra/a.ts", ["/work/project", "/work/extra"], "review")).not.toThrow();
		expect(() => assertWritableUnder("/etc/passwd", ["/work/project", "/work/extra"], "review")).toThrow(
			WorkspaceBoundaryError,
		);
	});

	test("blocks a symlink inside the workspace pointing outside", () => {
		const root = mkdtempSync(join(tmpdir(), "musepi-boundary-"));
		try {
			const ws = join(root, "ws");
			const outside = join(root, "outside");
			mkdirSync(ws, { recursive: true });
			mkdirSync(outside, { recursive: true });
			writeFileSync(join(outside, "bot.json"), "{}");
			const link = join(ws, "escape");
			symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
			expect(isWithinWorkspace(join(link, "bot.json"), ws)).toBe(false);
			expect(isWithinWorkspace(join(link, "new-file.json"), ws)).toBe(false);
			expect(() => assertWritableUnder(join(link, "bot.json"), ws, "review")).toThrow(WorkspaceBoundaryError);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

void isAbsolute;
