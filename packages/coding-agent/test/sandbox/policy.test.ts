import { describe, expect, test } from "bun:test";
import { resolveSandboxPolicy } from "../../src/sandbox/policy/resolve";
import { asSessionId } from "../../src/sandbox/vendor/session-types";
import { workspaceWritableRoots, writableRoots } from "../../src/sandbox/seam/roots";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BASE = { defaultMode: "workspace-write" as const, workspaceRoot: "/work/project" };

/**
 * Which policy a call runs under.
 *
 * Three sources, in order: an explicitly approved mode, the session's own mode, the
 * deployment default. Getting this order wrong is how an approved escalation silently
 * does not apply — or worse, how a session default overrides a deliberate approval.
 */
describe("resolveSandboxPolicy", () => {
	test("an explicit mode outranks the session's", () => {
		const policy = resolveSandboxPolicy(BASE, {
			mode: "read-only",
			session: { id: asSessionId("s1"), cwd: "/work/project", mode: "workspace-write" },
		});
		expect(policy.mode).toBe("read-only");
	});

	test("the session's mode outranks the default", () => {
		const policy = resolveSandboxPolicy(BASE, {
			session: { id: asSessionId("s1"), cwd: "/work/project", mode: "read-only" },
		});
		expect(policy.mode).toBe("read-only");
	});

	test("with neither, the deployment default applies", () => {
		expect(resolveSandboxPolicy(BASE).mode).toBe("workspace-write");
		expect(resolveSandboxPolicy(BASE, { session: { id: asSessionId("s1") } }).mode).toBe("workspace-write");
	});

	test("the session's directory is the writable boundary when it has one", () => {
		const policy = resolveSandboxPolicy(BASE, { session: { id: asSessionId("s1"), cwd: "/work/other" } });
		expect(policy.workspaceRoot).toBe("/work/other");
	});

	test("a session without a directory falls back to the configured root", () => {
		expect(resolveSandboxPolicy(BASE, { session: { id: asSessionId("s1") } }).workspaceRoot).toBe("/work/project");
	});

	test("a relative root is refused, not silently resolved", () => {
		// The boundary must not depend on where the process was started.
		expect(() => resolveSandboxPolicy({ defaultMode: "workspace-write", workspaceRoot: "relative/path" })).toThrow();
		expect(() =>
			resolveSandboxPolicy(BASE, { session: { id: asSessionId("s1"), cwd: "relative" } }),
		).toThrow();
	});

	test("extra roots merge and dedupe", () => {
		const policy = resolveSandboxPolicy(
			{ ...BASE, additionalWritableRoots: ["/tmp/a"] },
			{ additionalWritableRoots: ["/tmp/a", "/tmp/b"] },
		);
		expect(policy.additionalWritableRoots).toEqual(["/tmp/a", "/tmp/b"]);
	});

	test("no extra roots means the field is absent, not empty", () => {
		// An empty array would read as "grant nothing extra" to some backends and as
		// "no additions" to others; absence is the unambiguous spelling.
		expect(resolveSandboxPolicy(BASE).additionalWritableRoots).toBeUndefined();
	});
});

describe("writable roots", () => {
	test("read-only grants nothing, whatever the roots say", () => {
		const policy = resolveSandboxPolicy(
			{ defaultMode: "read-only", workspaceRoot: "/work/project", additionalWritableRoots: ["/tmp/a"] },
		);
		expect(writableRoots(policy)).toEqual([]);
		expect(workspaceWritableRoots(policy)).toEqual([]);
	});

	test("danger-full-access is not a set of roots", () => {
		// It means "unconfined"; pretending it has a root list would invite a caller to
		// treat it as a wide allowance rather than as no confinement at all.
		const policy = resolveSandboxPolicy({ defaultMode: "danger-full-access", workspaceRoot: "/work/project" });
		expect(writableRoots(policy)).toEqual([]);
	});

	test("workspace-write includes the workspace and the extra roots", () => {
		// `writableRoots` canonicalises for real, so the roots must exist: a boundary
		// computed from a path that is not there is not a boundary.
		const realRoot = mkdtempSync(join(tmpdir(), "sandbox-roots-"));
		const extra = mkdtempSync(join(tmpdir(), "sandbox-extra-"));
		try {
			const policy = resolveSandboxPolicy({
				defaultMode: "workspace-write",
				workspaceRoot: realRoot,
				additionalWritableRoots: [extra],
			});
			const roots = writableRoots(policy);
			// Each granted directory contributes its given path AND its canonical one, so a
			// symlinked temp dir is writable through either spelling.
			expect(roots.length).toBeGreaterThanOrEqual(2);
			const base = (p: string) => p.split(/[\\\\/]/).pop()!;
			expect(roots.some(root => root.includes(base(realRoot)))).toBe(true);
			expect(roots.some(root => root.includes(base(extra)))).toBe(true);
		} finally {
			rmSync(realRoot, { recursive: true, force: true });
			rmSync(extra, { recursive: true, force: true });
		}
	});
});
