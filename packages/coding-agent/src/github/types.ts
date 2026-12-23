export type SupportedGithubEventName =
	| "issue_comment"
	| "pull_request_review_comment"
	| "issues"
	| "pull_request"
	| "workflow_dispatch"
	| "schedule";

export type GithubAuthorAssociation =
	| "OWNER"
	| "MEMBER"
	| "COLLABORATOR"
	| "CONTRIBUTOR"
	| "FIRST_TIME_CONTRIBUTOR"
	| "FIRST_TIMER"
	| "MANNEQUIN"
	| "NONE";

export type GithubReviewTriggerPolicy = "mention" | "pr_open" | "every_push";
export type GithubReviewSeverity = "critical" | "high" | "medium" | "low";

export interface GithubPathSeverityRule {
	pathPrefix: string;
	severity: GithubReviewSeverity;
}

export const DEFAULT_GITHUB_REVIEW_TRIGGER: GithubReviewTriggerPolicy = "mention";
export const DEFAULT_GITHUB_SEVERITY_THRESHOLD: GithubReviewSeverity = "medium";

export const DEFAULT_GITHUB_MENTIONS = ["@musepi", "/musepi"] as const;

export const DEFAULT_GITHUB_INSTALL_MODEL = "opencode-go/muse-ember-1.1";
export const DEFAULT_GITHUB_APP_SLUG = "musepibot";
export const DEFAULT_GITHUB_TOKEN_URL =
	"https://musepi-github-broker.universe-yuan.workers.dev/exchange_github_app_token";

export const DEFAULT_ALLOWED_ASSOCIATIONS: readonly GithubAuthorAssociation[] = [
	"OWNER",
	"MEMBER",
	"COLLABORATOR",
] as const;

export interface GithubRepoRef {
	owner: string;
	repo: string;
	fullName: string;
}

export interface GithubReviewCommentContext {
	path: string;
	line?: number;
	originalLine?: number;
	diffHunk?: string;
}

export interface GithubEventContext {
	eventName: SupportedGithubEventName;
	repo: GithubRepoRef;
	actor: string;
	authorAssociation?: string;
	issueNumber?: number;
	isPullRequest: boolean;
	title?: string;
	body?: string;
	commentId?: number;
	commentBody?: string;
	commentUrl?: string;
	reviewComment?: GithubReviewCommentContext;
	headRef?: string;
	baseRef?: string;
	/** Raw trigger text (comment body, issue body, or dispatch prompt). */
	rawPrompt: string;
	/** Prompt with leading/inline trigger mention stripped. */
	instruction: string;
	/** Matched mention token when triggered by a mention, if any. */
	matchedMention?: string;
}

export interface GithubThreadComment {
	id: number;
	author: string;
	body: string;
	createdAt: string;
}

export interface GithubThreadContext {
	title: string;
	body: string;
	state: string;
	author: string;
	url: string;
	isPullRequest: boolean;
	headRef?: string;
	baseRef?: string;
	comments: GithubThreadComment[];
}

export interface GithubAuthorizationResult {
	allowed: boolean;
	reason?: string;
}

export interface GithubRunOptions {
	cwd?: string;
	eventName?: string;
	eventPath?: string;
	repository?: string;
	model?: string;
	fallbackModels?: string[];
	mentions?: string[];
	allowedAssociations?: string[];
	allowedUsers?: string[];
	customPrompt?: string;
	maxTime?: string;
	token?: string;
	tokenUrl?: string;
	useGithubToken?: boolean;
	oidcAudience?: string;
	appSlug?: string;
	apiBaseUrl?: string;
	autoReview?: boolean;
	severityThreshold?: GithubReviewSeverity;
	reviewInstructions?: string;
	pathSeverityRules?: GithubPathSeverityRule[];
	dryRun?: boolean;
	/** Optional override for running the agent (used by tests). */
	runAgent?: (input: GithubAgentInvocation) => Promise<string>;
	/** Optional override for fetch (used by tests). */
	fetchImpl?: typeof fetch;
	/** Optional output sink for human-readable status messages. */
	log?: (message: string) => void;
}

export interface GithubAgentInvocation {
	cwd: string;
	prompt: string;
	model?: string;
	fallbackModels?: string[];
	maxTime?: string;
	githubToken?: string;
	gitAuthorName?: string;
	gitAuthorEmail?: string;
}

export interface GithubRunResult {
	status: "completed" | "skipped" | "unauthorized" | "dry-run";
	reason?: string;
	prompt?: string;
	response?: string;
	replyUrl?: string;
}

export interface GithubInstallOptions {
	cwd?: string;
	workflowPath?: string;
	mentions?: string[];
	model?: string;
	fallbackModels?: string[];
	secretName?: string;
	allowedAssociations?: string[];
	allowedUsers?: string[];
	tokenUrl?: string;
	useGithubToken?: boolean;
	appSlug?: string;
	cliCommand?: string;
	reviewTrigger?: GithubReviewTriggerPolicy;
	severityThreshold?: GithubReviewSeverity;
	reviewInstructions?: string;
	pathSeverityRules?: GithubPathSeverityRule[];
	force?: boolean;
	dryRun?: boolean;
}

export interface GithubInstallResult {
	workflowPath: string;
	repoSlug: string | null;
	model: string;
	secretName: string;
	identityMode: "app" | "github-token";
	tokenUrl?: string;
	appSlug?: string;
	reviewTrigger?: GithubReviewTriggerPolicy;
	severityThreshold?: GithubReviewSeverity;
	reviewInstructions?: string;
	pathSeverityRules?: GithubPathSeverityRule[];
	written: boolean;
	content: string;
}
