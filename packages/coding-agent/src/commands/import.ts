/**
 * `musepi import` — import sessions from another coding-agent.
 *
 * Mirrors the GUI `import.agents → import.sources → import.session` flow
 * but runs against the foreign session stores directly (no daemon needed):
 * it scans the source agent's session directories, lists candidates, and
 * persists a chosen one under a fresh MusePi session identity via
 * `persistForeignSession`. The foreign agent never needs to be running.
 */

import { Args, Command, Flags } from "@musepi/pi-utils/cli";
import { getAgentDir } from "@musepi/pi-utils/dirs";
import { importHelp as commandHelp } from "../cli/command-help";
import type { ForeignSessionSource } from "../session/foreign-session-store";

export default class Import extends Command {
	static description = commandHelp.description;

	static args = {
		source: Args.string({
			description: "Agent to import from (list sources with --list)",
			required: false,
		}),
		id: Args.string({
			description: "Session id or path to import (required unless --list)",
			required: false,
		}),
	};

	static flags = {
		list: Flags.boolean({ char: "l", description: "List importable agent sources" }),
		sessions: Flags.boolean({ char: "s", description: "List sessions for the given source" }),
		cwd: Flags.string({ char: "c", description: "Import into a specific cwd (default session cwd)" }),
		json: Flags.boolean({ char: "j", description: "Emit machine-readable JSON" }),
	};

	static examples = [
		"musepi import --list",
		"musepi import claude --sessions",
		"musepi import musepi <session-id>",
		"musepi import --json --sessions",
	];

	async run(): Promise<void> {
		const { args, flags } = await this.parse(Import);
		const { foreignSessionSources } = await import("../session/foreign-session-import");

		if (flags.list) {
			await this.#listSources(flags.json ?? false);
			return;
		}

		const source = args.source as ForeignSessionSource | undefined;
		if (!source) {
			process.stderr.write("Missing source. Run `musepi import --list` to see available agents.\n");
			process.exitCode = 2;
			return;
		}
		if (!foreignSessionSources().includes(source)) {
			process.stderr.write(`Unknown import source: ${source}\n`);
			process.exitCode = 2;
			return;
		}

		if (flags.sessions) {
			await this.#listSessions(source, flags.json ?? false);
			return;
		}

		if (!args.id) {
			process.stderr.write(`Missing session id. Run \`musepi import ${source} --sessions\` to list candidates.\n`);
			process.exitCode = 2;
			return;
		}

		await this.#importSession(source, args.id, flags.cwd, flags.json ?? false);
	}

	async #listSources(json: boolean): Promise<void> {
		const { foreignSessionSources } = await import("../session/foreign-session-import");
		const sources = await Promise.all(
			foreignSessionSources().map(async source => ({
				source,
				name: await this.#sourceName(source),
			})),
		);
		if (json) {
			process.stdout.write(`${JSON.stringify(sources, null, 2)}\n`);
			return;
		}
		const pad = Math.max(...sources.map(s => s.source.length), 8);
		for (const { source, name } of sources) {
			process.stdout.write(`${source.padEnd(pad)} ${name}\n`);
		}
	}

	async #listSessions(source: ForeignSessionSource, json: boolean): Promise<void> {
		const { createForeignSessionStore } = await import("../session/foreign-session-import");
		const store = createForeignSessionStore(source);
		let sessions: Awaited<ReturnType<typeof store.list>>;
		try {
			sessions = await store.list();
		} catch (error) {
			process.stderr.write(`Failed to scan ${source} sessions: ${(error as Error).message}\n`);
			process.exitCode = 1;
			return;
		} finally {
			store.close?.();
		}
		if (json) {
			process.stdout.write(
				`${JSON.stringify(
					sessions.map(s => ({
						id: s.id,
						path: s.path,
						cwd: s.cwd,
						title: s.title ?? "",
						messageCount: s.messageCount ?? 0,
						modified: s.modified.toISOString(),
					})),
					null,
					2,
				)}\n`,
			);
			return;
		}
		if (sessions.length === 0) {
			process.stdout.write(`No ${source} sessions found.\n`);
			return;
		}
		process.stdout.write(`${sessions.length} session(s) from ${await this.#sourceName(source)}:\n`);
		for (const s of sessions.slice(0, 100)) {
			const count = s.messageCount ? ` (${s.messageCount} msgs)` : "";
			const title = s.title ? ` — ${s.title}` : "";
			process.stdout.write(`  ${s.id}${title}${count}\n`);
			process.stdout.write(`      path: ${s.path}\n`);
		}
	}

	async #importSession(
		source: ForeignSessionSource,
		id: string,
		cwd: string | undefined,
		json: boolean,
	): Promise<void> {
		const { createForeignSessionStore, persistForeignSession } = await import("../session/foreign-session-import");
		const store = createForeignSessionStore(source);
		let sessions: Awaited<ReturnType<typeof store.list>>;
		try {
			sessions = await store.list();
		} catch (error) {
			process.stderr.write(`Failed to scan ${source} sessions: ${(error as Error).message}\n`);
			process.exitCode = 1;
			return;
		}
		const match =
			sessions.find(s => s.path === id) ??
			sessions.find(s => s.id === id) ??
			sessions.find(s => s.path.endsWith(id));
		if (!match) {
			store.close?.();
			process.stderr.write(
				`Session not found in ${source}: ${id}. Run \`musepi import ${source} --sessions\` to list.\n`,
			);
			process.exitCode = 1;
			return;
		}

		const sessionDir = cwd ?? getAgentDir();
		process.stdout.write(`Importing ${this.#displayName(match)} from ${await this.#sourceName(source)}...\n`);
		const imported = await persistForeignSession(store, match, {
			fallbackCwd: cwd ?? getAgentDir(),
			sessionDir,
			suppressBreadcrumb: true,
		});
		store.close?.();
		const sessionFile = imported.getSessionFile();
		await imported.close();
		if (!sessionFile) {
			process.stderr.write("Failed to persist imported session.\n");
			process.exitCode = 1;
			return;
		}
		if (json) {
			process.stdout.write(`${JSON.stringify({ ok: true, source, sourceId: match.id, sessionFile })}\n`);
		} else {
			process.stdout.write(`Imported ${this.#displayName(match)} → ${sessionFile}\n`);
		}
	}

	/** Title, then first message, then id — a bare id names nothing to a reader. */
	#displayName(info: { title?: string; firstMessage?: string; id: string }): string {
		return info.title || info.firstMessage || info.id;
	}

	async #sourceName(source: ForeignSessionSource): Promise<string> {
		const { foreignSessionSourceName } = await import("../session/foreign-session-import");
		return foreignSessionSourceName(source);
	}
}
