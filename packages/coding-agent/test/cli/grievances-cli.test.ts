import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * The grievances CLI is the surviving local surface after the auto-QA chain
 * was removed: list and clean are pure local reads/deletes, and push refuses
 * loudly when no endpoint is configured. Each step runs in its own process
 * (the CLI handlers close the shared DB handle on exit, by design for
 * one-shot commands), against a temp PI_CONFIG_DIR.
 */

function runCli(configDir: string, code: string): { stdout: string; stderr: string; exitCode: number } {
	const cliUrl = pathToFileURL(join(import.meta.dir, "../../src/cli/grievances-cli.ts")).href;
	const script = code.replaceAll("__CLI_URL__", JSON.stringify(cliUrl));
	const proc = Bun.spawnSync([process.execPath, "-e", script], {
		env: { ...process.env, PI_CONFIG_DIR: configDir },
	});
	return {
		stdout: proc.stdout.toString(),
		stderr: proc.stderr.toString(),
		exitCode: proc.exitCode ?? 1,
	};
}

function seedDb(configDir: string): void {
	mkdirSync(configDir, { recursive: true });
	const db = new Database(join(configDir, "autoqa.db"), { create: true });
	db.exec(`
		CREATE TABLE IF NOT EXISTS grievances (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			model TEXT NOT NULL,
			version TEXT NOT NULL,
			tool TEXT NOT NULL,
			report TEXT NOT NULL,
			created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
			pushed INTEGER NOT NULL DEFAULT 0
		);
	`);
	db.prepare("INSERT INTO grievances (model, version, tool, report) VALUES (?, ?, ?, ?)").run(
		"test-model",
		"1.0.0",
		"read",
		"selector dropped a line",
	);
	db.close();
}

describe("grievances CLI (local surface)", () => {
	it("lists recorded grievances as JSON", () => {
		const configDir = mkdtempSync(join(tmpdir(), "grievances-cli-"));
		seedDb(configDir);
		const out = runCli(
			configDir,
			`const { listGrievances } = await import(__CLI_URL__); await listGrievances({ limit: 10, json: true });`,
		);
		expect(out.exitCode).toBe(0);
		const rows = JSON.parse(out.stdout) as Array<{ tool: string; report: string }>;
		expect(rows).toEqual([expect.objectContaining({ tool: "read", report: "selector dropped a line" })]);
	});

	it("cleans every grievance", () => {
		const configDir = mkdtempSync(join(tmpdir(), "grievances-cli-"));
		seedDb(configDir);
		const out = runCli(
			configDir,
			`const { cleanGrievances } = await import(__CLI_URL__); await cleanGrievances({ all: true, json: true });`,
		);
		expect(out.exitCode).toBe(0);
		expect(JSON.parse(out.stdout)).toEqual({ deleted: 1 });

		const list = runCli(
			configDir,
			`const { listGrievances } = await import(__CLI_URL__); await listGrievances({ limit: 10, json: true });`,
		);
		expect(JSON.parse(list.stdout)).toEqual([]);
	});

	it("push with no endpoint configured fails explicitly instead of shipping anywhere", () => {
		const configDir = mkdtempSync(join(tmpdir(), "grievances-cli-"));
		seedDb(configDir);
		const out = runCli(
			configDir,
			`const { pushGrievances } = await import(__CLI_URL__); await pushGrievances({}); console.log("exitCode=" + process.exitCode);`,
		);
		expect(out.stderr).toContain("no endpoint configured");
		expect(out.stdout).toContain("exitCode=1");
	});
});
