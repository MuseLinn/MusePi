import { DEFAULT_ALLOWED_ASSOCIATIONS, DEFAULT_GITHUB_MENTIONS } from "./types";

export interface WorkflowTemplateOptions {
	mentions?: readonly string[];
	model?: string;
	fallbackModels?: readonly string[];
	secretName?: string;
	allowedAssociations?: readonly string[];
	allowedUsers?: readonly string[];
	tokenUrl?: string;
	cliCommand?: string;
}

const PROVIDER_SECRET_MAP: Record<string, string> = {
	anthropic: "ANTHROPIC_API_KEY",
	openai: "OPENAI_API_KEY",
	openrouter: "OPENROUTER_API_KEY",
	google: "GEMINI_API_KEY",
	gemini: "GEMINI_API_KEY",
	deepseek: "DEEPSEEK_API_KEY",
	xai: "XAI_API_KEY",
	groq: "GROQ_API_KEY",
	mistral: "MISTRAL_API_KEY",
	"opencode-go": "OPENCODE_API_KEY",
	"opencode-zen": "OPENCODE_API_KEY",
};

/**
 * Infers the conventional API key secret name from a `provider/model` identifier.
 */
export function inferSecretNameForModel(model: string | undefined): string {
	if (!model) return "ANTHROPIC_API_KEY";
	const slashIndex = model.indexOf("/");
	const provider = (slashIndex > 0 ? model.slice(0, slashIndex) : model).trim().toLowerCase();
	return PROVIDER_SECRET_MAP[provider] ?? "ANTHROPIC_API_KEY";
}

function escapeSingleQuotedYaml(value: string): string {
	return value.replace(/'/g, "''");
}

function buildMentionCondition(mentions: readonly string[]): string {
	const checks = mentions.map(m => `contains(github.event.comment.body, '${escapeSingleQuotedYaml(m)}')`);
	return checks.join(" || ");
}

function buildAuthorCondition(allowedAssociations: readonly string[], allowedUsers: readonly string[]): string {
	if (allowedUsers.length > 0) {
		const checks = allowedUsers.map(u => `github.actor == '${escapeSingleQuotedYaml(u)}'`);
		return `(${checks.join(" || ")})`;
	}
	const checks = allowedAssociations.map(
		a => `github.event.comment.author_association == '${escapeSingleQuotedYaml(a.toUpperCase())}'`,
	);
	return `(${checks.join(" || ")})`;
}

/**
 * Generates a ready-to-use `.github/workflows/musepi.yml` workflow file.
 */
export function renderGithubWorkflowYaml(options: WorkflowTemplateOptions = {}): string {
	const mentions =
		options.mentions && options.mentions.length > 0
			? options.mentions.map(m => m.trim()).filter(Boolean)
			: [...DEFAULT_GITHUB_MENTIONS];
	const allowedAssociations =
		options.allowedAssociations && options.allowedAssociations.length > 0
			? options.allowedAssociations.map(a => a.trim().toUpperCase()).filter(Boolean)
			: [...DEFAULT_ALLOWED_ASSOCIATIONS];
	const allowedUsers = (options.allowedUsers ?? []).map(u => u.trim()).filter(Boolean);
	const model = options.model?.trim() || "anthropic/claude-sonnet-4-5";
	const fallbackModels = (options.fallbackModels ?? []).map(m => m.trim()).filter(Boolean);
	const secretName = options.secretName?.trim() || inferSecretNameForModel(model);
	const cliCommand = options.cliCommand?.trim() || "bunx @musepi/pi-coding-agent";
	const useOidcBroker = Boolean(options.tokenUrl?.trim());

	const mentionExpr = buildMentionCondition(mentions);
	const authorExpr = buildAuthorCondition(allowedAssociations, allowedUsers);

	const runFlags: string[] = [
		`--model '${escapeSingleQuotedYaml(model)}'`,
		...(fallbackModels.length > 0 ? [`--fallback-models '${escapeSingleQuotedYaml(fallbackModels.join(","))}'`] : []),
		`--mentions '${escapeSingleQuotedYaml(mentions.join(","))}'`,
	];
	if (allowedUsers.length > 0) {
		runFlags.push(`--allowed-users '${escapeSingleQuotedYaml(allowedUsers.join(","))}'`);
	} else {
		runFlags.push(`--allowed-associations '${escapeSingleQuotedYaml(allowedAssociations.join(","))}'`);
	}
	if (useOidcBroker && options.tokenUrl) {
		runFlags.push(`--token-url '${escapeSingleQuotedYaml(options.tokenUrl.trim())}'`);
	}

	const permissionsLines = [
		"  contents: write",
		"  issues: write",
		"  pull-requests: write",
		...(useOidcBroker ? ["  id-token: write"] : []),
	];

	return [
		"name: MusePi",
		"",
		"on:",
		"  issue_comment:",
		"    types: [created]",
		"  pull_request_review_comment:",
		"    types: [created]",
		"  workflow_dispatch:",
		"    inputs:",
		"      prompt:",
		"        description: 'Task prompt for MusePi'",
		"        required: true",
		"        type: string",
		"",
		"permissions:",
		...permissionsLines,
		"",
		"concurrency:",
		"  group: musepi-${{ github.event.issue.number || github.event.pull_request.number || github.run_id }}",
		"  cancel-in-progress: false",
		"",
		"jobs:",
		"  musepi:",
		"    runs-on: ubuntu-latest",
		"    if: >-",
		"      github.event_name == 'workflow_dispatch' ||",
		`      (${authorExpr} && (${mentionExpr}))`,
		"    steps:",
		"      - name: Checkout repository",
		"        uses: actions/checkout@v4",
		"        with:",
		"          fetch-depth: 0",
		"",
		"      - name: Setup Bun",
		"        uses: oven-sh/setup-bun@v2",
		"",
		"      - name: Run MusePi",
		"        env:",
		"          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}",
		`          ${secretName}: \${{ secrets.${secretName} }}`,
		"        run: |",
		`          ${cliCommand} github run \\`,
		...runFlags.map((flag, idx) => `            ${flag}${idx < runFlags.length - 1 ? " \\" : ""}`),
		"",
	].join("\n");
}
