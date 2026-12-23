/**
 * List and clean up agent-managed git worktrees under `~/.musepi/wt`.
 */

import { Args, Command, Flags } from "@musepi/pi-utils/cli";
import { getProjectDir } from "@musepi/pi-utils/dirs";
import { worktreeHelp as commandHelp } from "../cli/command-help";

export default class Worktree extends Command {
	static description = commandHelp.description;
	static aliases = ["wt"];

	static args = {
		// `list` (default) inspects the worktree dir; `clear` removes entries.
		// A positional action keeps `musepi worktree` (the no-arg form) useful.
		action: Args.string({
			description: "list (default) or clear",
			required: false,
			options: ["list", "clear"],
			default: "list",
		}),
	};

	static flags = {
		all: Flags.boolean({
			description: "Clear every entry, including live PR-checkout worktrees (clear)",
			default: false,
		}),
		"dry-run": Flags.boolean({
			char: "n",
			description: "Print what would be removed without touching the filesystem (clear)",
			default: false,
		}),
		json: Flags.boolean({ char: "j", description: "Emit machine-readable JSON", default: false }),
	};

	static examples = [
		"musepi worktree",
		"musepi worktree list --json",
		"musepi worktree clear",
		"musepi worktree clear --dry-run",
		"musepi worktree clear --all",
	];

	async run(): Promise<void> {
		const { args, flags } = await this.parse(Worktree);
		// Load settings so the `worktree.base` override is applied before we scan
		// — otherwise this command would inspect ~/.musepi/wt while the agent created
		// its worktrees under the configured base.
		const [{ Settings }, { clearWorktrees, listWorktrees }] = await Promise.all([
			import("../config/settings"),
			import("../cli/worktree-cli"),
		]);
		await Settings.init({ cwd: getProjectDir() });
		if (args.action === "clear") {
			await clearWorktrees({
				all: flags.all ?? false,
				dryRun: flags["dry-run"] ?? false,
				json: flags.json ?? false,
			});
			return;
		}
		await listWorktrees({ json: flags.json ?? false });
	}
}
