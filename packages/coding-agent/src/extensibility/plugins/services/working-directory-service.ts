/**
 * `workingDirectory` as a Cordis service — dsh's seam for "the directory this session works in".
 *
 * dsh declares `ctx.workingDirectory` (`WorkingDirectoryService`) and every path-taking
 * capability resolves through it: `ensure(agent)` when a tool runs, `get(session)` when a reader
 * needs the directory. A Session keeps one directory — relative paths resolve from it, and the
 * write boundary, file views, and discovery all follow it. Only a host move changes it, which is
 * recorded as `workspace-root/change` and projected per session.
 *
 * MusePi already records each session's directory (`SessionHeader.cwd`, plus
 * `additionalDirectories`), but the façade handed plugins the daemon's fixed cwd, so in a
 * multi-session daemon a plugin's skill roots or hook configs resolved against the launch
 * directory instead of the session's. Resolving through `currentSessionScope()` fixes that
 * without changing what a single-session daemon sees.
 *
 * The session argument dsh carries on each call is implicit here: the dispatch scope names the
 * session the current handler runs for. That scope is the same one `systemPrompt.host` uses, so
 * one plugin instance may serve several sessions and still read the right directory.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import { getProjectDir } from "@musepi/pi-utils";
import { currentSessionScope } from "../../extensions/session-dispatch";

/** The `workingDirectory` service a plugin resolves. */
export class WorkingDirectoryService extends Service {
	/**
	 * Deployment default for sessions that carry no directory of their own.
	 *
	 * dsh calls this `defaultDirectory`; it is read once at mount, like the configured fallback
	 * there, so a later `chdir` by another part of the process does not silently move every
	 * session that never recorded one.
	 */
	readonly defaultDirectory: string;

	constructor(ctx: Context) {
		super(ctx, "workingDirectory");
		this.defaultDirectory = getProjectDir();
	}

	/**
	 * The directory the active session works in.
	 *
	 * Outside a session (plugin `apply`, host-level listeners) there is no session directory, so
	 * this falls back to {@link defaultDirectory} — the launch directory, which is what those
	 * callers used before this seam existed.
	 */
	get(): string {
		return currentSessionScope()?.sessionManager?.getCwd() ?? this.defaultDirectory;
	}

	/**
	 * The directory, guaranteed to exist on disk.
	 *
	 * dsh validates here and can recover a deleted directory from the session record; MusePi only
	 * needs the validation half today, so a vanished directory falls back to the deployment
	 * default rather than failing every caller that merely wanted to resolve a path.
	 */
	async ensure(): Promise<string> {
		const directory = this.get();
		const { directoryExists } = await import("@musepi/pi-utils");
		return (await directoryExists(directory)) ? directory : this.defaultDirectory;
	}
}
