import { describe, expect, test } from "bun:test";
import {
	bwrapProfileArgs,
	landlockProfileArgs,
	seatbeltProfileArgs,
} from "../../src/sandbox/local/profiles";
import { asSessionId } from "../../src/sandbox/vendor/session-types";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * What each platform's confinement profile actually says.
 *
 * These arguments ARE the sandbox: no profile, no confinement. A profile that is
 * well-formed but omits the read-only root, or that spells the write allowance as a
 * deny-everything, confines nothing while looking like it does. So the assertions are on
 * the arguments themselves rather than on "confine() returned a string".
 *
 * The three modes have to be distinguishable in every profile: `read-only` and
 * `workspace-write` must differ, and `workspace-write` must name the workspace.
 */

const WORKSPACE = "/work/project";
const base = { workspaceRoot: WORKSPACE, sessionId: asSessionId("probe") };

describe("bwrap profile", () => {
	test("read-only binds the filesystem without granting a write root", () => {
		const args = bwrapProfileArgs({ ...base, mode: "read-only" });
		expect(args.join(" ")).toContain("--ro-bind");
		// No writable bind for the workspace in read-only.
		expect(args.join(" ")).not.toContain(WORKSPACE);
	});

	test("workspace-write binds the workspace writable", () => {
		const args = bwrapProfileArgs({ ...base, mode: "workspace-write" });
		const joined = args.join(" ");
		expect(joined).toContain("--bind");
		expect(joined).toContain(WORKSPACE);
	});

	test("the two modes produce different argv", () => {
		// If they were equal, the mode would be decorative.
		expect(bwrapProfileArgs({ ...base, mode: "read-only" })).not.toEqual(
			bwrapProfileArgs({ ...base, mode: "workspace-write" }),
		);
	});

	test("additional roots appear alongside the workspace", () => {
		// The roots are canonicalised for real, so they must exist: a boundary computed
		// from a path that is not there is not a boundary.
		const workspace = mkdtempSync(join(tmpdir(), "sandbox-ws-"));
		const extra = mkdtempSync(join(tmpdir(), "sandbox-extra-"));
		try {
			const args = bwrapProfileArgs({
				...base,
				workspaceRoot: workspace,
				mode: "workspace-write",
				additionalWritableRoots: [extra],
			});
			const joined = args.join(" ");
			expect(joined).toContain(workspace);
			expect(joined).toContain(extra);
		} finally {
			rmSync(workspace, { recursive: true, force: true });
			rmSync(extra, { recursive: true, force: true });
		}
	});
});

describe("landlock profile", () => {
	test("names the write rules it grants", () => {
		const args = landlockProfileArgs({ ...base, mode: "workspace-write" });
		expect(args.length).toBeGreaterThan(0);
		expect(args.join(" ")).toContain(WORKSPACE);
	});

	test("read-only grants no write rule", () => {
		expect(landlockProfileArgs({ ...base, mode: "read-only" }).join(" ")).not.toContain(WORKSPACE);
	});
});

describe("seatbelt profile", () => {
	test("denies file writes by default", () => {
		const profile = seatbeltProfileArgs({ ...base, mode: "read-only" }).join(" ");
		// Seatbelt's deny-by-default is the reason a scoped allow list means anything.
		expect(profile).toContain("(deny file-write*)");
	});

	test("workspace-write allows the workspace", () => {
		const profile = seatbeltProfileArgs({ ...base, mode: "workspace-write" }).join(" ");
		expect(profile).toContain("(allow file-write*");
		expect(profile).toContain(WORKSPACE);
	});

	test("the modes differ", () => {
		expect(seatbeltProfileArgs({ ...base, mode: "read-only" })).not.toEqual(
			seatbeltProfileArgs({ ...base, mode: "workspace-write" }),
		);
	});
});
