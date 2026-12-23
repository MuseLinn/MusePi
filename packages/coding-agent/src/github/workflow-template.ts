import {
	DEFAULT_ALLOWED_ASSOCIATIONS,
	DEFAULT_GITHUB_INSTALL_MODEL,
	DEFAULT_GITHUB_MENTIONS,
	DEFAULT_GITHUB_REVIEW_TRIGGER,
	DEFAULT_GITHUB_SEVERITY_THRESHOLD,
	type GithubPathSeverityRule,
	type GithubReviewSeverity,
	type GithubReviewTriggerPolicy,
} from "./types";

const TOKEN_URL_UNSAFE = /[\u0000-\u001F\u007F\s'"\\]/;

/**
 * Accepts an OIDC broker URL that is safe to persist in the generated workflow.
 * Requires `https:`, a parseable absolute URL, and no whitespace, quotes, or
 * control characters that could break out of the YAML `--token-url` scalar.
 */
export function normalizeGithubTokenUrl(value: string): string {
	const trimmed = value.trim();
	if (!trimmed || TOKEN_URL_UNSAFE.test(trimmed) || trimmed.length > 2048) {
		throw new Error("Token URL must be an https URL without whitespace, quotes, or control characters.");
	}
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		throw new Error("Token URL must be an https URL.");
	}
	if (parsed.protocol !== "https:" || !parsed.hostname || parsed.username || parsed.password) {
		throw new Error("Token URL must be an https URL.");
	}
	return trimmed;
}

export interface WorkflowTemplateOptions {
	mentions?: readonly string[];
	model?: string;
	fallbackModels?: readonly string[];
	secretName?: string;
	allowedAssociations?: readonly string[];
	allowedUsers?: readonly string[];
	tokenUrl?: string;
	appSlug?: string;
	cliCommand?: string;
	reviewTrigger?: GithubReviewTriggerPolicy;
	severityThreshold?: GithubReviewSeverity;
	reviewInstructions?: string;
	pathSeverityRules?: readonly GithubPathSeverityRule[];
}

const DEFAULT_RELEASE_REPO = "MuseLinn/MusePi";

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

