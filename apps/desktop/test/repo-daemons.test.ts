import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
// repo-daemons.mjs is a dev-loop script (outside tsconfig include), untyped.
// @ts-expect-error — untyped ESM script module (scripts/, outside tsconfig include)
import { isRepoDaemonCommandLine, REPO_ROOT, watchDaemonSources } from "../scripts/repo-daemons.mjs";

/**
 * Repo-daemon matching + the dev watcher behind desktop:dev's daemon
 * hot-restart. The matcher is the safety boundary of the sweep: it must
 * match this checkout's `cli.ts serve` processes and nothing else (packaged
 * daemons, PATH binaries, other checkouts are never touched).
 */
describe("isRepoDaemonCommandLine", () => {
	it("matches this checkout's dev daemon command line", () => {
		const cli = path.join(REPO_ROOT, "packages", "coding-agent", "src", "cli.ts");
		expect(isRepoDaemonCommandLine(`bun "${cli}" serve --port 8300 --parent-pid 42`)).toBe(true);
		expect(isRepoDaemonCommandLine(`bun ${cli} serve --port 8300`)).toBe(true);
	});

	it("rejects packaged/PATH daemons and unrelated processes", () => {
		expect(isRepoDaemonCommandLine(`C:\\Program Files\\MusePi\\musepi.exe serve --port 8300`)).toBe(false);
		expect(isRepoDaemonCommandLine(`bun /other/checkout/packages/coding-agent/src/cli.ts serve --port 8300`)).toBe(
			false,
		);
		expect(isRepoDaemonCommandLine(`bun ${REPO_ROOT}/packages/coding-agent/src/cli.ts --version`)).toBe(false);
		expect(isRepoDaemonCommandLine("electron.exe .")).toBe(false);
	});
});

describe("watchDaemonSources", () => {
	const tempDirs: string[] = [];
	afterEach(async () => {
		for (const dir of tempDirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
	});

	it("fires when a daemon source file changes, and only once per burst", async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-daemon-watch-"));
		tempDirs.push(root);
		const srcDir = path.join(root, "packages", "coding-agent", "src");
		await fs.mkdir(srcDir, { recursive: true });
		const file = path.join(srcDir, "cli.ts");
		await fs.writeFile(file, "v1");

		let fires = 0;
		const stop = watchDaemonSources(
			root,
			() => {
				fires++;
			},
			30,
		);
		try {
			// Baseline: untouched tree must not fire.
			await new Promise(r => setTimeout(r, 150));
			expect(fires).toBe(0);

			await fs.writeFile(file, "v2 changed");
			const deadline = Date.now() + 3000;
			while (fires === 0 && Date.now() < deadline) await new Promise(r => setTimeout(r, 25));
			expect(fires).toBe(1);

			// Cooldown: an immediate second edit inside the window is absorbed
			// into the same restart burst (baseline already advanced).
			await fs.writeFile(file, "v3 changed again");
			await new Promise(r => setTimeout(r, 200));
			expect(fires).toBe(1);
		} finally {
			stop();
		}
	});
});
