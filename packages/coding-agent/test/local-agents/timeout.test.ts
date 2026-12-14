import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { detectLocalAgent, VERSION_PROBE_TIMEOUT_MS } from "../../src/local-agents/detect";
import type { LocalAgentEngine } from "../../src/local-agents/registry";

/**
 * The timeout discipline end to end through the real spawn plan: a fake
 * executable that never prints must be killed at the probe budget and read
 * as versionUnknown — never hang the daemon's detection round. The budget
 * is shrunk via a runner seam (same kill/capture code, 300 ms instead of
 * the production 5 s) so the test stays fast; the production constant is
 * pinned by assertion. The fake is a bun script (a single process —
 * killing it works everywhere, unlike a .cmd shim whose shell outlives
 * the kill).
 */

const engine: LocalAgentEngine = {
	id: "sleeper",
	name: "Sleeper",
	kind: "acp",
	driver: "acp",
	badge: { glyph: "SL", ink: "muted" },
	command: "bun",
	credentialPaths: [],
};

async function withSleeperScript(run: (scriptPath: string) => Promise<void>): Promise<void> {
	const dir = mkdtempSync(path.join(tmpdir(), "musepi-fake-cli-"));
	const scriptPath = path.join(dir, "sleeper.ts");
	writeFileSync(scriptPath, "await new Promise(() => {});\n");
	try {
		await run(scriptPath);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** Same spawn+kill discipline as defaultRunVersion, at test budget. */
async function runVersionWithBudget(
	argv: readonly string[],
	budgetMs: number,
): Promise<{ stdout: string; stderr: string; ok: boolean }> {
	let proc: ReturnType<typeof Bun.spawn> | undefined;
	const timer = setTimeout(() => proc?.kill(), budgetMs);
	try {
		proc = Bun.spawn({ cmd: [...argv], stdout: "pipe", stderr: "pipe" });
		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(proc.stdout as ReadableStream).text(),
			new Response(proc.stderr as ReadableStream).text(),
			proc.exited,
		]);
		return { stdout, stderr, ok: exitCode === 0 };
	} finally {
		clearTimeout(timer);
	}
}

describe("version probe timeout", () => {
	it("production budget is the dsbot 5 s", () => {
		expect(VERSION_PROBE_TIMEOUT_MS).toBe(5_000);
	});

	it("a sleeping executable is killed at budget and reads versionUnknown", async () => {
		await withSleeperScript(async scriptPath => {
			const started = Date.now();
			const result = await detectLocalAgent(
				{ ...engine, versionArgs: ["run", scriptPath] },
				{
					pathEnv: process.env.PATH,
					homeDir: path.dirname(scriptPath),
					platform: process.platform,
					runVersion: argv => runVersionWithBudget(argv, 300),
				},
			);
			const elapsed = Date.now() - started;
			expect(result.command).toBeDefined();
			expect(result.version).toBeUndefined();
			expect(result.versionUnknown).toBe(true);
			expect(elapsed).toBeLessThan(5_000);
		});
	});
});
