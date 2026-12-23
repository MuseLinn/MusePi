/**
 * Show what the read tool will return for a path, URL, or internal URI.
 */

import { Args, Command } from "@musepi/pi-utils/cli";
import { readHelp as commandHelp } from "../cli/command-help";
import type { ReadCommandArgs } from "../cli/read-cli";

export default class Read extends Command {
	static description = commandHelp.description;
	static args = {
		path: Args.string({
			description:
				"Path, URL, or internal URI to read (append :sel for line ranges or raw mode, e.g. src/foo.ts:50-100)",
			required: true,
		}),
	};

	static examples = [
		"musepi read src/foo.ts",
		"musepi read src/foo.ts:50-100",
		"musepi read src/foo.ts:raw",
		"musepi read https://example.com",
		"musepi read musepi://",
		"musepi read issue://123",
		"musepi read path/to/archive.zip:dir/file.ts",
		"musepi read path/to/db.sqlite:users:42",
	];

	async run(): Promise<void> {
		const { args } = await this.parse(Read);
		const cmd: ReadCommandArgs = {
			path: args.path ?? "",
		};
		const [{ initTheme }, { runReadCommand }] = await Promise.all([
			import("../render/theme/theme"),
			import("../cli/read-cli"),
		]);
		await initTheme();
		await runReadCommand(cmd);
	}
}
