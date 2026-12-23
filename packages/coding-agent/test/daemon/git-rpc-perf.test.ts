/**
 * Git RPC performance contracts: remaining spawnSync paths froze the daemon
 * event loop, and `runGit` left its kill-guard timer armed after git exited.
 */
import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { runGit } from "../../src/daemon/git-runner";
import { GitService } from "../../src/daemon/services/git-service";

async function tmpRepo(): Promise<string> {
	const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "daemon-git-perf-"));
	const run = (args: string[]): void => {
		const res = Bun.spawnSync({ cmd: ["git", ...args], cwd: dir, stdout: "pipe", stderr: "pipe" });
		if (res.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${res.stderr.toString()}`);
	};
	run(["init", "-q", "-b", "main"]);
	run(["config", "user.email", "t@t"]);
	run(["config", "user.name", "t"]);
	await fs.promises.writeFile(path.join(dir, "a.txt"), "hi");
	run(["add", "a.txt"]);
	run(["commit", "-q", "-m", "init"]);
	run(["branch", "feature/x"]);
	return dir;
}

describe("git RPC event-loop and timer contracts", () => {
	test.skipIf(process.platform === "win32")(
		"git.branches, git.identity, and git.checkout do not stall a concurrent timer",
		async () => {
			const realGit = Bun.which("git");
			if (!realGit) throw new Error("git is required for this test");
			const repo = await tmpRepo();
			const shimDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "daemon-git-shim-"));
			const shim = path.join(shimDir, "git");
			await fs.promises.writeFile(shim, `#!/bin/sh\nsleep 0.25\nexec ${JSON.stringify(realGit)} "$@"\n`);
			await fs.promises.chmod(shim, 0o755);

			const probe = `
			import { GitService } from ${JSON.stringify(path.join(import.meta.dir, "../../src/daemon/services/git-service.ts"))};
			const dir = process.env.REPO;
			const service = new GitService({ cwd: () => dir });
			async function measure(label, fn) {
				let timerFiredAt = -1;
				const t0 = performance.now();
				const timer = setTimeout(() => { timerFiredAt = performance.now() - t0; }, 20);
				await fn();
				const elapsed = performance.now() - t0;
				await Bun.sleep(40);
				clearTimeout(timer);
				return { label, elapsedMs: Math.round(elapsed), timerFiredAtMs: Math.round(timerFiredAt) };
			}
			const rows = [];
			rows.push(await measure("branches", () => service.branches({ cwd: dir })));
			rows.push(await measure("identity", () => service.identity({ cwd: dir })));
			rows.push(await measure("checkout", () => service.checkout({ cwd: dir, branch: "feature/x" })));
			console.log(JSON.stringify(rows));
		`;
			const proc = Bun.spawn({
				cmd: ["bun", "-e", probe],
				cwd: path.join(import.meta.dir, "../.."),
				stdout: "pipe",
				stderr: "pipe",
				env: { ...process.env, PATH: `${shimDir}:${process.env.PATH ?? ""}`, REPO: repo },
			});
			const [exit, stdout, stderr] = await Promise.all([
				proc.exited,
				new Response(proc.stdout).text(),
				new Response(proc.stderr).text(),
			]);
			expect(exit).toBe(0);
			if (exit !== 0) throw new Error(stderr);
			const rows = JSON.parse(stdout) as Array<{ label: string; elapsedMs: number; timerFiredAtMs: number }>;
			expect(rows).toHaveLength(3);
			for (const row of rows) {
				expect(row.elapsedMs).toBeGreaterThan(200);
				// A 20ms timer must fire while git is still running. spawnSync
				// delayed the same timer until the RPC finished (~250–1500ms).
				expect(row.timerFiredAtMs).toBeGreaterThanOrEqual(0);
				expect(row.timerFiredAtMs).toBeLessThan(120);
			}
		},
	);

	test("runGit clears its kill-guard timer after git exits", async () => {
		const repo = await tmpRepo();
		const started = performance.now();
		const res = await runGit(repo, ["rev-parse", "--is-inside-work-tree"], 20_000);
		expect(res.exitCode).toBe(0);
		expect(res.stdout.trim()).toBe("true");
		// The call itself is fast; a leaked 20s guard would pin this test
		// until the suite timeout.
		expect(performance.now() - started).toBeLessThan(5_000);
	}, 5_000);

	test("git.branches and git.identity keep their previous payloads", async () => {
		const repo = await tmpRepo();
		const service = new GitService({ cwd: () => repo });
		const branches = (await service.branches({ cwd: repo })) as { current: string | null; branches: string[] };
		expect(branches).toEqual({ current: "main", branches: ["feature/x", "main"] });
		const identity = (await service.identity({ cwd: repo })) as {
			name: string | null;
			email: string | null;
			source: string;
		};
		expect(identity.name).toBe("t");
		expect(identity.email).toBe("t@t");
		expect(identity.source).toBe("local");
		const checkout = (await service.checkout({ cwd: repo, branch: "feature/x" })) as { ok?: boolean };
		expect(checkout.ok).toBe(true);
	});
});
