/** Reclaim crash-residue sandbox ACL grants. */

import { Args, Command, Flags } from "@musepi/pi-utils/cli";
import { sandboxHelp as commandHelp } from "../cli/command-help";
import type { SandboxAction, SandboxCommandArgs } from "../cli/sandbox-cli";

const SANDBOX_ACTIONS = ["doctor"] as const;

export default class Sandbox extends Command {
	static description = commandHelp.description;
	static args = {
		action: Args.string({
			description: "doctor: revoke journaled grants whose holder died before dispose",
			required: false,
			options: [...SANDBOX_ACTIONS],
		}),
	};
	static flags = {
		json: Flags.boolean({ description: "Output one JSON document" }),
	};
	static examples = ["omp sandbox doctor", "omp sandbox doctor --json"];

	async run(): Promise<void> {
		const { args, flags } = await this.parse(Sandbox);
		const command: SandboxCommandArgs = {
			action: (args.action ?? "doctor") as SandboxAction,
			flags: { json: flags.json },
		};
		const { runSandboxCommand } = await import("../cli/sandbox-cli");
		const result = await runSandboxCommand(command);
		if (result.exitCode !== 0) process.exitCode = result.exitCode;
	}
}
