/**
 * Root command for the coding agent CLI.
 */

import { Command } from "@musepi/pi-utils/cli";
import type { Args as ParsedArgs } from "../cli/args";
import { launchHelp } from "./launch-help";

export default class Index extends Command {
	static description = launchHelp.description;
	static hidden = launchHelp.hidden;
	static args = launchHelp.args;
	static flags = launchHelp.flags;
	static examples = launchHelp.examples;

	static strict = false;

	async run(): Promise<void> {
		const [{ parseArgs, reportCliUsageError }, { prepareAcpTerminalAuthArgs }, { runRootCommand }] =
			await Promise.all([import("../cli/args"), import("../modes/acp/terminal-auth"), import("../main")]);
		const { args } = prepareAcpTerminalAuthArgs(this.argv);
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
		await runRootCommand(parsed, args);
	}
}
