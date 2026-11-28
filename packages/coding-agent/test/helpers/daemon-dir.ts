/**
 * Daemon-store isolation for suites that boot a session host.
 *
 * `session-host` freezes `JOURNAL_DIR`/`SOCKET_DIR` **once per process** from
 * `MUSEPI_DAEMON_DIR`, at module import. Bun runs every test file of a run in
 * one process, so the first suite to import `session-host` decides the store
 * for the whole run. This helper owns that decision so the suites cannot
 * disagree about it:
 *
 * - The first caller validates the inherited value (or mints a throwaway dir
 *   when unset), sets `MUSEPI_DAEMON_DIR`, and caches the result.
 * - Every later caller reuses that same dir and re-asserts its own isolation
 *   against it, instead of minting a second dir the frozen module will never
 *   see.
 *
 * That second half is the point. A per-call dir looks isolated but is a lie:
 * two suites in one process that each allocate their own dir leave the second
 * one's guard comparing its fresh dir against the first one's frozen path, and
 * the run fails even though neither suite did anything wrong.
 *
 * Two invariants:
 *
 * 1. The store is a throwaway tree, never the production `%TEMP%/musepi-daemon`
 *    — a leftover bot row there makes `createSession` hand back a dead session
 *    instead of creating one.
 * 2. The dir is never deleted from `afterAll`/`afterEach`. `session-host` has
 *    frozen it process-wide, so a later suite still needs it to exist; it is
 *    reclaimed at `process.on("exit")` instead.
 *
 * The package bunfig preload (`test/preload-daemon-isolation.ts`) normally
 * supplies a throwaway dir already. This guard covers the paths that reach a
 * suite without it — a bare repo-root `bun test`, a hand-run file — where the
 * variable is either unset or points somewhere a test must not write.
 *
 * Only `node:` builtins and `@musepi/pi-utils` are imported here. Importing
 * `src` would pull in `session-host` and freeze the dirs before a caller could
 * set them, so the caller keeps its `session-host` import dynamic:
 *
 *   const daemon = isolateDaemonDirForTest("bot-session-", import.meta.dir, "bot session tests");
 *   const { DaemonSessionHost, JOURNAL_DIR } = await import("../daemon/session-host");
 *   expect(pathIsWithin(daemon.daemonDir, JOURNAL_DIR)).toBe(true);
 */ import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathIsWithin } from "@musepi/pi-utils";

export interface IsolatedDaemonDir {
	/** Directory the daemon store is rooted at for this process. */
	daemonDir: string;
	/** True when this call minted the dir (so this process owns its cleanup). */
	ownsDir: boolean;
	/** True when a previous suite in this process had already frozen the dir. */
	shared: boolean;
}

// `Symbol.for` on globalThis, not a module-local: if Bun ever gives two test
// files separate instances of this module, a module-level variable would let
// both allocate a dir and reintroduce exactly the split this helper prevents.
// The global symbol makes "once per process" true regardless of module identity.
const FROZEN_KEY = Symbol.for("musepi.test.frozenDaemonDir");

/** The one dir this process froze, set by the first caller. */
type FrozenHolder = { [FROZEN_KEY]?: IsolatedDaemonDir };

function frozenState(): FrozenHolder {
	return globalThis as unknown as FrozenHolder;
}

/**
 * @param tempPrefix Prefix for the temp dir, used only by the first caller in
 *   the process; later callers share that dir and ignore their own prefix.
 * @param importerRoot Absolute directory of the calling test file, so the
 *   repo's `.tmp/` throwaway root resolves from that file rather than cwd.
 * @param suite Stated in the refusal message so a failed run names its file.
 */
export function isolateDaemonDirForTest(tempPrefix: string, importerRoot: string, suite: string): IsolatedDaemonDir {
	// `||` matches session-host: an empty value means unset.
	const current = process.env.MUSEPI_DAEMON_DIR || undefined;
	const holder = frozenState();
	const alreadyFrozen = holder[FROZEN_KEY];
	if (alreadyFrozen !== undefined) {
		// A previous suite already froze the store. Re-assert *our own* isolation
		// against the dir this process will actually use — and refuse to silently
		// continue if the env has drifted away from it, which would mean some
		// other code is about to point a new daemon at a store this suite did not
		// approve.
		assertThrowaway(alreadyFrozen.daemonDir, importerRoot, suite);
		if (current !== alreadyFrozen.daemonDir) {
			throw new Error(
				`MUSEPI_DAEMON_DIR changed to ${current ?? "<unset>"} after ${alreadyFrozen.daemonDir} was frozen for this process; refusing to run ${suite} against a store session-host will not use.`,
			);
		}
		return { ...alreadyFrozen, shared: true };
	}

	if (current !== undefined) assertThrowaway(current, importerRoot, suite);

	const ownDir = current === undefined ? fs.mkdtempSync(path.join(os.tmpdir(), tempPrefix)) : undefined;
	const daemonDir = ownDir ?? current!;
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

	const frozen: IsolatedDaemonDir = { daemonDir, ownsDir: ownDir !== undefined, shared: false };
	holder[FROZEN_KEY] = frozen;
	return frozen;
}

/** Refuse the production store and anything outside a throwaway root. */
function assertThrowaway(daemonDir: string, importerRoot: string, suite: string): void {
	const throwawayRoots = [os.tmpdir(), path.resolve(importerRoot, "../../../..", ".tmp")];
	const sharedDaemonDir = path.resolve(path.join(os.tmpdir(), "musepi-daemon"));
	const isThrowaway = throwawayRoots.some(root => pathIsWithin(root, daemonDir));
	if (!isThrowaway || path.resolve(daemonDir) === sharedDaemonDir) {
		throw new Error(
			`MUSEPI_DAEMON_DIR is ${daemonDir}, not a throwaway test dir; refusing to run ${suite} against it.`,
		);
	}
}
