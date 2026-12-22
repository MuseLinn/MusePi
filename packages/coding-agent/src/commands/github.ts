/**
 * GitHub Actions runner integration (`@musepi` in Issues and Pull Requests)
 * and stateless OIDC-to-GitHub-App token broker.
 */

import { postmortem } from "@musepi/pi-utils";
import { Args, Command, Flags } from "@musepi/pi-utils/cli";
import { githubHelp as commandHelp } from "../cli/command-help";
import { installGithubWorkflow, parseCsvList, runGithubEvent, startGithubTokenBrokerServer } from "../github";

export default class Github extends Command {
	static description = commandHelp.description;

	static args = {
		action: Args.string({
			description: "install (workflow), run (inside GitHub Actions), or broker (OIDC token exchange server)",
			required: false,
			options: ["install", "run", "broker"],
			default: "install",
		}),
	};

	static flags = {
		model: Flags.string({
			char: "m",
			description: "Model in provider/id format (e.g. anthropic/claude-sonnet-4-5)",
		}),
		"fallback-models": Flags.string({
			description:
				"Comma-separated fallback models in provider/id format used if the primary model fails or hits quota limits",
		}),
		mentions: Flags.string({
			description: "Comma-separated trigger mentions (default: @musepi,/musepi)",
		}),
		"allowed-associations": Flags.string({
			description:
				"Comma-separated GitHub author associations allowed to trigger runs (default: OWNER,MEMBER,COLLABORATOR)",
		}),
		"allowed-users": Flags.string({
			description: "Comma-separated GitHub usernames allowed to trigger runs (overrides --allowed-associations)",
		}),
		"secret-name": Flags.string({
			description: "GitHub Actions secret name holding the model API key (install)",
		}),
		"token-url": Flags.string({
			description: "Optional OIDC token broker URL to exchange Actions OIDC JWT for a GitHub App installation token",
		}),
		"use-github-token": Flags.boolean({
			description: "Force using GITHUB_TOKEN instead of OIDC GitHub App exchange (run)",
			default: false,
		}),
		"app-slug": Flags.string({
			description: "GitHub App slug for install guidance and bot commit identity (default: musepibot)",
		}),
		audience: Flags.string({
			description: "Expected GitHub Actions OIDC audience (run/broker; default: musepi-github-agent)",
		}),
		"workflow-path": Flags.string({
			description: "Target workflow file path relative to cwd (install; default: .github/workflows/musepi.yml)",
		}),
		"cli-command": Flags.string({
			description:
				"CLI invocation used inside the generated workflow (install; default: bunx @musepi/pi-coding-agent)",
		}),
		prompt: Flags.string({
			char: "p",
			description:
				"Override or supply prompt text (run; required for schedule/workflow_dispatch without inputs.prompt)",
		}),
		"event-name": Flags.string({
			description: "Override GITHUB_EVENT_NAME (run)",
		}),
		"event-path": Flags.string({
			description: "Override GITHUB_EVENT_PATH (run)",
		}),
		repository: Flags.string({
			description: "Override GITHUB_REPOSITORY in owner/repo format (run)",
		}),
		"max-time": Flags.string({
			description: "Maximum session duration (run; e.g. 10m)",
		}),
		port: Flags.integer({
			description: "Listening port for OIDC token broker server (broker; default: 8787)",
			default: 8787,
		}),
		hostname: Flags.string({
			description: "Listening hostname for OIDC token broker server (broker; default: 0.0.0.0)",
			default: "0.0.0.0",
		}),
		force: Flags.boolean({
			char: "f",
			description: "Overwrite an existing workflow file (install)",
			default: false,
		}),
		"dry-run": Flags.boolean({
			char: "n",
			description: "Preview generated workflow (install) or rendered prompt without running the model (run)",
			default: false,
		}),
	};

	static examples = [
		"musepi github install",
		"musepi github install --model openai/gpt-5.2 --mentions @musepi",
		"musepi github install --token-url https://your-broker/exchange_github_app_token --app-slug musepibot",
		"musepi github run --model anthropic/claude-sonnet-4-5",
		'GITHUB_APP_ID=12345 GITHUB_APP_PRIVATE_KEY="$(cat app.pem)" musepi github broker --port 8787',
	];

