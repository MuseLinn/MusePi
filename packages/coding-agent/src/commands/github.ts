/**
 * GitHub Actions runner integration (`@musepi` in Issues and Pull Requests)
 * and stateless OIDC-to-GitHub-App token broker.
 */

import { createInterface } from "node:readline/promises";
import { Args, Command, Flags } from "@musepi/pi-utils/cli";
import * as postmortem from "@musepi/pi-utils/postmortem";
import { githubHelp as commandHelp } from "../cli/command-help";
import type { GithubReviewSeverity, GithubReviewTriggerPolicy } from "../github";

export default class Github extends Command {
	static description = commandHelp.description;

	static args = {
		action: Args.string({
			description:
				"install (workflow), run (inside GitHub Actions), broker (OIDC token exchange server), or pr (checkout PR worktree)",
			required: false,
			options: ["install", "run", "broker", "pr"],
			default: "install",
		}),
		target: Args.string({
			description: "PR number when action is `pr` (e.g. 42 or #42)",
			required: false,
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
				"Optional CLI invocation override inside the generated workflow (default: download verified musepi-linux-x64 release binary with SHA256SUMS.txt)",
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
		"review-trigger": Flags.string({
			description: "PR review trigger policy for generated workflow (mention | pr_open | every_push)",
			options: ["mention", "pr_open", "every_push"],
		}),
		"auto-review": Flags.boolean({
			description: "Allow pull_request events without an @musepi mention to run a review-only pass (run)",
			default: false,
		}),
		"severity-threshold": Flags.string({
			description: "Minimum finding severity to report (critical | high | medium | low)",
			options: ["critical", "high", "medium", "low"],
		}),
		"review-instructions": Flags.string({
			description: "Custom code review instructions (install/run; run also reads MUSEPI_REVIEW_INSTRUCTIONS)",
		}),
		"path-severity-rules": Flags.string({
			description: "Comma-separated pathPrefix:severity overrides (e.g. src/auth/:high,tests/:low)",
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
		yes: Flags.boolean({
			char: "y",
			description: "Skip interactive prompts and use flags/defaults (install)",
			default: false,
		}),
	};

	static examples = [
		"musepi github install",
		"musepi github install --model opencode-go/muse-ember-1.1 --yes",
		"musepi github install --use-github-token --yes",
		"musepi github install --token-url https://your-broker/exchange_github_app_token --app-slug musepibot",
		"musepi github pr 42",
		"musepi github run --model opencode-go/muse-ember-1.1",
		'GITHUB_APP_ID=12345 GITHUB_APP_PRIVATE_KEY="$(cat app.pem)" musepi github broker --port 8787',
	];

	async run(): Promise<void> {
		const { args, flags } = await this.parse(Github);
		const {
			checkoutGithubPrWorktree,
			formatGithubInstallNextSteps,
			installGithubWorkflow,
			parseCsvList,
			parsePathSeverityRules,
			parsePrNumber,
			promptGithubInstallOptions,
			resolveDefaultGithubInstallModel,
			runGithubEvent,
			startGithubTokenBrokerServer,
		} = await import("../github");
		const { probeRepoOrigin } = await import("../utils/github-agent-auth");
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
					autoReview: flags["auto-review"] ?? false,
					severityThreshold: flags["severity-threshold"] as GithubReviewSeverity | undefined,
					reviewInstructions: flags["review-instructions"],
					pathSeverityRules: parsePathSeverityRules(flags["path-severity-rules"]),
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

		if (args.action === "pr") {
			const prNumber = parsePrNumber(args.target);
			if (prNumber === null) {
				process.stderr.write("Error: valid PR number required (usage: musepi github pr <number>)\n");
				await postmortem.quit(1);
				return;
			}
			const result = await checkoutGithubPrWorktree({
				cwd: process.cwd(),
				repo: flags.repository,
				number: prNumber,
			});
			if ("error" in result) {
				process.stderr.write(`Error: ${result.error}\n`);
				await postmortem.quit(1);
				return;
			}
			process.stdout.write(
				[
					`${result.reused ? "Reused" : "Checked out"} PR #${result.number}: ${result.title}`,
					`  Worktree: ${result.worktreePath}`,
					`  Branch:   ${result.branch} (head: ${result.headRefName})`,
					result.url ? `  URL:      ${result.url}` : "",
					"",
					`Continue locally: cd "${result.worktreePath}" && musepi`,
					"",
				]
					.filter(Boolean)
					.join("\n"),
			);
			return;
		}

		let model = flags.model;
		let installMentions = mentions.length > 0 ? mentions : undefined;
		let installAssociations = allowedAssociations.length > 0 ? allowedAssociations : undefined;
		let tokenUrl = flags["token-url"];
		let useGithubToken = flags["use-github-token"] ?? false;
		let appSlug = flags["app-slug"];

		const shouldPrompt =
			!flags["dry-run"] &&
			!flags.yes &&
			!flags.model &&
			!useGithubToken &&
			Boolean(process.stdin.isTTY && process.stdout.isTTY);
		if (shouldPrompt) {
			const origin = probeRepoOrigin(process.cwd());
			const rl = createInterface({ input: process.stdin, output: process.stdout });
			try {
				const answers = await promptGithubInstallOptions(
					{
						model: resolveDefaultGithubInstallModel(model),
						mentions: installMentions,
						allowedAssociations: installAssociations,
						tokenUrl,
						appSlug,
						repoSlug: origin.slug,
					},
					question => rl.question(question),
					line => process.stdout.write(`${line}\n`),
				);
				model = answers.model;
				installMentions = answers.mentions;
				installAssociations = answers.allowedAssociations;
				if (!answers.tokenUrl) {
					useGithubToken = true;
					tokenUrl = undefined;
					appSlug = undefined;
				} else {
					tokenUrl = answers.tokenUrl;
					appSlug = answers.appSlug;
				}
			} finally {
				rl.close();
			}
		}

		const installed = await installGithubWorkflow({
			workflowPath: flags["workflow-path"],
			mentions: installMentions,
			model,
			fallbackModels: fallbackModels.length > 0 ? fallbackModels : undefined,
			secretName: flags["secret-name"],
			allowedAssociations: installAssociations,
			allowedUsers: allowedUsers.length > 0 ? allowedUsers : undefined,
			tokenUrl,
			useGithubToken,
			appSlug,
			cliCommand: flags["cli-command"],
			reviewTrigger: flags["review-trigger"] as GithubReviewTriggerPolicy | undefined,
			severityThreshold: flags["severity-threshold"] as GithubReviewSeverity | undefined,
			reviewInstructions: flags["review-instructions"],
			pathSeverityRules: parsePathSeverityRules(flags["path-severity-rules"]),
			force: flags.force ?? false,
			dryRun: flags["dry-run"] ?? false,
		});

		if (flags["dry-run"]) {
			process.stdout.write(installed.content);
			return;
		}

		process.stdout.write(
			formatGithubInstallNextSteps(installed, { tokenUrl: installed.tokenUrl, appSlug: installed.appSlug }),
		);
	}
}
