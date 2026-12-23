import { Args, Command, Flags } from "@musepi/pi-utils/cli";
import { tinyModelsHelp as commandHelp } from "../cli/command-help";
import type { TinyModelsAction, TinyModelsCommandArgs } from "../cli/tiny-models-cli";

const ACTIONS: TinyModelsAction[] = ["download", "list"];

export default class TinyModels extends Command {
	static description = commandHelp.description;
	static args = {
		action: Args.string({
			description: "Action to perform",
			required: false,
			options: ACTIONS,
		}),
		model: Args.string({
			description: "Model key, or all",
			required: false,
		}),
	};

	static flags = {
		json: Flags.boolean({ description: "Output JSON" }),
	};

	async run(): Promise<void> {
		const { args, flags } = await this.parse(TinyModels);
		const command: TinyModelsCommandArgs = {
			action: (args.action ?? "download") as TinyModelsAction,
			model: args.model,
			flags: {
				json: flags.json,
			},
		};
		const { runTinyModelsCommand } = await import("../cli/tiny-models-cli");
		await runTinyModelsCommand(command);
	}
}
