import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import { AclWriteGrant } from "../src/grant";
import { AclSandbox, cleanupGrantResidue, tempWriteSid, workspaceWriteSid } from "../src/index";

function icaclsText(path: string): string {
	return execFileSync("icacls", [path], { encoding: "utf8" });
}

/**
 * The Windows backend, on the platform it exists for.
 *
 * This is the rung that decides whether the port is real. It drives Win32 through koffi
 * to build a restricted token and spawn a child under it, so it either confines or fails —
 * there is no "looks fine" middle ground.
 *
 * The decisive case is the last one: a confined child tries to write OUTSIDE its allowed
 * directory and must be refused by the OS. Everything else here pins the construction
 * rules, which are the things that would let a policy silently mean something else.
 *
 * Skipped off win32 rather than mocked: a mocked restricted token would prove nothing
 * about whether this host can produce a real one.
 */
const onWindows = process.platform === "win32";

describe.skipIf(!onWindows)("AclSandbox on Windows", () => {
	test("read-only rejects write SIDs rather than silently ignoring them", () => {
		const workspace = mkdtempSync(join(tmpdir(), "acl-ro-"));
		try {
			expect(
				() =>
					new AclSandbox({
						mode: "read-only",
						writableDirs: [workspace],
						writeSid: workspaceWriteSid(workspace),
					}),
			).toThrow(/read-only does not accept write SIDs/);
		} finally {
			rmSync(workspace, { recursive: true, force: true });
		}
	});

	test("workspace-write demands a write SID", () => {
		const workspace = mkdtempSync(join(tmpdir(), "acl-ww-"));
		try {
			expect(
				() =>
					new AclSandbox({
						mode: "workspace-write",
						writableDirs: [workspace],
						tempDir: null,
					}),
			).toThrow(/requires a write SID/);
		} finally {
			rmSync(workspace, { recursive: true, force: true });
		}
	});

	test("a writable dir that does not exist is refused", () => {
		expect(
			() =>
				new AclSandbox({
					mode: "read-only",
					writableDirs: ["C:/definitely-not-here-" + Date.now()],
				}),
		).toThrow(/does not exist or is not a directory/);
	});

	test("the workspace SID is stable for a path and differs between paths", () => {
		// The SID is the workspace's identity: two sessions in one workspace must share the
		// same ACE, and two workspaces must not.
		const a = mkdtempSync(join(tmpdir(), "acl-sid-a-"));
		const b = mkdtempSync(join(tmpdir(), "acl-sid-b-"));
		try {
			expect(workspaceWriteSid(a)).toBe(workspaceWriteSid(a));
			expect(workspaceWriteSid(a)).not.toBe(workspaceWriteSid(b));
		} finally {
			rmSync(a, { recursive: true, force: true });
			rmSync(b, { recursive: true, force: true });
		}
	});

	test("the temp write SID differs per directory", () => {
		// A temp capability belongs to one directory: sharing it between sessions would let
		// one session write into another's private temp space.
		const a = mkdtempSync(join(tmpdir(), "acl-temp-a-"));
		const b = mkdtempSync(join(tmpdir(), "acl-temp-b-"));
		try {
			expect(tempWriteSid(a)).not.toBe(tempWriteSid(b));
			expect(tempWriteSid(a)).toBe(tempWriteSid(a));
		} finally {
			rmSync(a, { recursive: true, force: true });
			rmSync(b, { recursive: true, force: true });
		}
	});

	test("a grant refuses an overly broad shallow root", () => {
		const grant = AclWriteGrant.create(tempWriteSid(join(tmpdir(), "acl-guard-probe")));
		try {
			expect(() => grant.add(join(parse(tmpdir()).root, "acl-shallow-probe"), true)).toThrow(/overly broad/);
		} finally {
			grant.dispose();
		}
	});

	test("dispose keeps the standing workspace grant and revokes the temp grant", () => {
		const dir = mkdtempSync(join(tmpdir(), "acl-revoke-"));
		const tempDir = mkdtempSync(join(tmpdir(), "acl-revoke-temp-"));
		const sid = workspaceWriteSid(dir);
		const tempSid = tempWriteSid(tempDir);
		const grant = AclWriteGrant.create(sid);
		const tempGrant = AclWriteGrant.create(tempSid);
		try {
			grant.add(dir, true);
			tempGrant.add(tempDir);
			expect(icaclsText(dir)).toContain(sid);
			expect(icaclsText(tempDir)).toContain(tempSid);
			grant.dispose();
			tempGrant.dispose();
			// Standing workspace ACE + Low label survive dispose (the reuse
			// cache, matching upstream DSH); the temp grant is fully revoked.
			const afterDir = icaclsText(dir);
			expect(afterDir).toContain(sid);
			expect(afterDir).toContain("Low Mandatory");
			expect(icaclsText(tempDir)).not.toContain(tempSid);
		} finally {
			rmSync(dir, { recursive: true, force: true });
			rmSync(tempDir, { recursive: true, force: true });
		}
	});

	test("grant residue cleanup drops entries whose path no longer exists", () => {
		const journal = join(tmpdir(), `acl-journal-${Date.now()}.jsonl`);
		const previous = process.env["MUSPEI_GRANT_JOURNAL_PATH"];
		process.env["MUSPEI_GRANT_JOURNAL_PATH"] = journal;
		try {
			writeFileSync(
				journal,
				`${JSON.stringify({ event: "grant", path: join(tmpdir(), "acl-gone-dir"), sid: "S-1-4-1-2", ts: new Date().toISOString() })}\n`,
			);
			expect(cleanupGrantResidue()).toEqual({ revoked: 1, retained: 0 });
			expect(cleanupGrantResidue()).toEqual({ revoked: 0, retained: 0 });
		} finally {
			if (previous === undefined) delete process.env["MUSPEI_GRANT_JOURNAL_PATH"];
			else process.env["MUSPEI_GRANT_JOURNAL_PATH"] = previous;
			rmSync(journal, { force: true });
		}
	});

	test("grant residue cleanup retains entries whose holder is still alive", () => {
		const journal = join(tmpdir(), `acl-journal-alive-${Date.now()}.jsonl`);
		const previous = process.env["MUSPEI_GRANT_JOURNAL_PATH"];
		process.env["MUSPEI_GRANT_JOURNAL_PATH"] = journal;
		try {
			writeFileSync(
				journal,
				`${JSON.stringify({ event: "grant", path: tmpdir(), sid: "S-1-4-1-2", ts: new Date().toISOString(), pid: process.pid })}\n`,
			);
			expect(cleanupGrantResidue()).toEqual({ revoked: 0, retained: 1 });
		} finally {
			if (previous === undefined) delete process.env["MUSPEI_GRANT_JOURNAL_PATH"];
			else process.env["MUSPEI_GRANT_JOURNAL_PATH"] = previous;
			rmSync(journal, { force: true });
		}
	});

	test("init() builds a real restricted token through koffi", async () => {
		// The port hinges on this: koffi must reach CreateRestrictedToken and produce a
		// handle. A failure here means the backend cannot confine at all.
		const sandbox = new AclSandbox({ mode: "read-only", writableDirs: [] });
		try {
			await sandbox.init();
		} finally {
			sandbox.dispose();
		}
	});

	test("a confined child cannot write outside its allowed directory", async () => {
		// The end-to-end claim: the OS refuses the write. If this passes, the sandbox is
		// real; if it throws somewhere earlier, the backend is not usable here.
		const workspace = mkdtempSync(join(tmpdir(), "acl-ws-"));
		const outside = join(tmpdir(), `acl-outside-${Date.now()}.txt`);
		const sandbox = new AclSandbox({
			mode: "workspace-write",
			writableDirs: [workspace],
			writeSid: workspaceWriteSid(workspace),
			tempDir: null,
		});
		try {
			await sandbox.init();
			const child = sandbox.spawn({
				command: "cmd.exe",
				args: ["/c", `echo probe> "${outside}"`],
			});
			// The write must NOT land. Either the child refuses or the file stays absent.
			const result = await child.wait();
			expect(result.exitCode).not.toBe(0);
			expect(existsSync(outside)).toBe(false);
		} finally {
			sandbox.dispose();
			rmSync(workspace, { recursive: true, force: true });
			rmSync(outside, { force: true });
		}
	}, 30_000);
});