	async run(): Promise<void> {
		const { args, flags } = await this.parse(Github);
		const mentions = parseCsvList(flags.mentions);
		const fallbackModels = parseCsvList(flags["fallback-models"]);
		const allowedAssociations = parseCsvList(flags["allowed-associations"]);
		const allowedUsers = parseCsvList(flags["allowed-users"]);

		if (args.action === "broker") {
			const server = startGithubTokenBrokerServer({
				appId: process.env.GITHUB_APP_ID,
				privateKeyPem: process.env.GITHUB_APP_PRIVATE_KEY,
				appSlug: flags["app-slug"] ?? process.env.MUSEPI_GITHUB_APP_SLUG,
				expectedAudience: flags.audience ?? process.env.MUSEPI_GITHUB_OIDC_AUDIENCE,
				hostname: flags.hostname,
				port: flags.port,
			});
			process.stdout.write(`MusePi GitHub OIDC token broker listening at ${server.url}/exchange_github_app_token\n`);
			const { promise, resolve } = Promise.withResolvers<void>();
			const shutdown = () => {
				server.stop();
				resolve();
			};
			process.once("SIGINT", shutdown);
			process.once("SIGTERM", shutdown);
			await promise;
			return;
		}

		if (args.action === "run") {
			let exitCode = 0;
			try {
				const result = await runGithubEvent({
					model: flags.model,
					fallbackModels: fallbackModels.length > 0 ? fallbackModels : undefined,
					mentions: mentions.length > 0 ? mentions : undefined,
					allowedAssociations: allowedAssociations.length > 0 ? allowedAssociations : undefined,
					allowedUsers: allowedUsers.length > 0 ? allowedUsers : undefined,
					customPrompt: flags.prompt,
					eventName: flags["event-name"],
					eventPath: flags["event-path"],
					repository: flags.repository,
					maxTime: flags["max-time"],
					tokenUrl: flags["token-url"],
					useGithubToken: flags["use-github-token"] ?? false,
					oidcAudience: flags.audience,
					appSlug: flags["app-slug"],
					dryRun: flags["dry-run"] ?? false,
					log: msg => process.stderr.write(`${msg}\n`),
				});
				if (result.status === "dry-run" && result.prompt) {
					process.stdout.write(`${result.prompt}\n`);
				} else if (result.status === "completed" && result.response && !result.replyUrl) {
					process.stdout.write(`${result.response}\n`);
				} else if (result.status === "unauthorized") {
					exitCode = 1;
				}
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				process.stderr.write(`Error: ${message}\n`);
				exitCode = 1;
			}
			await postmortem.quit(exitCode);
			return;
		}

		const installed = await installGithubWorkflow({
			workflowPath: flags["workflow-path"],
			mentions: mentions.length > 0 ? mentions : undefined,
			model: flags.model,
			fallbackModels: fallbackModels.length > 0 ? fallbackModels : undefined,
			secretName: flags["secret-name"],
			allowedAssociations: allowedAssociations.length > 0 ? allowedAssociations : undefined,
			allowedUsers: allowedUsers.length > 0 ? allowedUsers : undefined,
			tokenUrl: flags["token-url"],
			appSlug: flags["app-slug"],
			cliCommand: flags["cli-command"],
			force: flags.force ?? false,
			dryRun: flags["dry-run"] ?? false,
		});

		if (flags["dry-run"]) {
			process.stdout.write(installed.content);
			return;
		}

		const secretsUrl = installed.repoSlug
			? `https://github.com/${installed.repoSlug}/settings/secrets/actions`
			: "GitHub Repository Settings → Secrets and variables → Actions";
		const appSlug = flags["app-slug"]?.trim();
		const appStep =
			flags["token-url"] || appSlug
				? [`  0. Install the GitHub App at https://github.com/apps/${appSlug || "musepibot"}`]
				: [];
		process.stdout.write(
			[
				`Created GitHub Actions workflow: ${installed.workflowPath}`,
				"",
				"Next steps:",
				...appStep,
				`  1. Add secret \`${installed.secretName}\` in ${secretsUrl}`,
				"  2. Commit and push the workflow file to your default branch",
				"  3. Mention `@musepi` in any Issue or Pull Request comment to trigger a run",
				"",
			].join("\n"),
		);
	}
}
