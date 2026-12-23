/**
 * Run MusePi as an ACP (Agent Client Protocol) server over stdio.
 *
 * Thin wrapper around the launch flow that forces `mode: "acp"` unless the
 * ACP terminal-auth flag asks the same command to open the interactive TUI.
 */

import { Command } from "@musepi/pi-utils/cli";
import type { Args as ParsedArgs } from "../cli/args";
import { acpHelp as commandHelp } from "../cli/command-help";

export default class Acp extends Command {
	static description = commandHelp.description;
	static strict = false;

	async run(): Promise<void> {
		const [{ parseArgs, reportCliUsageError }, { prepareAcpTerminalAuthArgs }, { runRootCommand }] =
			await Promise.all([import("../cli/args"), import("../modes/acp/terminal-auth"), import("../main")]);
		const { args, terminalAuth } = prepareAcpTerminalAuthArgs(this.argv);
		let parsed: ParsedArgs;
		try {
			parsed = parseArgs(args);
		} catch (error) {
			if (reportCliUsageError(error)) {
				process.exitCode = 2;
				return;
			}
			throw error;
		}
		if (!terminalAuth) {
			parsed.mode = "acp";
		}
		await runRootCommand(parsed, args);
	}
}
