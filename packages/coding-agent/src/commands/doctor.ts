/** Read-only data-directory diagnostics (`musepi doctor --data`). */
import { Args, Command, Flags } from "@musepi/pi-utils/cli";
import { doctorHelp as commandHelp } from "../cli/command-help";
import { runDoctorCommand } from "../cli/data-doctor";

export default class Doctor extends Command {
	static description = commandHelp.description;
	static args = {
		action: Args.string({
			description: "data: inspect the MusePi data directory (read-only)",
			required: false,
			options: ["data"],
		}),
	};
	static flags = {
		data: Flags.boolean({ description: "Inspect the MusePi data directory (read-only)" }),
		json: Flags.boolean({ description: "Output one JSON document" }),
	};
	static examples = ["musepi doctor --data", "musepi doctor --data --json"];

	async run(): Promise<void> {
		const { args, flags } = await this.parse(Doctor);
		const result = runDoctorCommand({
			data: flags.data === true || args.action === "data",
			json: flags.json === true,
		});
		if (result.exitCode !== 0) process.exitCode = result.exitCode;
	}
}
