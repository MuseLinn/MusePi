import {
	DEFAULT_ALLOWED_ASSOCIATIONS,
	DEFAULT_GITHUB_MENTIONS,
	DEFAULT_GITHUB_SEVERITY_THRESHOLD,
	type GithubAuthorizationResult,
	type GithubEventContext,
	type GithubPathSeverityRule,
	type GithubRepoRef,
	type GithubReviewCommentContext,
	type GithubReviewSeverity,
	type SupportedGithubEventName,
} from "./types";

const VALID_SEVERITIES = new Set<GithubReviewSeverity>(["critical", "high", "medium", "low"]);

/** Parses `prefix:severity,prefix:severity` into validated path severity rules. */
export function parsePathSeverityRules(raw: string | undefined): GithubPathSeverityRule[] {
	if (!raw) return [];
	const rules: GithubPathSeverityRule[] = [];
	for (const part of raw.split(",")) {
		const trimmed = part.trim();
		if (!trimmed) continue;
		const colonIdx = trimmed.lastIndexOf(":");
		if (colonIdx <= 0) continue;
		const pathPrefix = trimmed.slice(0, colonIdx).trim();
		const severity = trimmed
			.slice(colonIdx + 1)
			.trim()
			.toLowerCase() as GithubReviewSeverity;
		if (!pathPrefix || !VALID_SEVERITIES.has(severity)) continue;
		rules.push({ pathPrefix, severity });
	}
	return rules;
}

function buildAutoReviewInstruction(options: {
	severityThreshold?: GithubReviewSeverity;
	reviewInstructions?: string;
	pathSeverityRules?: readonly GithubPathSeverityRule[];
}): string {
	const threshold = options.severityThreshold ?? DEFAULT_GITHUB_SEVERITY_THRESHOLD;
	const lines: string[] = [
		"Perform a concise, evidence-based code review of this pull request.",
		`Report findings at severity **${threshold}** or higher (critical / high / medium / low).`,
		"Do NOT approve, merge, or push commits — post review findings as comments only.",
	];
	if (options.pathSeverityRules && options.pathSeverityRules.length > 0) {
		lines.push("Path-specific severity overrides:");
		for (const rule of options.pathSeverityRules) {
			lines.push(`- \`${rule.pathPrefix}\`: report at **${rule.severity}** or higher`);
		}
	}
	const extra = options.reviewInstructions?.trim();
	if (extra) {
		lines.push("Additional repository review instructions:", extra);
	}
	return lines.join("\n");
}

const SUPPORTED_EVENTS = new Set<SupportedGithubEventName>([
	"issue_comment",
	"pull_request_review_comment",
	"issues",
	"pull_request",
	"workflow_dispatch",
	"schedule",
]);

function asRecord(value: unknown): Record<string, unknown> | undefined {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
	return value as Record<string, unknown>;
}

