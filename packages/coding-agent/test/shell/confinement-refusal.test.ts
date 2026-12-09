/**
 * A level that promised a boundary must never run loose.
 *
 * `resolveLaunchPrefix` throws exactly when the approval level needs confinement and this
 * host has no sandbox backend to enforce it. That throw used to be swallowed by
 * `.catch(() => [])` at the only call site, which handed the shell an empty prefix — the
 * unconfined run the throw exists to prevent. `execCommand` already refused in the same
 * situation, so the two executors disagreed about whether a boundary happened, and only
 * `bash` was wrong.
 *
 * These tests pin the refusal at the executor entry point rather than at
 * `resolveLaunchPrefix`, because the bug was in the caller: the function was correct and
 * its own doc comment said so.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resetSettingsForTest, Settings } from "@musepi/pi-coding-agent/config/settings";
import { executeBash } from "@musepi/pi-coding-agent/exec/bash-executor";
import { ConfinementRequiredError } from "@musepi/pi-coding-agent/tools/execution/confine";

/** A command the shell must spawn a process for, so the prefix actually matters. */
const EXTERNAL = process.platform === "win32" ? "cmd.exe /c ver" : "/bin/echo hello";

let tempDir: string;

beforeEach(async () => {
	tempDir = mkdtempSync(join(tmpdir(), "confinement-refusal-"));
	resetSettingsForTest();
	await Settings.init({ inMemory: true, cwd: tempDir });
});

afterEach(() => {
	resetSettingsForTest();
	rmSync(tempDir, { recursive: true, force: true });
});

describe("bash refuses a boundary it cannot enforce", () => {
	test("review mode with no sandbox backend refuses instead of running unconfined", async () => {
		// `review` maps to `workspace-write`, the one level that demands a process boundary.
		await Settings.init({ inMemory: true, cwd: tempDir });
		Settings.instance.set("tools.approvalMode", "review");

		// No `sandbox` service on the options: exactly the "plugin is not mounted" case.
		await expect(executeBash(EXTERNAL, { cwd: tempDir, timeout: 5_000 })).rejects.toBeInstanceOf(
			ConfinementRequiredError,
		);
	});

	test("the refusal names the level, so the cause is not a mystery", async () => {
		await Settings.init({ inMemory: true, cwd: tempDir });
		Settings.instance.set("tools.approvalMode", "review");

		const error = await executeBash(EXTERNAL, { cwd: tempDir, timeout: 5_000 }).catch(e => e);

		expect(error).toBeInstanceOf(ConfinementRequiredError);
		// Both halves matter: which level, and why this host could not honour it.
		expect((error as Error).message).toContain("workspace-write");
		expect((error as Error).message).toContain("cannot be enforced");
	});

	test("a mode that implies no boundary still runs, so this is not a blanket refusal", async () => {
		// The control for the two cases above: `yolo` maps to `danger-full-access`, so the
		// same missing backend is irrelevant and the command must succeed. Without this, a
		// regression that made `bash` always throw would look like a passing test suite.
		await Settings.init({ inMemory: true, cwd: tempDir });
		Settings.instance.set("tools.approvalMode", "yolo");

		const result = await executeBash(EXTERNAL, { cwd: tempDir, timeout: 15_000 });

		expect(result.exitCode).toBe(0);
	});
});
