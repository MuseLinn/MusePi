/**
 * Check for and install updates.
 */

import { Command, Flags } from "@musepi/pi-utils/cli";
import { updateHelp as commandHelp } from "../cli/command-help";

export default class Update extends Command {
	static description = commandHelp.description;
	static flags = {
		force: Flags.boolean({ char: "f", description: "Force update", default: false }),
		check: Flags.boolean({ char: "c", description: "Check for updates without installing", default: false }),
		plugins: Flags.boolean({ char: "l", description: "Update installed plugins", default: false }),
	};

	static examples = [
		"musepi update",
		"musepi update --check",
		"# Override the npm registry used for update checks and installs\n  PI_NPM_REGISTRY=https://registry.npmmirror.com musepi update",
		"# If GitHub rate-limits standalone-binary or beta fallback metadata, set GITHUB_TOKEN or GH_TOKEN\n  GITHUB_TOKEN=... musepi update",
	];

	async run(): Promise<void> {
		const { flags } = await this.parse(Update);
		const { initTheme } = await import("../render/theme/theme");
		await initTheme();
		if (flags.plugins) {
			const { runPluginCommand } = await import("../cli/plugin-cli");
			await runPluginCommand({ action: "upgrade", args: [], flags: {} });
		} else {
			const { runUpdateCommand } = await import("../cli/update-cli");
			await runUpdateCommand({ force: flags.force, check: flags.check });
		}
	}
}