/** Broker URLs written into the workflow must pass strict https validation. */
export function assertGithubTokenUrl(tokenUrl: string): void {
	normalizeGithubTokenUrl(tokenUrl);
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
	const model = options.model?.trim() || DEFAULT_GITHUB_INSTALL_MODEL;
	const fallbackModels = (options.fallbackModels ?? []).map(m => m.trim()).filter(Boolean);
	const secretName = options.secretName?.trim() || inferSecretNameForModel(model);
	if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(secretName)) {
		throw new Error(`GitHub Actions secret name is invalid: ${secretName}`);
	}
	const cliCommand = options.cliCommand?.trim();
	const useStandaloneBinary = !cliCommand;
	const appSlug = options.appSlug?.trim();
	const tokenUrl = options.tokenUrl?.trim() ? normalizeGithubTokenUrl(options.tokenUrl) : undefined;
	const useOidcBroker = Boolean(tokenUrl);
	const reviewTrigger: GithubReviewTriggerPolicy =
		options.reviewTrigger === "pr_open" || options.reviewTrigger === "every_push"
			? options.reviewTrigger
			: DEFAULT_GITHUB_REVIEW_TRIGGER;
	const severityThreshold: GithubReviewSeverity = options.severityThreshold ?? DEFAULT_GITHUB_SEVERITY_THRESHOLD;
	const reviewInstructions = options.reviewInstructions?.trim() || undefined;
	const pathSeverityRules = (options.pathSeverityRules ?? []).filter(
		rule => rule.pathPrefix.trim().length > 0 && rule.severity,
	);
	const pathRulesCsv = pathSeverityRules.map(rule => `${rule.pathPrefix.trim()}:${rule.severity}`).join(",");

	const mentionExpr = buildMentionCondition(mentions);
	const authorExpr = buildAuthorCondition(allowedAssociations, allowedUsers);
	const prAuthorExpr =
		allowedUsers.length > 0
			? `(${allowedUsers.map(u => `github.actor == '${escapeSingleQuotedYaml(u)}'`).join(" || ")})`
			: `(${allowedAssociations.map(a => `github.event.pull_request.author_association == '${escapeSingleQuotedYaml(a.toUpperCase())}'`).join(" || ")})`;

	const runFlags: string[] = [
		`--model '${escapeSingleQuotedYaml(model)}'`,
		...(fallbackModels.length > 0 ? [`--fallback-models '${escapeSingleQuotedYaml(fallbackModels.join(","))}'`] : []),
		`--mentions '${escapeSingleQuotedYaml(mentions.join(","))}'`,
		...(reviewTrigger !== "mention" ? ["--auto-review"] : []),
		...(severityThreshold !== DEFAULT_GITHUB_SEVERITY_THRESHOLD || reviewTrigger !== "mention"
			? [`--severity-threshold '${escapeSingleQuotedYaml(severityThreshold)}'`]
			: []),
		...(pathRulesCsv ? [`--path-severity-rules '${escapeSingleQuotedYaml(pathRulesCsv)}'`] : []),
	];
	if (allowedUsers.length > 0) {
		runFlags.push(`--allowed-users '${escapeSingleQuotedYaml(allowedUsers.join(","))}'`);
	} else {
		runFlags.push(`--allowed-associations '${escapeSingleQuotedYaml(allowedAssociations.join(","))}'`);
	}
	if (useOidcBroker && tokenUrl) {
		runFlags.push(`--token-url '${escapeSingleQuotedYaml(tokenUrl)}'`);
	}
	if (appSlug) {
		runFlags.push(`--app-slug '${escapeSingleQuotedYaml(appSlug)}'`);
	}

	const permissionsLines = [
		"  contents: write",
		"  issues: write",
		"  pull-requests: write",
		...(useOidcBroker ? ["  id-token: write"] : []),
	];

	const installSteps = useStandaloneBinary
		? [
				"      - name: Download MusePi CLI binary",
				"        env:",
				"          MUSEPI_TAG: ${{ inputs.tag }}",
				"        run: |",
				"          set -euo pipefail",
				'          BIN_DIR="${RUNNER_TEMP}/musepi-bin"',
				'          mkdir -p "$BIN_DIR"',
				'          if [ -n "${MUSEPI_TAG}" ]; then',
				'            if [[ ! "${MUSEPI_TAG}" =~ ^v[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then',
				'              echo "Invalid release tag: ${MUSEPI_TAG}" >&2',
				"              exit 1",
				"            fi",
				`            BASE_URL="https://github.com/${DEFAULT_RELEASE_REPO}/releases/download/\${MUSEPI_TAG}"`,
				"          else",
				`            BASE_URL="https://github.com/${DEFAULT_RELEASE_REPO}/releases/latest/download"`,
				"          fi",
				'          curl -fsSL "${BASE_URL}/musepi-linux-x64" -o "$BIN_DIR/musepi"',
				'          curl -fsSL "${BASE_URL}/SHA256SUMS.txt" -o "$BIN_DIR/SHA256SUMS.txt"',
				`          EXPECTED="$(awk '$2 == "musepi-linux-x64" {print $1}' "$BIN_DIR/SHA256SUMS.txt")"`,
				'          test -n "$EXPECTED"',
				'          echo "${EXPECTED}  ${BIN_DIR}/musepi" | sha256sum -c -',
				'          chmod +x "$BIN_DIR/musepi"',
				'          echo "$BIN_DIR" >> "$GITHUB_PATH"',
			]
		: ["      - name: Setup Bun", "        uses: oven-sh/setup-bun@v2"];

	const runCommand = useStandaloneBinary ? "musepi" : cliCommand;

	return [
		"name: MusePi",
		"",
		"on:",
		"  issue_comment:",
		"    types: [created]",
		"  pull_request_review_comment:",
		"    types: [created]",
		...(reviewTrigger === "pr_open"
			? ["  pull_request:", "    types: [opened, ready_for_review]"]
			: reviewTrigger === "every_push"
				? ["  pull_request:", "    types: [opened, ready_for_review, synchronize]"]
				: []),
		"  workflow_dispatch:",
		"    inputs:",
		"      prompt:",
		"        description: 'Task prompt for MusePi'",
		"        required: true",
		"        type: string",
		...(useStandaloneBinary
			? [
					"      tag:",
					"        description: 'Optional release tag override (e.g. v0.8.5-beta.2); empty uses latest stable'",
					"        required: false",
					"        type: string",
					"        default: ''",
				]
			: []),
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
		...(reviewTrigger !== "mention"
			? [
					`      (github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository && ${prAuthorExpr}) ||`,
				]
			: []),
		`      (${authorExpr} && (${mentionExpr}))`,
		"    steps:",
		"      - name: Checkout repository",
		"        uses: actions/checkout@v4",
		"        with:",
		"          fetch-depth: 0",
		"",
		...installSteps,
		"",
		"      - name: Run MusePi",
		"        env:",
		"          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}",
		`          ${secretName}: \${{ secrets.${secretName} }}`,
		...(reviewInstructions ? [`          MUSEPI_REVIEW_INSTRUCTIONS: ${JSON.stringify(reviewInstructions)}`] : []),
		"        run: |",
		`          ${runCommand} github run \\`,
		...runFlags.map((flag, idx) => `            ${flag}${idx < runFlags.length - 1 ? " \\" : ""}`),
		"",
	].join("\n");
}