function asString(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function parseCsvList(raw: string | undefined): string[] {
	if (!raw) return [];
	return raw
		.split(",")
		.map(item => item.trim())
		.filter(item => item.length > 0);
}

export function parseRepoFullName(fullName: string | undefined): GithubRepoRef | null {
	if (!fullName) return null;
	const parts = fullName.trim().split("/");
	if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
	return {
		owner: parts[0],
		repo: parts[1],
		fullName: `${parts[0]}/${parts[1]}`,
	};
}

export interface MentionMatch {
	matched: boolean;
	mention?: string;
	stripped: string;
}

/**
 * Matches a configured mention token (e.g. `@musepi` or `/musepi`) on word boundaries
 * so `@musepi-bot` does not falsely trigger `@musepi`.
 */
export function matchAndStripMention(
	text: string,
	mentions: readonly string[] = DEFAULT_GITHUB_MENTIONS,
): MentionMatch {
	const normalized = mentions.map(m => m.trim()).filter(m => m.length > 0);
	for (const mention of normalized) {
		const pattern = new RegExp(`(^|[\\s([{"'])${escapeRegExp(mention)}(?=$|[\\s,.:;!?\\])}"'])`, "i");
		const match = pattern.exec(text);
		if (!match) continue;
		const mentionStart = match.index + match[1].length;
		const mentionEnd = mentionStart + mention.length;
		const before = text.slice(0, mentionStart).trimEnd();
		const after = text.slice(mentionEnd).replace(/^[\s,.:;-]+/, "");
		const stripped = [before, after]
			.filter(part => part.length > 0)
			.join("\n")
			.trim();
		return { matched: true, mention, stripped };
	}
	return { matched: false, stripped: text.trim() };
}

export function isBotActor(actor: string | undefined): boolean {
	if (!actor) return false;
	const lower = actor.trim().toLowerCase();
	return lower.endsWith("[bot]") || lower === "github-actions";
}

export function checkEventAuthorization(
	ctx: Pick<GithubEventContext, "eventName" | "actor" | "authorAssociation">,
	options: {
		allowedAssociations?: readonly string[];
		allowedUsers?: readonly string[];
	} = {},
): GithubAuthorizationResult {
	// Scheduled and manual workflow_dispatch runs are initiated by repo automation or
	// users who already hold write/actions dispatch permission on the repository.
	if (ctx.eventName === "schedule" || ctx.eventName === "workflow_dispatch") {
		return { allowed: true };
	}

	if (isBotActor(ctx.actor)) {
		return {
			allowed: false,
			reason: `Ignoring event from bot actor "${ctx.actor}" to prevent reply loops.`,
		};
	}

	const allowedUsers = (options.allowedUsers ?? []).map(u => u.trim().toLowerCase()).filter(Boolean);
	if (allowedUsers.length > 0) {
		if (allowedUsers.includes(ctx.actor.toLowerCase())) {
			return { allowed: true };
		}
		return {
			allowed: false,
			reason: `Actor "${ctx.actor}" is not in the configured allowed users list.`,
		};
	}

	const allowedAssociations = (
		options.allowedAssociations && options.allowedAssociations.length > 0
			? options.allowedAssociations
			: DEFAULT_ALLOWED_ASSOCIATIONS
	).map(a => a.trim().toUpperCase());

	const association = ctx.authorAssociation?.toUpperCase();
	if (association && allowedAssociations.includes(association)) {
		return { allowed: true };
	}

	return {
		allowed: false,
		reason: `Actor "${ctx.actor}" has association "${association ?? "NONE"}", which is not in [${allowedAssociations.join(", ")}].`,
	};
}

export function parseGithubEvent(input: {
	eventName: string;
	payload: unknown;
	repository?: string;
	mentions?: readonly string[];
	customPrompt?: string;
	autoReview?: boolean;
	severityThreshold?: GithubReviewSeverity;
	reviewInstructions?: string;
	pathSeverityRules?: readonly GithubPathSeverityRule[];
}): { context?: GithubEventContext; skipReason?: string } {
	if (!SUPPORTED_EVENTS.has(input.eventName as SupportedGithubEventName)) {
		return { skipReason: `Unsupported GitHub event "${input.eventName}".` };
	}
	const eventName = input.eventName as SupportedGithubEventName;
	const root = asRecord(input.payload) ?? {};
	const repositoryObj = asRecord(root.repository);
	const repo = parseRepoFullName(input.repository ?? asString(repositoryObj?.full_name));
	if (!repo) {
		return { skipReason: "Could not determine GitHub repository (owner/repo)." };
	}

	const sender = asRecord(root.sender);
	const mentions = input.mentions && input.mentions.length > 0 ? input.mentions : DEFAULT_GITHUB_MENTIONS;

	if (eventName === "issue_comment") {
		const comment = asRecord(root.comment);
		const issue = asRecord(root.issue);
		const commentBody = asString(comment?.body) ?? "";
		const commentUser = asRecord(comment?.user);
		const actor = asString(commentUser?.login) ?? asString(sender?.login) ?? "";
		const authorAssociation = asString(comment?.author_association);
		const mentionMatch = matchAndStripMention(commentBody, mentions);
		if (!mentionMatch.matched && !input.customPrompt) {
			return { skipReason: `Comment does not mention any of [${mentions.join(", ")}].` };
		}
		const instruction = input.customPrompt?.trim() || mentionMatch.stripped || commentBody.trim();
		return {
			context: {
				eventName,
				repo,
				actor,
				authorAssociation,
				issueNumber: asNumber(issue?.number),
				isPullRequest: Boolean(issue?.pull_request),
				title: asString(issue?.title),
				body: asString(issue?.body) ?? "",
				commentId: asNumber(comment?.id),
				commentBody,
				commentUrl: asString(comment?.html_url),
				rawPrompt: commentBody,
				instruction,
				matchedMention: mentionMatch.mention,
			},
		};
	}

	if (eventName === "pull_request_review_comment") {
		const comment = asRecord(root.comment);
		const pr = asRecord(root.pull_request);
		const commentBody = asString(comment?.body) ?? "";
		const commentUser = asRecord(comment?.user);
		const actor = asString(commentUser?.login) ?? asString(sender?.login) ?? "";
		const authorAssociation = asString(comment?.author_association);
		const mentionMatch = matchAndStripMention(commentBody, mentions);
		if (!mentionMatch.matched && !input.customPrompt) {
			return { skipReason: `Review comment does not mention any of [${mentions.join(", ")}].` };
		}
		const reviewComment: GithubReviewCommentContext | undefined = asString(comment?.path)
			? {
					path: asString(comment?.path) ?? "",
					line: asNumber(comment?.line),
					originalLine: asNumber(comment?.original_line),
					diffHunk: asString(comment?.diff_hunk),
				}
			: undefined;
		const head = asRecord(pr?.head);
		const base = asRecord(pr?.base);
		const instruction = input.customPrompt?.trim() || mentionMatch.stripped || commentBody.trim();
		return {
			context: {
				eventName,
				repo,
				actor,
				authorAssociation,
				issueNumber: asNumber(pr?.number),
				isPullRequest: true,
				title: asString(pr?.title),
				body: asString(pr?.body) ?? "",
				commentId: asNumber(comment?.id),
				commentBody,
				commentUrl: asString(comment?.html_url),
				reviewComment,
				headRef: asString(head?.ref),
				baseRef: asString(base?.ref),
				rawPrompt: commentBody,
				instruction,
				matchedMention: mentionMatch.mention,
			},
		};
	}

	if (eventName === "issues") {
		const issue = asRecord(root.issue);
		const issueUser = asRecord(issue?.user);
		const actor = asString(issueUser?.login) ?? asString(sender?.login) ?? "";
		const authorAssociation = asString(issue?.author_association);
		const title = asString(issue?.title) ?? "";
		const body = asString(issue?.body) ?? "";
		const combined = `${title}\n${body}`.trim();
		const mentionMatch = matchAndStripMention(combined, mentions);
		if (!mentionMatch.matched && !input.customPrompt) {
			return {
				skipReason: `Issue does not mention any of [${mentions.join(", ")}] and no custom prompt was provided.`,
			};
		}
		return {
			context: {
				eventName,
				repo,
				actor,
				authorAssociation,
				issueNumber: asNumber(issue?.number),
				isPullRequest: false,
				title,
				body,
				rawPrompt: combined,
				instruction: input.customPrompt?.trim() || mentionMatch.stripped || combined,
				matchedMention: mentionMatch.mention,
			},
		};
	}

	if (eventName === "pull_request") {
		const pr = asRecord(root.pull_request);
		const prUser = asRecord(pr?.user);
		const actor = asString(prUser?.login) ?? asString(sender?.login) ?? "";
		const authorAssociation = asString(pr?.author_association);
		const title = asString(pr?.title) ?? "";
		const body = asString(pr?.body) ?? "";
		const head = asRecord(pr?.head);
		const base = asRecord(pr?.base);
		const combined = `${title}\n${body}`.trim();
		const mentionMatch = matchAndStripMention(combined, mentions);
		if (!mentionMatch.matched && !input.customPrompt && !input.autoReview) {
			return {
				skipReason: `Pull request does not mention any of [${mentions.join(", ")}] and no custom prompt was provided.`,
			};
		}
		const autoInstruction =
			!mentionMatch.matched && !input.customPrompt && input.autoReview
				? buildAutoReviewInstruction({
						severityThreshold: input.severityThreshold,
						reviewInstructions: input.reviewInstructions,
						pathSeverityRules: input.pathSeverityRules,
					})
				: undefined;
		return {
			context: {
				eventName,
				repo,
				actor,
				authorAssociation,
				issueNumber: asNumber(pr?.number),
				isPullRequest: true,
				title,
				body,
				headRef: asString(head?.ref),
				baseRef: asString(base?.ref),
				rawPrompt: combined,
				instruction: input.customPrompt?.trim() || autoInstruction || mentionMatch.stripped || combined,
				matchedMention: mentionMatch.mention,
			},
		};
	}

	// workflow_dispatch or schedule
	const inputs = asRecord(root.inputs);
	const dispatchPrompt = asString(inputs?.prompt);
	const instruction = input.customPrompt?.trim() || dispatchPrompt?.trim();
	if (!instruction) {
		return { skipReason: `Event "${eventName}" requires --prompt or inputs.prompt.` };
	}
	const actor = asString(sender?.login) ?? "github-actions";
	return {
		context: {
			eventName,
			repo,
			actor,
			isPullRequest: false,
			rawPrompt: instruction,
			instruction,
		},
	};
}
