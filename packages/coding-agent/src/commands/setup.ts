/**
 * Run onboarding setup or install dependencies for optional features.
 */

import { Args, Command, Flags, renderCommandHelp } from "@musepi/pi-utils/cli";
import type { Args as ParsedLaunchArgs } from "../cli/args";
import type { SetupCommandArgs, SetupComponent } from "../cli/setup-cli";
import { t } from "../i18n/index.js";

const COMPONENTS: SetupComponent[] = ["python", "speech"];

export interface OnboardingSetupDependencies {
	runRoot?: (parsed: ParsedLaunchArgs, rawArgs: string[], options?: { forceSetupWizard?: boolean }) => Promise<void>;
	stdinIsTTY?: boolean;
	stdoutIsTTY?: boolean;
	writeStderr?: (text: string) => void;
	exit?: (code: number) => never;
}

export async function runOnboardingSetup(deps: OnboardingSetupDependencies = {}): Promise<void> {
	const stdinIsTTY = deps.stdinIsTTY ?? process.stdin.isTTY;
	const stdoutIsTTY = deps.stdoutIsTTY ?? process.stdout.isTTY;
	if (!stdinIsTTY || !stdoutIsTTY) {
		(deps.writeStderr ?? (text => process.stderr.write(text)))(`${t("commands.musepiSetupRequiresInteractive")}\n`);
		(deps.exit ?? process.exit)(1);
		return;
	}
	const runRoot = deps.runRoot ?? (await import("../main")).runRootCommand;
	const { parseArgs } = await import("../cli/args");
	await runRoot(parseArgs([]), [], { forceSetupWizard: true });
}

export default class Setup extends Command {
	// Descriptions and flag help are evaluated lazily (getters) so locale is
	// resolved at help/parse time, never at module load.
	static get description(): string {
		return t("commands.runOnboardingSetupInstall");
	}

	static get args() {
		return {
			component: Args.string({
				description: t("commands.optionalComponentInstall"),
				required: false,
				options: COMPONENTS,
			}),
		};
	}

	static get flags() {
		return {
			check: Flags.boolean({ char: "c", description: t("commands.checkDependenciesInstalled") }),
			json: Flags.boolean({ description: t("commands.outputStatusJson") }),
		};
	}

	async run(): Promise<void> {
		const { args, flags } = await this.parse(Setup);
		if (!args.component) {
			if (flags.check || flags.json) {
				renderCommandHelp("musepi", "setup", Setup);
				return;
			}
			await runOnboardingSetup();
			return;
		}
		const cmd: SetupCommandArgs = {
			component: args.component as SetupComponent,
			flags: {
				json: flags.json,
				check: flags.check,
			},
		};
		const [{ initTheme }, { runSetupCommand }] = await Promise.all([
			import("../render/theme/theme"),
			import("../cli/setup-cli"),
		]);
		await initTheme();
		await runSetupCommand(cmd);
	}
}
