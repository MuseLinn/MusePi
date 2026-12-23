import * as path from "node:path";
import { getProjectDir } from "@musepi/pi-utils";
import { probeRepoOrigin } from "../utils/github-agent-auth";
import {
	DEFAULT_GITHUB_APP_SLUG,
	DEFAULT_GITHUB_INSTALL_MODEL,
	DEFAULT_GITHUB_TOKEN_URL,
	type GithubInstallOptions,
	type GithubInstallResult,
} from "./types";
import { assertGithubTokenUrl, inferSecretNameForModel, renderGithubWorkflowYaml } from "./workflow-template";

const DEFAULT_WORKFLOW_REL_PATH = path.join(".github", "workflows", "musepi.yml");

function normalizeModelSelector(value: string | undefined): string | undefined {
	const trimmed = value?.trim();
	if (!trimmed?.includes("/")) return undefined;
	return trimmed;
}

/**
 * Resolves the default `provider/id` model for `musepi github install`.
 * Prefers an explicit value, then `MUSEPI_MODEL` if it carries `provider/id`,
 * and finally `DEFAULT_GITHUB_INSTALL_MODEL`.
 */
export function resolveDefaultGithubInstallModel(explicitOrActive?: string): string {
	return (
		normalizeModelSelector(explicitOrActive) ??
		normalizeModelSelector(process.env.MUSEPI_MODEL) ??
		DEFAULT_GITHUB_INSTALL_MODEL
	);
}

/**
 * Resolves identity configuration for `installGithubWorkflow`.
 * Unless `useGithubToken` is true or `tokenUrl` is explicitly `"none"`,
 * installs default to the hosted MusePiBot OIDC broker.
 */
export function resolveGithubInstallIdentity(options: {
	tokenUrl?: string;
	appSlug?: string;
	useGithubToken?: boolean;
}): { identityMode: "app" | "github-token"; tokenUrl?: string; appSlug?: string } {
	const rawTokenUrl = options.tokenUrl?.trim();
	if (options.useGithubToken === true || rawTokenUrl?.toLowerCase() === "none") {
		return { identityMode: "github-token" };
	}
	const tokenUrl = rawTokenUrl || DEFAULT_GITHUB_TOKEN_URL;
	assertGithubTokenUrl(tokenUrl);
	return {
		identityMode: "app",
		tokenUrl,
		appSlug: options.appSlug?.trim() || DEFAULT_GITHUB_APP_SLUG,
	};
}

export async function installGithubWorkflow(options: GithubInstallOptions = {}): Promise<GithubInstallResult> {
	const cwd = options.cwd ?? getProjectDir();
	const origin = probeRepoOrigin(cwd);
	const repoRoot = origin.root ?? cwd;
	const workflowPath = options.workflowPath
		? path.resolve(cwd, options.workflowPath)
		: path.join(repoRoot, DEFAULT_WORKFLOW_REL_PATH);

	const model = resolveDefaultGithubInstallModel(options.model);
	const secretName = options.secretName?.trim() || inferSecretNameForModel(model);
	const identity = resolveGithubInstallIdentity({
		tokenUrl: options.tokenUrl,
		appSlug: options.appSlug,
		useGithubToken: options.useGithubToken,
	});
	const content = renderGithubWorkflowYaml({
		mentions: options.mentions,
		model,
		fallbackModels: options.fallbackModels,
		secretName,
		allowedAssociations: options.allowedAssociations,
		allowedUsers: options.allowedUsers,
		tokenUrl: identity.tokenUrl,
		appSlug: identity.appSlug,
		cliCommand: options.cliCommand,
		reviewTrigger: options.reviewTrigger,
		severityThreshold: options.severityThreshold,
		reviewInstructions: options.reviewInstructions,
		pathSeverityRules: options.pathSeverityRules,
	});

	if (options.dryRun) {
		return {
			workflowPath,
			repoSlug: origin.slug,
			model,
			secretName,
			identityMode: identity.identityMode,
			tokenUrl: identity.tokenUrl,
			appSlug: identity.appSlug,
			reviewTrigger: options.reviewTrigger,
			severityThreshold: options.severityThreshold,
			reviewInstructions: options.reviewInstructions,
			pathSeverityRules: options.pathSeverityRules,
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
		model,
		secretName,
		identityMode: identity.identityMode,
		tokenUrl: identity.tokenUrl,
		appSlug: identity.appSlug,
		reviewTrigger: options.reviewTrigger,
		severityThreshold: options.severityThreshold,
		reviewInstructions: options.reviewInstructions,
		pathSeverityRules: options.pathSeverityRules,
		written: true,
		content,
	};
}
