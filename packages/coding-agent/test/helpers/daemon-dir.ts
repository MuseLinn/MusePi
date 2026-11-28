/**
 * Daemon-store isolation for suites that boot a session host.
 *
 * `session-host` freezes `JOURNAL_DIR`/`SOCKET_DIR` at import from
 * `MUSEPI_DAEMON_DIR`, so a suite must settle that variable before its first
 * (dynamic) import of the module. Two things must hold:
 *
 * 1. The store is a throwaway tree, never the production `%TEMP%/musepi-daemon`
 *    — a leftover bot row there makes `createSession` hand back a dead session
 *    instead of creating one.
 * 2. The process env is handed back exactly as it was found, so a later suite
 *    in the same Bun process does not inherit a path this one owns.
 *
 * The package bunfig preload (`test/preload-daemon-isolation.ts`) normally
 * supplies a throwaway dir already. This guard covers the paths that reach a
 * suite without it — a bare repo-root `bun test`, a hand-run file — where the
 * variable is either unset or points somewhere a test must not write.
 *
 * Usage is deliberately not a function call: the import of `session-host` has
 * to happen after the variable is set, and a dynamic `import()` keeps that
 * ordering visible at the call site. The mutable-env module is not
 * imported here (only `node:` builtins), which keeps it safe to load before
 * the harness — importing `src` early would freeze the dirs prematurely.
 *
 *   const daemon = isolateDaemonDirForTest("bot-session-", import.meta.dir);
 *   const { DaemonSessionHost, JOURNAL_DIR } = await import("../daemon/session-host");
 *   afterAll(daemon.restore);
 *
 * The returned `daemonDir` and `unwrap` are what the caller needs to boot a
 * host and read the frozen constant; `restore` is the `afterAll` hook.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathIsWithin } from "@musepi/pi-utils";

export interface IsolatedDaemonDir {
	/** Directory the daemon store is (or was already) rooted at. */
	daemonDir: string;
	/** True when this call minted the dir and therefore owns its cleanup. */
	ownsDir: boolean;
	/** Undo the env mutation; pass straight to `afterAll`. */
	restore: () => void;
}

/**
 * @param tempPrefix Prefix for the temp dir this suite mints when unset.
 * @param importerRoot Absolute directory of the calling test file, so the
 *   repo's `.tmp/` throwaway root resolves from that file rather than cwd.
 * @param suite Stated in the refusal message so a failed run names its file.
 */
export function isolateDaemonDirForTest(tempPrefix: string, importerRoot: string, suite: string): IsolatedDaemonDir {
	// `||` matches session-host: an empty value means unset.
	const previous = process.env.MUSEPI_DAEMON_DIR || undefined;
	if (previous !== undefined) {
		const throwawayRoots = [os.tmpdir(), path.resolve(importerRoot, "../../../..", ".tmp")];
		const sharedDaemonDir = path.resolve(path.join(os.tmpdir(), "musepi-daemon"));
		const isThrowaway = throwawayRoots.some(root => pathIsWithin(root, previous));
		if (!isThrowaway || path.resolve(previous) === sharedDaemonDir) {
			throw new Error(
				`MUSEPI_DAEMON_DIR is ${previous}, not a throwaway test dir; refusing to run ${suite} against it.`,
			);
		}
	}
	const ownDir = previous === undefined ? fs.mkdtempSync(path.join(os.tmpdir(), tempPrefix)) : undefined;
	const daemonDir = ownDir ?? previous!;
	process.env.MUSEPI_DAEMON_DIR = daemonDir;

	if (ownDir !== undefined) {
		// session-host has frozen JOURNAL_DIR to this dir, so later suites in the
		// same Bun process still need it to exist; reclaim it at exit rather than
		// in afterAll, where deleting it would hand them a dead path.
		process.on("exit", () => {
			try {
				fs.rmSync(ownDir, { recursive: true, force: true });
			} catch {
				// Windows may still hold SQLite/socket handles; the OS temp cleaner
				// reclaims the rest.
			}
		});
	}

	return {
		daemonDir,
		ownsDir: ownDir !== undefined,
		restore: () => {
			if (previous === undefined) delete process.env.MUSEPI_DAEMON_DIR;
			else process.env.MUSEPI_DAEMON_DIR = previous;
		},
	};
}
