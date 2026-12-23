import { DEFAULT_ALLOWED_ASSOCIATIONS, DEFAULT_GITHUB_MENTIONS, type GithubInstallResult } from "./types";

export const DEFAULT_GITHUB_INSTALL_MODEL = "opencode-go/muse-ember-1.1";
export const DEFAULT_GITHUB_APP_SLUG = "musepibot";
export const DEFAULT_GITHUB_TOKEN_URL =
	"https://musepi-github-broker.universe-yuan.workers.dev/exchange_github_app_token";

export type PromptAskFn = (question: string) => Promise<string>;

export interface GithubInstallWizardInput {
	model?: string;
	mentions?: string[];
	allowedAssociations?: string[];
	tokenUrl?: string;
	appSlug?: string;
	repoSlug?: string | null;
}

export interface GithubInstallWizardOutput {
	model: string;
	mentions: string[];
	allowedAssociations: string[];
	tokenUrl?: string;
	appSlug?: string;
}

function splitList(raw: string): string[] {
	return raw
		.split(",")
		.map(part => part.trim())
		.filter(Boolean);
}

/**
 * Interactive prompt sequence for `musepi github install`.
 * Empty answers accept the displayed defaults.
 */
export async function promptGithubInstallOptions(
	input: GithubInstallWizardInput,
	ask: PromptAskFn,
	write: (line: string) => void = () => {},
): Promise<GithubInstallWizardOutput> {
	const defaultModel = input.model?.trim() || DEFAULT_GITHUB_INSTALL_MODEL;
	const defaultMentions = input.mentions && input.mentions.length > 0 ? input.mentions : [...DEFAULT_GITHUB_MENTIONS];
	const defaultAssociations =
		input.allowedAssociations && input.allowedAssociations.length > 0
			? input.allowedAssociations
			: [...DEFAULT_ALLOWED_ASSOCIATIONS];

	write(
		input.repoSlug ? `Configuring @musepi GitHub Runner for ${input.repoSlug}` : "Configuring @musepi GitHub Runner",
	);
	write("Press Enter to accept the default in brackets.\n");

	const modelAnswer = (await ask(`Model provider/id [${defaultModel}]: `)).trim();
	const model = modelAnswer || defaultModel;

	const mentionsAnswer = (await ask(`Trigger mentions [${defaultMentions.join(",")}]: `)).trim();
	const mentions = mentionsAnswer ? splitList(mentionsAnswer) : [...defaultMentions];

	const assocAnswer = (await ask(`Allowed author associations [${defaultAssociations.join(",")}]: `)).trim();
	const allowedAssociations = assocAnswer
		? splitList(assocAnswer).map(value => value.toUpperCase())
		: [...defaultAssociations];

	const defaultTokenUrl = input.tokenUrl?.trim() ?? DEFAULT_GITHUB_TOKEN_URL;
	const tokenUrlPrompt = defaultTokenUrl
		? `OIDC token broker URL [${defaultTokenUrl}] (type "none" for built-in GITHUB_TOKEN): `
		: "Optional OIDC token broker URL for custom GitHub App identity (Enter to use built-in GITHUB_TOKEN): ";
	const tokenUrlAnswer = (await ask(tokenUrlPrompt)).trim();
	const tokenUrl =
		tokenUrlAnswer.toLowerCase() === "none" ? undefined : tokenUrlAnswer || defaultTokenUrl || undefined;

	let appSlug = input.appSlug?.trim() || undefined;
	if (tokenUrl) {
		const defaultSlug = appSlug ?? DEFAULT_GITHUB_APP_SLUG;
		const slugAnswer = (await ask(`GitHub App slug [${defaultSlug}]: `)).trim();
		appSlug = slugAnswer || defaultSlug;
	}

	return {
		model,
		mentions: mentions.length > 0 ? mentions : [...DEFAULT_GITHUB_MENTIONS],
		allowedAssociations: allowedAssociations.length > 0 ? allowedAssociations : [...DEFAULT_ALLOWED_ASSOCIATIONS],
		tokenUrl,
		appSlug,
	};
}

/**
 * Formats the post-install checklist printed by `musepi github install`.
 */
export function formatGithubInstallNextSteps(
	installed: Pick<GithubInstallResult, "workflowPath" | "repoSlug" | "secretName">,
	options: { tokenUrl?: string; appSlug?: string } = {},
): string {
	const secretsUrl = installed.repoSlug
		? `https://github.com/${installed.repoSlug}/settings/secrets/actions`
		: "GitHub Repository Settings → Secrets and variables → Actions";
	const useApp = Boolean(options.tokenUrl?.trim() || options.appSlug?.trim());
	const appSlug = options.appSlug?.trim() || "musepibot";

	const steps: string[] = [];
	let index = 1;
	if (useApp) {
		steps.push(`  ${index++}. Install the GitHub App at https://github.com/apps/${appSlug}`);
	}
	steps.push(`  ${index++}. Add secret \`${installed.secretName}\` in ${secretsUrl}`);
	steps.push(`  ${index++}. Commit and push the workflow file to your default branch`);
	steps.push(`  ${index}. Mention \`@musepi\` in any Issue or Pull Request comment to trigger a run`);

	return [`Created GitHub Actions workflow: ${installed.workflowPath}`, "", "Next steps:", ...steps, ""].join("\n");
}
