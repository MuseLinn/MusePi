/**
 * Run on-disk storage maintenance.
 */

import { Command, Flags } from "@musepi/pi-utils/cli";
import { gcHelp as commandHelp } from "../cli/command-help";
import type { GcCommandArgs } from "../cli/gc-cli";

export default class Gc extends Command {
	static description = commandHelp.description;
	static flags = {
		apply: Flags.boolean({ description: "Apply changes (default is dry-run)" }),
		json: Flags.boolean({ description: "Output JSON" }),
		"agent-dir": Flags.string({ description: "Agent directory to maintain" }),
		blobs: Flags.boolean({ description: "Sweep unreferenced blobs" }),
		compress: Flags.boolean({ description: "Compress cold sessions and artifacts in place with Zstandard" }),
		spills: Flags.boolean({ description: "Delete expired numeric tool spill logs" }),
		archive: Flags.boolean({ description: "Archive cold sessions" }),
		wal: Flags.boolean({ description: "Checkpoint history/model/stats database WAL files and reclaim free pages" }),
		reports: Flags.boolean({ description: "Delete expired report bundles" }),
		logs: Flags.boolean({ description: "Delete expired completed-process logs" }),
		"tmp-sessions": Flags.boolean({ description: "Archive stale -tmp-* session directories" }),
		"compress-after-days": Flags.integer({ description: "Minimum session/artifact age before zstd compression" }),
		"compress-min-bytes": Flags.integer({ description: "Minimum file size in bytes before zstd compression" }),
		"spill-retention-days": Flags.integer({ description: "Tool spill log retention in days (0 keeps all)" }),
		"cold-archive-after-days": Flags.integer({ description: "Minimum session age before archiving" }),
		"retain-newest-global": Flags.integer({ description: "Always keep this many newest sessions active" }),
		"retain-newest-per-cwd": Flags.integer({ description: "Always keep this many newest sessions per cwd active" }),
		"report-retention-days": Flags.integer({ description: "Report-bundle retention in days (0 keeps all)" }),
		"log-retention-days": Flags.integer({ description: "Process-log retention in days (0 keeps all)" }),
		"tmp-session-retention-hours": Flags.integer({
			description: "Minimum age of -tmp-* session directories before archiving (0 keeps all)",
		}),
	};

	async run(): Promise<void> {
		const { flags } = await this.parse(Gc);
		const cmd: GcCommandArgs = {
			flags: {
				apply: flags.apply,
				json: flags.json,
				agentDir: flags["agent-dir"],
				blobs: flags.blobs,
				compress: flags.compress,
				spills: flags.spills,
				archive: flags.archive,
				wal: flags.wal,
				reports: flags.reports,
				logs: flags.logs,
				tmpSessions: flags["tmp-sessions"],
				compressAfterDays: flags["compress-after-days"],
				compressMinBytes: flags["compress-min-bytes"],
				spillRetentionDays: flags["spill-retention-days"],
				coldArchiveAfterDays: flags["cold-archive-after-days"],
				retainNewestGlobal: flags["retain-newest-global"],
				retainNewestPerCwd: flags["retain-newest-per-cwd"],
				reportRetentionDays: flags["report-retention-days"],
				logRetentionDays: flags["log-retention-days"],
				tmpSessionRetentionHours: flags["tmp-session-retention-hours"],
			},
		};
		const { collectGcErrors, runGcCommand } = await import("../cli/gc-cli");
		const result = await runGcCommand(cmd);
		const errors = collectGcErrors(result);
		if (errors.length > 0) {
			process.stderr.write(
				`GC completed with ${errors.length} error${errors.length === 1 ? "" : "s"}:\n${errors.map(error => `- ${error}`).join("\n")}\n`,
			);
			process.exitCode = 1;
		}
	}
}
