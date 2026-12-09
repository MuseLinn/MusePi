/**
 * `ctx.workingDirectory` answers "which directory does this session work in" — dsh's seam.
 *
 * The bug this guards is silent: the façade's `cwd` is the directory the daemon was launched
 * from, so a plugin that resolves a relative skill root or hook config against it lands in the
 * wrong project whenever the session recorded its own directory. Nothing throws; the paths
 * simply point somewhere else. So the two properties worth locking are the resolution itself
 * and the fallback outside a session.
 */
import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import "../../src/extensibility/plugins/services/context-services";
import { runInSessionScope } from "../../src/extensibility/extensions/session-dispatch";
import type { ExtensionSessionScope } from "../../src/extensibility/extensions/types";
import { WorkingDirectoryService } from "../../src/extensibility/plugins/services/working-directory-service";

/** A scope carrying only what this seam reads: the session's directory. */
function scopeWith(cwd: string): ExtensionSessionScope {
	return {
		key: {},
		promptHostLedgers: new Map(),
		context: {} as never,
		dispose: async () => {},
		sessionManager: { getCwd: () => cwd } as never,
	};
}

describe("the workingDirectory service", () => {
	test("resolves the active session's directory, not the launch directory", () => {
		const app = new Context();
		const service = new WorkingDirectoryService(app);
		const sessionDir = join(tmpdir(), "musepi-session-dir");
		expect(runInSessionScope(scopeWith(sessionDir), () => service.get())).toBe(sessionDir);
	});

	test("falls back to the deployment default outside a session", () => {
		// A plugin's `apply` runs before any session exists; it should keep seeing the launch
		// directory rather than an empty or undefined path.
		const app = new Context();
		const service = new WorkingDirectoryService(app);
		expect(service.get()).toBe(service.defaultDirectory);
	});

	test("two sessions sharing one service read their own directories", () => {
		// The property that makes this a service rather than a field: one instance, one value per
		// dispatch scope, so concurrent sessions cannot see each other's directory.
		const app = new Context();
		const service = new WorkingDirectoryService(app);
		const first = join(tmpdir(), "musepi-first");
		const second = join(tmpdir(), "musepi-second");
		expect(runInSessionScope(scopeWith(first), () => service.get())).toBe(first);
		expect(runInSessionScope(scopeWith(second), () => service.get())).toBe(second);
	});

	test("ensure keeps an existing session directory and falls back for a vanished one", async () => {
		const app = new Context();
		const service = new WorkingDirectoryService(app);
		const live = await mkdtemp(join(tmpdir(), "musepi-live-"));
		try {
			expect(await runInSessionScope(scopeWith(live), () => service.ensure())).toBe(live);
			const gone = join(live, "removed");
			expect(await runInSessionScope(scopeWith(gone), () => service.ensure())).toBe(service.defaultDirectory);
		} finally {
			await rm(live, { recursive: true, force: true });
		}
	});
});
