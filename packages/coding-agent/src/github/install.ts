import * as path from "node:path";
import { getProjectDir } from "@musepi/pi-utils";
import { probeRepoOrigin } from "../utils/github-agent-auth";
import type { GithubInstallOptions, GithubInstallResult } from "./types";
import { inferSecretNameForModel, renderGithubWorkflowYaml } from "./workflow-template";

const DEFAULT_WORKFLOW_REL_PATH = path.join(".github", "workflows", "musepi.yml");

export async function installGithubWorkflow(options: GithubInstallOptions = {}): Promise<GithubInstallResult> {
	const cwd = options.cwd ?? getProjectDir();
	const origin = probeRepoOrigin(cwd);
	const repoRoot = origin.root ?? cwd;
	const workflowPath = options.workflowPath
		? path.resolve(cwd, options.workflowPath)
		: path.join(repoRoot, DEFAULT_WORKFLOW_REL_PATH);

	const model = options.model?.trim() || "anthropic/claude-sonnet-4-5";
	const secretName = options.secretName?.trim() || inferSecretNameForModel(model);
	const content = renderGithubWorkflowYaml({
		mentions: options.mentions,
		model,
		fallbackModels: options.fallbackModels,
		secretName,
		allowedAssociations: options.allowedAssociations,
		allowedUsers: options.allowedUsers,
		tokenUrl: options.tokenUrl,
		appSlug: options.appSlug,
		cliCommand: options.cliCommand,
	});

	if (options.dryRun) {
		return {
			workflowPath,
			repoSlug: origin.slug,
			secretName,
			written: false,
			content,
		};
	}

	const existing = Bun.file(workflowPath);
	if ((await existing.exists()) && !options.force) {
		throw new Error(`Workflow file already exists at ${workflowPath}. Re-run with --force to overwrite.`);
	}

	await Bun.write(workflowPath, content);
	return {
		workflowPath,
		repoSlug: origin.slug,
		secretName,
		written: true,
		content,
	};
}