export interface ParsedGithubWorkflow {
	model?: string;
	mentions?: string[];
	allowedAssociations?: string[];
	allowedUsers?: string[];
	fallbackModels?: string[];
	secretName?: string;
	tokenUrl?: string;
	appSlug?: string;
	identityMode: "app" | "github-token";
	reviewTrigger?: GithubReviewTriggerPolicy;
	severityThreshold?: GithubReviewSeverity;
	reviewInstructions?: string;
	pathSeverityRules?: GithubPathSeverityRule[];
}

function matchSingleQuotedFlag(content: string, flag: string): string | undefined {
	const escaped = flag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const match = new RegExp(`--${escaped}\\s+'([^']*)'`).exec(content);
	return match?.[1]?.trim() || undefined;
}

/**
 * Extracts structured configuration fields from a `.github/workflows/musepi.yml`
 * file generated by `musepi github install`.
 */
export function parseGithubWorkflowYaml(content: string): ParsedGithubWorkflow {
	const model = matchSingleQuotedFlag(content, "model");
	const mentionsRaw = matchSingleQuotedFlag(content, "mentions");
	const associationsRaw = matchSingleQuotedFlag(content, "allowed-associations");
	const usersRaw = matchSingleQuotedFlag(content, "allowed-users");
	const fallbackRaw = matchSingleQuotedFlag(content, "fallback-models");
	const tokenUrl = matchSingleQuotedFlag(content, "token-url");
	const appSlug = matchSingleQuotedFlag(content, "app-slug");
	const severityRaw = matchSingleQuotedFlag(content, "severity-threshold")?.toLowerCase();
	const severityThreshold: GithubReviewSeverity | undefined =
		severityRaw === "critical" || severityRaw === "high" || severityRaw === "medium" || severityRaw === "low"
			? severityRaw
			: undefined;
	const pathRulesRaw = matchSingleQuotedFlag(content, "path-severity-rules");
	const pathSeverityRules: GithubPathSeverityRule[] = [];
	if (pathRulesRaw) {
		for (const part of pathRulesRaw.split(",")) {
			const trimmed = part.trim();
			const idx = trimmed.lastIndexOf(":");
			if (idx <= 0) continue;
			const pathPrefix = trimmed.slice(0, idx).trim();
			const sev = trimmed
				.slice(idx + 1)
				.trim()
				.toLowerCase();
			if (pathPrefix && (sev === "critical" || sev === "high" || sev === "medium" || sev === "low")) {
				pathSeverityRules.push({ pathPrefix, severity: sev });
			}
		}
	}
	const reviewTrigger: GithubReviewTriggerPolicy = /^\s{2}pull_request:\s*\n\s{4}types:\s*\[[^\]]*synchronize/m.test(
		content,
	)
		? "every_push"
		: /^\s{2}pull_request:/m.test(content)
			? "pr_open"
			: "mention";
	let reviewInstructions: string | undefined;
	const instructionsMatch = /^\s{10}MUSEPI_REVIEW_INSTRUCTIONS:\s*(.+)$/m.exec(content);
	if (instructionsMatch?.[1]) {
		const raw = instructionsMatch[1].trim();
		try {
			const parsed = JSON.parse(raw);
			if (typeof parsed === "string" && parsed.trim()) reviewInstructions = parsed.trim();
		} catch {
			const unquoted = raw.replace(/^['"]|['"]$/g, "").trim();
			if (unquoted) reviewInstructions = unquoted;
		}
	}
	const secretMatch = /^\s{10}([A-Z][A-Z0-9_]*):\s*\$\{\{\s*secrets\.\1\s*\}\}/m.exec(content);
	const secretName =
		secretMatch && secretMatch[1] !== "GITHUB_TOKEN" ? secretMatch[1] : inferSecretNameForModel(model);
	const splitCsv = (raw: string | undefined): string[] | undefined => {
		if (!raw) return undefined;
		const items = raw
			.split(",")
			.map(part => part.trim())
			.filter(Boolean);
		return items.length > 0 ? items : undefined;
	};
	return {
		model,
		mentions: splitCsv(mentionsRaw),
		allowedAssociations: splitCsv(associationsRaw),
		allowedUsers: splitCsv(usersRaw),
		fallbackModels: splitCsv(fallbackRaw),
		secretName,
		tokenUrl,
		appSlug,
		identityMode: tokenUrl ? "app" : "github-token",
		reviewTrigger,
		...(severityThreshold ? { severityThreshold } : {}),
		...(reviewInstructions ? { reviewInstructions } : {}),
		...(pathSeverityRules.length > 0 ? { pathSeverityRules } : {}),
	};
}
