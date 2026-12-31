/**
 * GitHubService — the `github.*` surface (PR/issue center, gh auth, host
 * accounts) as an L2 daemon service.
 *
 * Seam:
 * - Input: `github.*` routes, the connection cwd, and the daemon-owned git
 *   account store (`git-accounts.ts`) plus its gh CLI runner (`github-cli.ts`).
 * - Output: the JSON shapes the PR/issue panes render, gh auth state, and
 *   connect/disconnect acks. Network failures come back as `{ error }` rather
 *   than throws so a flaky gh never fails the whole RPC batch.
 * - Lifecycle: stateless. The device-flow token lives in the account store,
 *   not in this service.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { type Api, completeSimple, type Model } from "@musepi/pi-ai";
import {
	getModelMatchPreferences,
	isModelRoleAliasValue,
	resolveConfiguredModelPatterns,
	resolveModelRoleValue,
	resolveRoleSelection,
} from "../../config/model-resolver";
import {
	checkoutGithubPrWorktree,
	inferSecretNameForModel,
	installGithubWorkflow,
	parseGithubWorkflowYaml,
	parsePrNumber,
	resolveDefaultGithubInstallModel,
} from "../../github";
import { isRetryableSummaryError, resolveSessionSummaryModelChain } from "../../session/summary-model";
import { probeRepoOrigin } from "../../utils/github-agent-auth";
import {
	parseGhAuthStatusScopes,
	parseGithubScopesHeader,
	parseGithubTokenScopes,
	resolveGithubDeviceFlowScopes,
} from "../../utils/github-scopes";
import {
	clearRepoBinding,
	getGitTokenStorageBackend,
	getGitTokenStorageIssue,
	gitApiBaseForHost,
	listGitAccounts,
	listRepoBindings,
	markGitAccountInvalid,
	markGitAccountValid,
	normalizeGitHost,
	removeAllGitAccounts,
	removeGitAccount,
	setActiveGitAccount,
	setRepoBinding,
	updateGitAccountIdentity,
	updateGitAccountScopes,
	upsertGitAccount,
	validateGitHubToken,
} from "../git-accounts";
import { canonicalRepoRemoteKey, isRemoteUrl, parseRemoteOrigin, parseRepoRemoteKey } from "../git-origin";
import { runGit, runGitRead } from "../git-runner";
import { gitTokenVaultErrorText } from "../git-token-vault";
import {
	classifyNetworkError,
	friendlyNetworkError,
	ghPath,
	lookupGithubIdentityWithGh,
	parseRepoList,
	readGhToken,
	remoteOriginFor,
	type RepoListRow,
	runGh,
	validRepoSlug,
	writeGhToken,
} from "../github-cli";
import { commentOnGithub, normalizeGithubReviewers, reviewOnGithub } from "../github-mutations";
import { readGithubPrReviewComments } from "../github-pr-review";
import type { DaemonSessionHost } from "../session-host";
import type { DaemonService } from "./types";

const GITHUB_SUMMARY_SYSTEM_PROMPT =
	"You summarize a GitHub pull request or issue for a developer mid-scan. " +
	"Reply in markdown, at most ~180 words: what it does, why, the notable risks or open questions, and the current state. " +
	"Use only the material given; never invent file names, numbers, or decisions that are not in it.";

/** Append a reply-language directive matching the client/settings locale while
 *  keeping code identifiers, paths, branch names, and error literals verbatim. */
export function buildGithubSummarySystemPrompt(locale?: string): string {
	const tag = typeof locale === "string" ? locale.trim() : "";
	if (!tag || !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(tag)) return GITHUB_SUMMARY_SYSTEM_PROMPT;
	const lower = tag.toLowerCase();
	const language =
		lower === "zh-tw" || lower === "zh-hk" || lower.startsWith("zh-hant")
			? `Traditional Chinese (${tag})`
			: lower === "zh" || lower === "zh-cn" || lower.startsWith("zh-hans")
				? `Simplified Chinese (${tag})`
				: `the language identified by BCP-47 tag "${tag}"`;
	return (
		`${GITHUB_SUMMARY_SYSTEM_PROMPT} ` +
		`Write the summary in ${language}. ` +
		"Keep code identifiers, file paths, branch names, API names, PR/issue numbers, and quoted error literals in their original language."
	);
}

function truncate(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max)}\n…(truncated)` : text;
}

/** The user-turn payload for `summary`: title/state/author, diff size for
 *  PRs, body, and the first comments — each field capped so one huge PR
 *  body cannot blow the context budget of a summary call. Pure; exported
 *  for tests. */
export function buildGithubSummaryPrompt(
	kind: "pr" | "issue",
	item: {
		title?: unknown;
		body?: unknown;
		state?: unknown;
		author?: { login?: unknown } | null;
		additions?: unknown;
		deletions?: unknown;
		changedFiles?: unknown;
		comments?: Array<{ author?: { login?: unknown }; body?: unknown }> | null;
	},
): string {
	const lines: string[] = [
		`${kind === "pr" ? "Pull request" : "Issue"}: ${String(item.title ?? "")}`,
		`State: ${String(item.state ?? "")} · Author: ${String(item.author?.login ?? "")}`,
	];
	if (kind === "pr") {
		lines.push(
			`Diff: +${String(item.additions ?? "?")} −${String(item.deletions ?? "?")} across ${String(item.changedFiles ?? "?")} file(s)`,
		);
	}
	lines.push("", "Body:", truncate(String(item.body ?? ""), 6000));
	const comments = (item.comments ?? []).slice(0, 10);
	if (comments.length > 0) {
		lines.push("", "Recent comments:");
		for (const comment of comments) {
			lines.push(`- @${String(comment.author?.login ?? "")}: ${truncate(String(comment.body ?? ""), 600)}`);
		}
	}
	return lines.join("\n");
}

/** gh `--repo` flag for a caller-supplied slug; empty when absent/invalid
 *  (cwd resolution then decides, exactly as before). */
export function ghRepoFlag(params: { repo?: unknown }): string[] {
	const slug = validRepoSlug(params.repo);
	return slug ? ["--repo", slug] : [];
}

export { validRepoSlug } from "../github-cli";

type RepoBindingTarget = { key: string; host: string; kind: "remote" | "path" };
type RepoBindingTargetError = { error: string };

function hostMismatch(accountHost: string, repoHost: string): RepoBindingTargetError {
	return { error: `account host ${accountHost} does not match repository host ${repoHost}` };
}

function repoTargetFromKey(key: string, accountHost: string): RepoBindingTarget | RepoBindingTargetError {
	if (key.startsWith("remote:")) {
		const parsed = parseRepoRemoteKey(key);
		if (!parsed) return { error: "invalid repository key" };
		if (parsed.host !== accountHost) return hostMismatch(accountHost, parsed.host);
		return { key: canonicalRepoRemoteKey(parsed.host, parsed.slug), host: parsed.host, kind: "remote" };
	}
	if (key.startsWith("path:")) {
		const rest = key.slice("path:".length);
		if (!rest) return { error: "invalid repository key" };
		return { key: `path:${rest}`, host: accountHost, kind: "path" };
	}
	return { error: "invalid repository key" };
}

function repoTargetFromPath(dir: string, accountHost: string): RepoBindingTarget | RepoBindingTargetError {
	const abs = path.resolve(dir);
	if (!fs.existsSync(abs)) return { error: "repository path not found" };
	const origin = probeRepoOrigin(abs);
	if (origin.remoteKey && origin.host) {
		if (origin.host !== accountHost) return hostMismatch(accountHost, origin.host);
		return { key: origin.remoteKey, host: origin.host, kind: "remote" };
	}
	return { key: origin.pathKey, host: accountHost, kind: "path" };
}

/** Resolve a repo binding target from a URL, canonical key or local path.
 *  Remote origins are canonicalized (HTTPS/SSH → one key) and must match the
 *  account's host; local paths without a parseable origin fall back to a path key. */
function repoTargetFromRepoInput(value: string, accountHost: string): RepoBindingTarget | RepoBindingTargetError {
	const trimmed = value.trim();
	if (!trimmed) return { error: "repo required" };
	if (trimmed.startsWith("remote:") || trimmed.startsWith("path:")) return repoTargetFromKey(trimmed, accountHost);
	if (isRemoteUrl(trimmed)) {
		const parsed = parseRemoteOrigin(trimmed);
		if (!parsed.slug) return { error: "invalid repository URL" };
		if (parsed.host !== accountHost) return hostMismatch(accountHost, parsed.host);
		return { key: canonicalRepoRemoteKey(parsed.host, parsed.slug), host: parsed.host, kind: "remote" };
	}
	return repoTargetFromPath(trimmed, accountHost);
}

/** `repoList` cache lifetime (see GitHubService.#repoListCache). */
const REPO_LIST_TTL_MS = 5 * 60_000;

export class GitHubService implements DaemonService {
	readonly key = "github";
	readonly routes = {
		"github.prs": "prs",
		"github.prChecks": "prChecks",
		"github.prStatus": "prStatus",
		"github.issues": "issues",
		"github.prCreate": "prCreate",
		"github.prView": "prView",
		"github.prReview": "prReview",
		"github.prMerge": "prMerge",
		"github.prState": "prState",
		"github.prEdit": "prEdit",
		"github.issueView": "issueView",
		"github.issueState": "issueState",
		"github.issueComment": "issueComment",
		"github.prComment": "prComment",
		"github.summary": "summary",
		"github.authStatus": "authStatus",
		"github.authStart": "authStart",
		"github.authPoll": "authPoll",
		"github.accountList": "accountList",
		"github.accountSetActive": "accountSetActive",
		"github.repoBindingList": "repoBindingList",
		"github.repoBindingSet": "repoBindingSet",
		"github.repoBindingClear": "repoBindingClear",
		"github.patConnect": "patConnect",
		"github.accountRemove": "accountRemove",
		"github.authLogout": "authLogout",
		"github.repoInfo": "repoInfo",
		"github.repoList": "repoList",
		"github.runnerStatus": "runnerStatus",
		"github.runnerSetup": "runnerSetup",
		"github.prCheckoutWorktree": "prCheckoutWorktree",
	} as const;

	constructor(
		// registry/settings are optional here: every other github route
		// works host-less, and only `summary` needs a model. Optional keeps
		// the route-coverage fake (cwd only) compiling.
		private readonly host: Pick<DaemonSessionHost, "cwd"> & Partial<Pick<DaemonSessionHost, "registry" | "settings">>,
		private readonly deps: {
			fetch?: (url: string, init?: RequestInit) => Promise<Response>;
			ghPath?: () => string | null;
			runGh?: typeof runGh;
			lookupIdentity?: (token: string) => Promise<{ login?: string; email?: string; userId?: number } | null>;
		} = {},
	) {}

	#fetch(): (url: string, init?: RequestInit) => Promise<Response> {
		return this.deps.fetch ?? fetch;
	}

	#gh(): string | null {
		return (this.deps.ghPath ?? ghPath)();
	}

	#runGh(...args: Parameters<typeof runGh>): ReturnType<typeof runGh> {
		return (this.deps.runGh ?? runGh)(...args);
	}

	async #lookupIdentity(token: string): Promise<{ login?: string; email?: string; userId?: number } | null> {
		if (this.deps.lookupIdentity) return this.deps.lookupIdentity(token);
		return lookupGithubIdentityWithGh(token, { ghPath: this.deps.ghPath ?? ghPath });
	}

	/** Best-effort `X-OAuth-Scopes` probe for a freshly issued device-flow
	 *  token. Fine-grained PATs/App tokens may omit the header -> undefined
	 *  (unknown), which never blocks existing behavior. */
	async #probeTokenScopes(host: string, token: string): Promise<string[] | undefined> {
		try {
			const resp = await this.#fetch()(`${gitApiBaseForHost(host)}/user`, {
				headers: {
					Authorization: `Bearer ${token}`,
					Accept: "application/vnd.github+json",
					"X-GitHub-Api-Version": "2022-11-28",
				},
				signal: AbortSignal.timeout(5_000),
			});
			if (!resp.ok) return undefined;
			return parseGithubScopesHeader(resp.headers.get("x-oauth-scopes"));
		} catch {
			return undefined;
		}
	}

	/** `repoList` process cache (keyed by limit): the picker remounts often
	 *  and `gh repo list` is a network call; the list itself changes rarely.
	 *  TTL mirrors the origin-probe cache's "session truth" grain but expires
	 *  so a newly pushed repo still shows up. Failures are never cached. */
	readonly #repoListCache = new Map<number, { at: number; repos: RepoListRow[] }>();

	async prs(params: unknown): Promise<unknown> {
		// Pull-request list for the right-pane PR center. Uses the
		// `gh` CLI when available (same credentials the user's shell
		// has); reports a clear error otherwise. Extended fields
		// (checks rollup, mergeability, review decision) drive the
		// list's per-row status dots and the current-branch card.
		// `state` passes through to gh (open|closed|merged|all,
		// default open) for the board's state filter. The board now
		// always asks for `all` and narrows client-side by scope, so
		// the limit is the one-fetch ceiling for every scope at once —
		// 100 keeps recently merged PRs from crowding open ones out of
		// a 50-row window.
		const p = (params ?? {}) as { cwd?: string; state?: unknown; repo?: unknown };
		// Session cwd when the caller passes it (GUI PR pane) — the
		// host cwd is the daemon launch dir, which may be a different
		// repo (git RPC cwd-isolation parity).
		const cwd = p.cwd && p.cwd.trim() !== "" ? path.resolve(p.cwd) : this.host.cwd();
		const stateRaw = typeof p.state === "string" ? p.state : "open";
		const state = ["open", "closed", "merged", "all"].includes(stateRaw) ? stateRaw : "open";
		const res = await runGh(cwd, [
			"pr",
			"list",
			"--state",
			state,
			"--limit",
			"100",
			"--json",
			"number,title,author,isDraft,state,headRefName,baseRefName,createdAt,updatedAt,url,comments,statusCheckRollup,mergeable,mergeStateStatus,reviewDecision,additions,deletions,changedFiles,reviewRequests,assignees,labels",
			...ghRepoFlag(p),
		]);
		if (res.exitCode === null) return { error: "gh CLI not installed" };
		if (res.exitCode !== 0) {
			const err = res.stderr.trim();
			return { error: err.includes("not found") ? "gh CLI not installed" : err || "gh unavailable" };
		}
		try {
			return { prs: JSON.parse(res.stdout) };
		} catch {
			return { error: "invalid gh output" };
		}
	}

	/** Origin slug for the board's repo picker: `owner/repo` parsed from the
	 *  cwd's origin remote (same probe `runGh` uses for token host selection).
	 *  Fail-soft: no origin / unparseable URL → slug null, never an error —
	 *  the picker falls back to the directory name. */
	async repoInfo(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as { cwd?: string };
		const cwd = p.cwd && p.cwd.trim() !== "" ? path.resolve(p.cwd) : this.host.cwd();
		const origin = await remoteOriginFor(cwd);
		return { slug: origin.slug, host: origin.host };
	}

	/** The authenticated user's remote repositories (`gh repo list`), newest
	 *  first — the board picker's remote group and the all-repos aggregate's
	 *  repo set. Read-only; fail-soft to an empty list + error note so the
	 *  picker degrades to local projects when gh is missing/unauthed.
	 *  `gh repo list --json nameWithOwner,updatedAt,url` needs no repo
	 *  context, so it runs from the daemon's own cwd. */
	async repoList(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as { limit?: unknown };
		const limitRaw = Number(p.limit);
		const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 200) : 100;
		const cached = this.#repoListCache.get(limit);
		if (cached && Date.now() - cached.at < REPO_LIST_TTL_MS) return { repos: cached.repos };
		const res = await runGh(this.host.cwd(), [
			"repo",
			"list",
			"--limit",
			String(limit),
			"--json",
			"nameWithOwner,updatedAt,url",
		]);
		if (res.exitCode === null) return { repos: [], error: "gh CLI not installed" };
		if (res.exitCode !== 0) {
			const err = res.stderr.trim();
			return { repos: [], error: err.includes("not found") ? "gh CLI not installed" : err || "gh unavailable" };
		}
		try {
			const repos = parseRepoList(res.stdout);
			this.#repoListCache.set(limit, { at: Date.now(), repos });
			return { repos };
		} catch {
			return { repos: [], error: "invalid gh output" };
		}
	}

	async prStatus(params: unknown): Promise<unknown> {
		// The PR belonging to the repo's CURRENT branch (gh resolves
		// the branch itself). No PR → { pr: null }, NOT an error —
		// the panel shows the create form there. 15s cap: network.
		const p = (params ?? {}) as { cwd?: string };
		const cwd = p.cwd && p.cwd.trim() !== "" ? path.resolve(p.cwd) : this.host.cwd();
		const res = await runGh(cwd, [
			"pr",
			"view",
			"--json",
			"number,title,state,isDraft,url,baseRefName,headRefName,mergeable,mergeStateStatus,reviewDecision,statusCheckRollup",
		]);
		if (res.exitCode === null) return { error: "gh CLI not installed" };
		if (res.exitCode !== 0) {
			const err = res.stderr.trim();
			if (/no pull requests found|could not resolve|no pull request/i.test(err)) return { pr: null };
			return { error: err.includes("not found") ? "gh CLI not installed" : err || "gh unavailable" };
		}
		try {
			return { pr: JSON.parse(res.stdout) };
		} catch {
			return { error: "invalid gh output" };
		}
	}

	async issues(params: unknown): Promise<unknown> {
		// Issue list for the right-pane Issues subtab. `state` passes
		// through to gh (open|closed|all, default open); label and
		// author filters arrive from the pane's filter row.
		const p = (params ?? {}) as { cwd?: string; state?: unknown; label?: unknown; author?: unknown; repo?: unknown };
		const cwd = p.cwd && p.cwd.trim() !== "" ? path.resolve(p.cwd) : this.host.cwd();
		const stateRaw = typeof p.state === "string" ? p.state : "open";
		const state = ["open", "closed", "all"].includes(stateRaw) ? stateRaw : "open";
		const args = [
			"issue",
			"list",
			"--state",
			state,
			"--limit",
			"50",
			"--json",
			"number,title,state,author,labels,updatedAt,url,comments",
		];
		if (typeof p.label === "string" && p.label.trim() !== "") args.push("--label", p.label.trim());
		if (typeof p.author === "string" && p.author.trim() !== "") args.push("--author", p.author.trim());
		args.push(...ghRepoFlag(p));
		const res = await runGh(cwd, args);
		if (res.exitCode === null) return { error: "gh CLI not installed" };
		if (res.exitCode !== 0) {
			const err = res.stderr.trim();
			return { error: err.includes("not found") ? "gh CLI not installed" : err || "gh unavailable" };
		}
		try {
			return { issues: JSON.parse(res.stdout) };
		} catch {
			return { error: "invalid gh output" };
		}
	}

	async prCreate(params: unknown): Promise<unknown> {
		// Create a PR for the repo's current branch. Push first via
		// git.push (the panel's button chains them); gh prints the
		// new PR's URL on stdout — parsed, not --json (field support
		// varies across gh versions).
		const p = (params ?? {}) as {
			cwd?: string;
			title?: unknown;
			body?: unknown;
			base?: unknown;
			draft?: unknown;
		};
		const title = typeof p.title === "string" ? p.title.trim() : "";
		if (!title) return { error: "title required" };
		const cwd = p.cwd && p.cwd.trim() !== "" ? path.resolve(p.cwd) : this.host.cwd();
		const args = ["pr", "create", "--title", title];
		const body = typeof p.body === "string" ? p.body : "";
		args.push("--body", body || title);
		if (typeof p.base === "string" && p.base.trim() !== "") args.push("--base", p.base.trim());
		if (p.draft === true) args.push("--draft");
		const res = await runGh(cwd, args, 30_000);
		if (res.exitCode === null) return { error: "gh CLI not installed" };
		if (res.exitCode !== 0) {
			return { error: res.stderr.trim() || "gh pr create failed" };
		}
		const url = /https?:\/\/\S+/.exec(res.stdout)?.[0];
		return url ? { url } : { error: "gh pr create returned no URL" };
	}

	async prView(params: unknown): Promise<unknown> {
		// Single-PR detail for the board's preview pane: body, comments,
		// reviews, labels, reviewers/assignees — everything the list
		// row doesn't carry. `no pull requests found` → { pr: null }.
		const p = (params ?? {}) as { cwd?: string; number?: unknown; repo?: unknown };
		const num = Number(p.number);
		if (!Number.isInteger(num) || num <= 0) return { error: "number required" };
		const cwd = p.cwd && p.cwd.trim() !== "" ? path.resolve(p.cwd) : this.host.cwd();
		const [res, review] = await Promise.all([
			runGh(cwd, [
				"pr",
				"view",
				String(num),
				"--json",
				"number,title,body,author,state,isDraft,url,labels,reviewRequests,assignees,milestone,comments,reviews,statusCheckRollup,mergeable,mergeStateStatus,reviewDecision,headRefName,baseRefName,createdAt,updatedAt,closedAt,additions,deletions,changedFiles",
				...ghRepoFlag(p),
			]),
			readGithubPrReviewComments(cwd, num, runGh, validRepoSlug(p.repo) ?? undefined),
		]);
		if (res.exitCode === null) return { error: "gh CLI not installed" };
		if (res.exitCode !== 0) {
			const err = res.stderr.trim();
			if (/no pull requests found|could not resolve|no pull request/i.test(err)) return { pr: null };
			return { error: err.includes("not found") ? "gh CLI not installed" : err || "gh unavailable" };
		}
		try {
			const pr = JSON.parse(res.stdout) as {
				reviewRequests?: { login?: string; slug?: string; name?: string }[];
			};
			return {
				pr: {
					...pr,
					reviewers: normalizeGithubReviewers(pr.reviewRequests),
					reviewComments: review.comments,
					...(review.error ? { reviewCommentsError: review.error } : {}),
				},
			};
		} catch {
			return { error: "invalid gh output" };
		}
	}

	async prChecks(params: unknown): Promise<unknown> {
		// CI for one PR, at the level a person actually needs: which check is
		// which, and what its bucket is. `gh pr checks --json` reports `bucket`
		// (pass / fail / pending / skipping / cancel), which is the same
		// classification the row's single light already implies — so the detail
		// view and the list can never disagree about whether a PR is green.
		//
		// Exit code 8 means "some checks pending", not failure: `gh` exits
		// non-zero for that case, so the parsed body is what decides, never the
		// exit code alone.
		const p = (params ?? {}) as { cwd?: string; number?: unknown; repo?: unknown };
		const num = Number(p.number);
		if (!Number.isInteger(num) || num <= 0) return { error: "number required" };
		const cwd = p.cwd && p.cwd.trim() !== "" ? path.resolve(p.cwd) : this.host.cwd();
		const res = await runGh(cwd, [
			"pr",
			"checks",
			String(num),
			"--json",
			"name,state,bucket,link,description,startedAt,completedAt",
			...ghRepoFlag(p),
		]);
		if (res.exitCode === null) return { error: "gh CLI not installed" };
		// 8 = pending, which still carries a usable body; anything above that
		// without a parseable body is a real failure.
		if (res.exitCode !== 0 && res.exitCode !== 8) {
			const err = res.stderr.trim();
			if (/no checks reported|no pull requests found/i.test(err)) return { checks: [] };
			return { error: err.includes("not found") ? "gh CLI not installed" : err || "gh unavailable" };
		}
		try {
			const checks = JSON.parse(res.stdout || "[]") as unknown[];
			return { checks: Array.isArray(checks) ? checks : [] };
		} catch {
			return { error: "invalid gh output" };
		}
	}

	async prReview(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as { cwd?: string; number?: unknown; event?: unknown; body?: unknown; repo?: unknown };
		if (p.event !== "approve" && p.event !== "request-changes") return { error: "review event required" };
		const cwd = p.cwd && p.cwd.trim() !== "" ? path.resolve(p.cwd) : this.host.cwd();
		return reviewOnGithub(
			cwd,
			Number(p.number),
			p.event,
			typeof p.body === "string" ? p.body : "",
			runGh,
			ghRepoFlag(p),
		);
	}

	async prMerge(params: unknown): Promise<unknown> {
		// Merge a PR from the board preview (method picker → confirm).
		// 30s cap: gh may push the merge commit and delete nothing (the
		// branch is kept — deletion surprises users mid-work).
		const p = (params ?? {}) as { cwd?: string; number?: unknown; method?: unknown; repo?: unknown };
		const num = Number(p.number);
		if (!Number.isInteger(num) || num <= 0) return { error: "number required" };
		const methodRaw = typeof p.method === "string" ? p.method : "merge";
		const method = ["merge", "squash", "rebase"].includes(methodRaw) ? methodRaw : "merge";
		const cwd = p.cwd && p.cwd.trim() !== "" ? path.resolve(p.cwd) : this.host.cwd();
		const res = await runGh(cwd, ["pr", "merge", String(num), `--${method}`, ...ghRepoFlag(p)], 30_000);
		if (res.exitCode === null) return { error: "gh CLI not installed" };
		if (res.exitCode !== 0) {
			return { error: res.stderr.trim() || "gh pr merge failed" };
		}
		return { ok: true };
	}

	async prState(params: unknown): Promise<unknown> {
		// Close or reopen a PR from the board preview.
		const p = (params ?? {}) as { cwd?: string; number?: unknown; state?: unknown; repo?: unknown };
		const num = Number(p.number);
		if (!Number.isInteger(num) || num <= 0) return { error: "number required" };
		const state = p.state === "open" ? "reopen" : "close";
		const cwd = p.cwd && p.cwd.trim() !== "" ? path.resolve(p.cwd) : this.host.cwd();
		const res = await runGh(cwd, ["pr", state, String(num), ...ghRepoFlag(p)]);
		if (res.exitCode === null) return { error: "gh CLI not installed" };
		if (res.exitCode !== 0) {
			return { error: res.stderr.trim() || `gh pr ${state} failed` };
		}
		return { ok: true };
	}

	async prEdit(params: unknown): Promise<unknown> {
		// Label / reviewer edits from the board preview. Every list is
		// optional; nothing to do is a no-op success.
		const p = (params ?? {}) as {
			cwd?: string;
			number?: unknown;
			repo?: unknown;
			addLabels?: unknown;
			removeLabels?: unknown;
			addReviewers?: unknown;
			removeReviewers?: unknown;
		};
		const num = Number(p.number);
		if (!Number.isInteger(num) || num <= 0) return { error: "number required" };
		const list = (v: unknown): string[] =>
			Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "") : [];
		const addLabels = list(p.addLabels);
		const removeLabels = list(p.removeLabels);
		const addReviewers = list(p.addReviewers);
		const removeReviewers = list(p.removeReviewers);
		if (addLabels.length + removeLabels.length + addReviewers.length + removeReviewers.length === 0) {
			return { ok: true };
		}
		const cwd = p.cwd && p.cwd.trim() !== "" ? path.resolve(p.cwd) : this.host.cwd();
		const args = ["pr", "edit", String(num)];
		for (const l of addLabels) args.push("--add-label", l);
		for (const l of removeLabels) args.push("--remove-label", l);
		for (const r of addReviewers) args.push("--add-reviewer", r);
		for (const r of removeReviewers) args.push("--remove-reviewer", r);
		args.push(...ghRepoFlag(p));
		const res = await runGh(cwd, args);
		if (res.exitCode === null) return { error: "gh CLI not installed" };
		if (res.exitCode !== 0) {
			return { error: res.stderr.trim() || "gh pr edit failed" };
		}
		return { ok: true };
	}

	async issueView(params: unknown): Promise<unknown> {
		// Single-issue detail for the issues tab preview: body, labels,
		// assignees, comments. `no issues found` → { issue: null }.
		const p = (params ?? {}) as { cwd?: string; number?: unknown; repo?: unknown };
		const num = Number(p.number);
		if (!Number.isInteger(num) || num <= 0) return { error: "number required" };
		const cwd = p.cwd && p.cwd.trim() !== "" ? path.resolve(p.cwd) : this.host.cwd();
		const res = await runGh(cwd, [
			"issue",
			"view",
			String(num),
			"--json",
			"number,title,body,state,author,labels,assignees,milestone,comments,url,createdAt,updatedAt,closedAt",
			...ghRepoFlag(p),
		]);
		if (res.exitCode === null) return { error: "gh CLI not installed" };
		if (res.exitCode !== 0) {
			const err = res.stderr.trim();
			if (/no issues found/i.test(err)) return { issue: null };
			return { error: err.includes("not found") ? "gh CLI not installed" : err || "gh unavailable" };
		}
		try {
			return { issue: JSON.parse(res.stdout) };
		} catch {
			return { error: "invalid gh output" };
		}
	}

	async issueState(params: unknown): Promise<unknown> {
		// Close or reopen an issue from the issues tab preview.
		const p = (params ?? {}) as { cwd?: string; number?: unknown; state?: unknown; repo?: unknown };
		const num = Number(p.number);
		if (!Number.isInteger(num) || num <= 0) return { error: "number required" };
		const state = p.state === "open" ? "reopen" : "close";
		const cwd = p.cwd && p.cwd.trim() !== "" ? path.resolve(p.cwd) : this.host.cwd();
		const res = await runGh(cwd, ["issue", state, String(num), ...ghRepoFlag(p)]);
		if (res.exitCode === null) return { error: "gh CLI not installed" };
		if (res.exitCode !== 0) {
			return { error: res.stderr.trim() || `gh issue ${state} failed` };
		}
		return { ok: true };
	}

	async issueComment(params: unknown): Promise<unknown> {
		return this.#comment("issue", params);
	}

	async prComment(params: unknown): Promise<unknown> {
		return this.#comment("pr", params);
	}

	async #comment(kind: "issue" | "pr", params: unknown): Promise<unknown> {
		const p = (params ?? {}) as { cwd?: string; number?: unknown; body?: unknown; repo?: unknown };
		const cwd = p.cwd && p.cwd.trim() !== "" ? path.resolve(p.cwd) : this.host.cwd();
		return commentOnGithub(
			cwd,
			kind,
			Number(p.number),
			typeof p.body === "string" ? p.body : "",
			runGh,
			ghRepoFlag(p),
		);
	}

	/**
	 * Manual AI summary for one PR/issue detail (the board's 生成摘要 button).
	 *
	 * Deliberately NOT automatic: opening a detail spends nothing; the
	 * caller clicks, this resolves a summary-capable model (the session
	 * summary chain — override → smol → tiny → first available), and only
	 * then makes one completion call. Model resolution happens FIRST, so
	 * a daemon with no registry/settings/model configured fails in
	 * milliseconds without touching gh or a provider. The result is
	 * returned, not stored — the client caches it per item+updatedAt.
	 */
	async summary(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as { cwd?: unknown; kind?: unknown; number?: unknown; repo?: unknown; locale?: unknown };
		const kind = p.kind === "issue" ? "issue" : p.kind === "pr" ? "pr" : null;
		if (!kind) return { error: "kind required" };
		const num = Number(p.number);
		if (!Number.isInteger(num) || num <= 0) return { error: "number required" };
		const registry = this.host.registry?.();
		const settings = this.host.settings?.();
		if (!registry || !settings) return { error: "no summary model configured" };
		const settingsLocaleRaw = (settings.get as (key: string) => unknown)("settings.locale");
		const targetLocale =
			typeof p.locale === "string" && p.locale.trim()
				? p.locale.trim()
				: typeof settingsLocaleRaw === "string" && settingsLocaleRaw.trim()
					? settingsLocaleRaw.trim()
					: "";
		const systemPrompt = buildGithubSummarySystemPrompt(targetLocale);
		const available = registry.getAvailable();
		const overrideRaw = (settings.get as (key: string) => unknown)("session.summary.model");
		const configured = typeof overrideRaw === "string" ? overrideRaw.trim() : "";
		const matchPreferences = getModelMatchPreferences(settings);
		const resolvePatternList = (patternValue: string | undefined): Model<Api>[] => {
			if (!patternValue || !patternValue.trim()) return [];
			const trimmed = patternValue.trim();
			const patterns = resolveConfiguredModelPatterns(trimmed, settings);
			const matched: Model<Api>[] = [];
			if (patterns && patterns.length > 0) {
				for (const pattern of patterns) {
					const r = resolveModelRoleValue(pattern, available, { settings, matchPreferences });
					if (r.model) matched.push(r.model);
				}
			}
			if (matched.length === 0 && isModelRoleAliasValue(trimmed, settings)) {
				const aliasModel = resolveModelRoleValue(trimmed, available, { settings, matchPreferences }).model;
				if (aliasModel) matched.push(aliasModel);
			}
			return matched;
		};
		const candidates = resolveSessionSummaryModelChain({
			override: configured,
			roleCandidates: {
				smol: resolvePatternList(
					settings.getModelRole("smol") ?? resolveRoleSelection(["smol"], settings, available)?.model?.id,
				),
				tiny: resolvePatternList(settings.getModelRole("tiny")),
				default: resolvePatternList(settings.getModelRole("default")),
			},
			fallback: available[0],
			available,
			resolvePatternList,
		});
		if (candidates.length === 0) return { error: "no summary model configured" };
		const firstModelRef = `${candidates[0].provider}/${candidates[0].id}`;

		const detailRes = (
			kind === "pr"
				? await this.prView({ cwd: p.cwd, number: num, repo: p.repo })
				: await this.issueView({ cwd: p.cwd, number: num, repo: p.repo })
		) as { pr?: Record<string, unknown> | null; issue?: Record<string, unknown> | null; error?: string };
		const item = detailRes.pr ?? detailRes.issue;
		if (!item) return { error: detailRes.error ?? "not found", model: firstModelRef };

		const prompt = buildGithubSummaryPrompt(kind, item);
		const triedModels: string[] = [];
		let lastError = "summary failed";
		let lastModelRef = firstModelRef;

		for (let i = 0; i < candidates.length; i++) {
			const candidate = candidates[i];
			const modelRef = `${candidate.provider}/${candidate.id}`;
			lastModelRef = modelRef;
			triedModels.push(modelRef);
			try {
				const response = await completeSimple(
					candidate,
					{
						systemPrompt: [systemPrompt],
						messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
					},
					{
						apiKey: registry.resolver(candidate, `github-summary-${kind}-${num}`),
						maxTokens: 900,
						temperature: 0,
						signal: AbortSignal.timeout(60_000),
					},
				);
				if (response.stopReason === "error") {
					lastError = response.errorMessage ?? "summary failed";
					if (i < candidates.length - 1 && isRetryableSummaryError(lastError)) continue;
					return { error: lastError, model: modelRef, triedModels };
				}
				const text = Array.isArray(response.content)
					? response.content
							.map(block =>
								block && typeof block === "object" && "text" in block ? String(block.text ?? "") : "",
							)
							.join("\n")
					: String(response.content ?? "");
				const summary = text.trim();
				if (summary) {
					const fallbackFrom = triedModels.slice(0, -1);
					return {
						summary,
						model: modelRef,
						...(targetLocale ? { locale: targetLocale } : {}),
						...(fallbackFrom.length > 0 ? { fallbackFrom } : {}),
					};
				}
				lastError = "summary failed";
			} catch (error) {
				lastError = error instanceof Error ? error.message : String(error);
				if (i < candidates.length - 1 && isRetryableSummaryError(lastError)) continue;
				return { error: lastError, model: modelRef, triedModels };
			}
		}
		return { error: lastError, model: lastModelRef, triedModels };
	}

	async authStatus(params: unknown): Promise<unknown> {
		// gh CLI auth state (settings Git tab): login/active account +
		// email. Async spawn + 10s cap — a hung gh (keyring lock) must
		// not freeze the GUI. `gh auth status --json` field names vary
		// across gh versions, so use the text form + `gh api user`.
		const run = async (
			args: string[],
			env?: Record<string, string>,
		): Promise<{ exit: number; out: string; err: string }> => {
			const gh = this.#gh();
			if (gh === null) return { exit: -1, out: "", err: "gh CLI not installed" };
			const proc = Bun.spawn({ cmd: [gh, ...args], stdout: "pipe", stderr: "pipe", env, windowsHide: true });
			const timer = setTimeout(() => {
				try {
					proc.kill();
				} catch {
					// already exited
				}
			}, 10_000);
			try {
				const [exit, out, err] = await Promise.all([
					proc.exited.catch(() => null),
					new Response(proc.stdout).text(),
					new Response(proc.stderr).text(),
				]);
				return { exit: exit ?? -1, out, err };
			} finally {
				clearTimeout(timer);
			}
		};
		// Daemon-owned active account wins over the gh keyring. Validate it
		// with a bounded `/user` probe: a 401/403 downgrades the card to
		// "reconnect" instead of claiming a revoked token is still signed in;
		// network-only failures keep the cached identity so flaky networks do
		// not log the user out.
		const stored = readGhToken();
		if (stored) {
			const avatarUrl = stored.login ? `https://github.com/${stored.login}.png` : undefined;
			if (stored.invalidReason) {
				return {
					installed: true,
					authenticated: false,
					login: stored.login,
					avatarUrl,
					active: false,
					source: "oauth",
					updatedAt: stored.updatedAt,
					invalid: true,
					detail: stored.invalidReason,
					...(stored.scopes ? { scopes: stored.scopes } : {}),
				};
			}
			const probe = await validateGitHubToken("github.com", stored.token, this.#fetch(), 5_000);
			if ("error" in probe) {
				if (/rejected|401|403/i.test(probe.error)) {
					const reason = "Stored GitHub token was rejected (401) — reconnect GitHub.";
					markGitAccountInvalid("github.com", reason);
					return {
						installed: true,
						authenticated: false,
						login: stored.login,
						avatarUrl,
						active: false,
						source: "oauth",
						updatedAt: stored.updatedAt,
						invalid: true,
						detail: reason,
						...(stored.scopes ? { scopes: stored.scopes } : {}),
					};
				}
				// Network-only failure: preserve the cached identity without
				// pretending we validated it right now.
				return {
					installed: true,
					authenticated: true,
					login: stored.login,
					email: stored.email || undefined,
					avatarUrl,
					active: true,
					source: "oauth",
					updatedAt: stored.updatedAt,
					detail: probe.error,
					...(stored.scopes ? { scopes: stored.scopes } : {}),
				};
			}
			if (probe.scopes) updateGitAccountScopes("github.com", probe.scopes);
			const changed =
				(probe.login && probe.login !== stored.login) ||
				(probe.email && probe.email !== stored.email) ||
				(probe.userId !== undefined && probe.userId !== stored.userId);
			if (changed) {
				updateGitAccountIdentity("github.com", {
					login: probe.login,
					email: probe.email,
					userId: probe.userId,
				});
			}
			markGitAccountValid("github.com");
			const login = probe.login ?? stored.login;
			const scopes = probe.scopes ?? stored.scopes;
			return {
				installed: true,
				authenticated: true,
				login,
				email: probe.email || stored.email || undefined,
				...(probe.userId !== undefined
					? { userId: probe.userId }
					: stored.userId !== undefined
						? { userId: stored.userId }
						: {}),
				avatarUrl: login ? `https://github.com/${login}.png` : undefined,
				active: true,
				source: "oauth",
				updatedAt: stored.updatedAt,
				...(scopes ? { scopes } : {}),
			};
		}
		const accounts = listGitAccounts();
		const hasStoredGithubAccount = accounts.some(a => a.host === "github.com");
		const storageIssue = getGitTokenStorageIssue();
		if (!stored && hasStoredGithubAccount) {
			return {
				installed: true,
				authenticated: false,
				active: false,
				source: "oauth",
				storageError: true,
				detail: storageIssue?.message ?? "Stored GitHub token is missing from secure storage — reconnect GitHub.",
			};
		}
		if (this.#gh() === null) {
			return {
				installed: false,
				...(storageIssue ? { storageError: true, detail: storageIssue.message } : {}),
			};
		}
		const status = await run(["auth", "status"]);
		if (status.exit !== 0) {
			return { installed: true, authenticated: false, detail: status.err.trim() || status.out.trim() };
		}
		// "Logged in to github.com account MuseLinn (keyring)"
		const loginMatch = /Logged in to github\.com account (\S+)/.exec(status.out);
		const who = await run(["api", "user", "--jq", '.login + "\\u0000" + (.email // "")']);
		let login = loginMatch?.[1];
		let email = "";
		if (who.exit === 0) {
			const [apiLogin, mail] = who.out.trim().split("\u0000");
			if (apiLogin) login = apiLogin;
			email = mail ?? "";
		}
		const ghScopes = parseGhAuthStatusScopes(`${status.out}\n${status.err}`);
		return {
			installed: true,
			authenticated: true,
			login,
			email: email || undefined,
			avatarUrl: login ? `https://github.com/${login}.png` : undefined,
			active: true,
			source: "gh-cli",
			...(ghScopes ? { scopes: ghScopes } : {}),
		};
	}

	async authStart(params: unknown): Promise<unknown> {
		// GitHub OAuth device flow (same public client the gh CLI
		// ships): returns a user code + verification URL the GUI shows,
		// then polls github.authPoll until the user authorizes. The base
		// scopes cover repository/PR/issue access plus team reviewer reads;
		// gist/workflow are requested only when the caller asks for them.
		const requestedScopes = resolveGithubDeviceFlowScopes(params);
		if ("error" in requestedScopes) return { error: requestedScopes.error };
		let resp: Response;
		try {
			resp = await this.#fetch()("https://github.com/login/device/code", {
				method: "POST",
				headers: { Accept: "application/json" },
				body: new URLSearchParams({
					client_id: "178c6fc778ccc68e1d6a",
					scope: requestedScopes.scope,
				}),
			});
		} catch (err) {
			return { error: friendlyNetworkError(err) };
		}
		if (!resp.ok) return { error: `device flow start failed (${resp.status})` };
		const body = (await resp.json()) as {
			device_code?: string;
			user_code?: string;
			verification_uri?: string;
			expires_in?: number;
			interval?: number;
			error?: string;
		};
		if (body.error || !body.device_code) return { error: body.error ?? "device flow start failed" };
		return {
			deviceCode: body.device_code,
			userCode: body.user_code,
			verificationUri: body.verification_uri,
			expiresIn: body.expires_in ?? 899,
			interval: body.interval ?? 5,
			scopes: requestedScopes.scopes,
		};
	}

	async authPoll(params: unknown): Promise<unknown> {
		// Poll the device-flow authorization; on success the token is
		// resolved to its account identity BEFORE the single upsert so a first
		// login never leaves a placeholder `github.com/pat` zombie behind.
		const p = (params ?? {}) as { deviceCode?: string; interval?: number };
		if (!p.deviceCode) throw new Error("deviceCode required");
		let poll: Response;
		try {
			poll = await this.#fetch()("https://github.com/login/oauth/access_token", {
				method: "POST",
				headers: { Accept: "application/json" },
				body: new URLSearchParams({
					client_id: "178c6fc778ccc68e1d6a",
					device_code: p.deviceCode,
					grant_type: "urn:ietf:params:oauth:grant-type:device_code",
				}),
			});
		} catch (err) {
			// Transient network hiccup → keep polling (GitHub device
			// flow guidance); fatal TLS errors surface clearly.
			if (classifyNetworkError(err) === "transient") {
				return { pending: true, interval: Math.max(10, (p.interval ?? 5) + 5) };
			}
			return { error: friendlyNetworkError(err) };
		}
		const body = (await poll.json()) as {
			access_token?: string;
			error?: string;
			error_description?: string;
			scope?: string;
		};
		if (body.error === "authorization_pending" || body.error === "slow_down") {
			return {
				pending: true,
				interval: Math.max(5, (p.interval ?? 5) + (body.error === "slow_down" ? 5 : 0)),
			};
		}
		if (body.error) return { error: body.error_description ?? body.error };
		if (!body.access_token) return { error: "no access token" };
		// GitHub omits `scope` when the granted scopes match the request (or
		// for tokens without OAuth scopes), so probe X-OAuth-Scopes before
		// falling back to unknown metadata.
		let scopes = parseGithubTokenScopes(body.scope);
		if (!scopes) scopes = await this.#probeTokenScopes("github.com", body.access_token);
		// Resolve the identity first; the token is written exactly once below.
		// gh lookup is best-effort (unreachable api.github.com is tolerated);
		// a later identity refresh migrates a token-only account's id.
		const identity = await this.#lookupIdentity(body.access_token).catch(() => null);
		if (identity?.login) {
			try {
				upsertGitAccount({
					host: "github.com",
					kind: "github",
					token: body.access_token,
					login: identity.login,
					email: identity.email,
					userId: identity.userId,
					...(scopes ? { scopes } : {}),
				});
			} catch (err) {
				return { error: gitTokenVaultErrorText(err) };
			}
			return { connected: true, login: identity.login };
		}
		try {
			writeGhToken(body.access_token);
			if (scopes) updateGitAccountScopes("github.com", scopes);
		} catch (err) {
			return { error: gitTokenVaultErrorText(err) };
		}
		return { connected: true };
	}

	async accountList(params: unknown): Promise<unknown> {
		// Connected git-host accounts for the settings UI — tokens
		// are masked (…last4); the raw credential never leaves secure storage
		// except via GH_TOKEN-spawning RPCs.
		const accounts = listGitAccounts();
		const issue = getGitTokenStorageIssue();
		return {
			accounts,
			storage: {
				backend: getGitTokenStorageBackend(),
				...(issue ? { issue } : {}),
			},
			...(issue ? { warning: issue.message } : {}),
		};
	}

	async accountSetActive(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as { id?: string };
		if (typeof p.id !== "string" || !p.id) return { error: "id required" };
		let account: ReturnType<typeof setActiveGitAccount>;
		try {
			account = setActiveGitAccount(p.id);
		} catch (err) {
			return { error: gitTokenVaultErrorText(err) };
		}
		if (!account) return { error: "unknown account" };
		return { ok: true, id: account.id, accounts: listGitAccounts() };
	}

	async repoBindingList(params: unknown): Promise<unknown> {
		return { bindings: listRepoBindings() };
	}

	async repoBindingSet(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as { accountId?: unknown; repo?: unknown; cwd?: unknown };
		const accountId = typeof p.accountId === "string" ? p.accountId.trim() : "";
		if (!accountId) return { error: "accountId required" };
		const account = listGitAccounts().find(a => a.id === accountId);
		if (!account) return { error: "unknown account" };
		const repo = typeof p.repo === "string" ? p.repo.trim() : "";
		const cwd = typeof p.cwd === "string" ? p.cwd.trim() : "";
		if (!repo && !cwd) return { error: "repo or cwd required" };
		const target = repo ? repoTargetFromRepoInput(repo, account.host) : repoTargetFromPath(cwd, account.host);
		if ("error" in target) return target;
		const binding = setRepoBinding({ key: target.key, host: target.host, accountId: account.id });
		if (!binding) return { error: "cannot bind repository" };
		return { ok: true, binding, bindings: listRepoBindings() };
	}

	async repoBindingClear(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as { key?: unknown; repo?: unknown; cwd?: unknown };
		const keys: string[] = [];
		let primary: string | null = null;
		const explicitKey = typeof p.key === "string" ? p.key.trim() : "";
		const repo = typeof p.repo === "string" ? p.repo.trim() : "";
		const cwd = typeof p.cwd === "string" ? p.cwd.trim() : "";
		if (explicitKey) {
			keys.push(explicitKey);
			primary = explicitKey;
		} else if (repo || cwd) {
			const value = repo || cwd;
			if (value.startsWith("remote:") || value.startsWith("path:")) {
				keys.push(value);
				primary = value;
			} else if (isRemoteUrl(value)) {
				const parsed = parseRemoteOrigin(value);
				if (parsed.slug) {
					const key = canonicalRepoRemoteKey(parsed.host, parsed.slug);
					keys.push(key);
					primary = key;
				}
			} else {
				const abs = path.resolve(value);
				if (!fs.existsSync(abs)) return { error: "repository path not found" };
				const origin = probeRepoOrigin(abs);
				if (origin.remoteKey) {
					keys.push(origin.remoteKey);
					primary = origin.remoteKey;
				}
				if (origin.pathKey) {
					keys.push(origin.pathKey);
					primary ??= origin.pathKey;
				}
			}
		} else {
			return { error: "key, repo or cwd required" };
		}
		if (keys.length === 0) return { error: "invalid repository" };
		let cleared = false;
		let clearedKey: string | null = null;
		for (const key of new Set(keys)) {
			if (clearRepoBinding(key)) {
				cleared = true;
				clearedKey ??= key;
			}
		}
		if (!clearedKey) clearedKey = primary;
		return { ok: true, cleared, key: clearedKey, bindings: listRepoBindings() };
	}

	async patConnect(params: unknown): Promise<unknown> {
		// PAT 直接接入（GitHub Enterprise / 自托管兼容主机）：校验
		// 通过才落库，新账号成为该主机的活跃凭据。
		const p = (params ?? {}) as { host?: string; token?: string };
		const token = typeof p.token === "string" ? p.token.trim() : "";
		if (!token) return { error: "token required" };
		const host = normalizeGitHost(p.host ?? "github.com") || "github.com";
		const validated = await validateGitHubToken(host, token, this.#fetch());
		if ("error" in validated) return { error: validated.error };
		let account: ReturnType<typeof upsertGitAccount>;
		try {
			account = upsertGitAccount({
				host,
				kind: "github",
				token,
				login: validated.login,
				email: validated.email,
				userId: validated.userId,
				...(validated.scopes ? { scopes: validated.scopes } : {}),
			});
		} catch (err) {
			return { error: gitTokenVaultErrorText(err) };
		}
		return { connected: true, id: account.id, login: account.login };
	}

	async accountRemove(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as { id?: string };
		if (typeof p.id !== "string" || !p.id) return { error: "id required" };
		const target = listGitAccounts().find(a => a.id === p.id);
		let ok: boolean;
		try {
			ok = removeGitAccount(p.id);
		} catch (err) {
			return { ok: false, error: gitTokenVaultErrorText(err) };
		}
		// Removing the active account promotes the host's newest remaining
		// account; report which one so the UI can say so instead of implying
		// a silent fallback to the gh CLI keyring.
		const promoted =
			ok && target?.active
				? listGitAccounts().find(a => a.host === target.host && a.active && a.id !== p.id)
				: undefined;
		return {
			ok,
			...(promoted ? { promoted: { id: promoted.id, host: promoted.host, login: promoted.login } } : {}),
		};
	}

	async authLogout(params: unknown): Promise<unknown> {
		// "Disconnect all": remove every daemon-stored account (all hosts),
		// then best-effort `gh auth logout` for those hosts so the UI cannot
		// silently fall through to a different keyring identity.
		let cleared: ReturnType<typeof removeAllGitAccounts>;
		try {
			cleared = removeAllGitAccounts();
		} catch (err) {
			return { ok: false, error: gitTokenVaultErrorText(err) };
		}
		const gh = this.#gh();
		if (gh === null) return { ok: true, ...cleared };
		const hosts = cleared.hosts.length > 0 ? cleared.hosts : ["github.com"];
		const details: string[] = [];
		let allExited = true;
		for (const host of hosts) {
			const proc = Bun.spawn({
				cmd: [gh, "auth", "logout", "--hostname", host, "--yes"],
				stdout: "pipe",
				stderr: "pipe",
				windowsHide: true,
			});
			const timer = setTimeout(() => {
				try {
					proc.kill();
				} catch {
					// already exited
				}
			}, 10_000);
			let exit: number | null = null;
			let err = "";
			try {
				[exit, err] = await Promise.all([proc.exited.catch(() => null), new Response(proc.stderr).text()]);
			} finally {
				clearTimeout(timer);
			}
			if (exit !== 0) {
				allExited = false;
				const detail = err.trim();
				if (detail) details.push(detail);
			}
		}
		return {
			ok: true,
			...cleared,
			...(allExited ? {} : { detail: details.join("\n").slice(0, 500) || "gh auth logout failed" }),
		};
	}

	/** Best-effort lookup of whether a local provider API key exists (never returns the value). */
	async #localSecretValue(providerOrModel: string | undefined, secretName: string): Promise<string | undefined> {
		const envVal = process.env[secretName]?.trim();
		if (envVal) return envVal;
		const slashIdx = providerOrModel?.indexOf("/") ?? -1;
		const provider = slashIdx > 0 ? providerOrModel!.slice(0, slashIdx).trim().toLowerCase() : undefined;
		if (!provider) return undefined;
		const authStorage = this.host.registry?.()?.authStorage as
			{ getApiKey?: (p: string) => Promise<string | undefined> } | undefined;
		if (!authStorage?.getApiKey) return undefined;
		try {
			const val = await authStorage.getApiKey(provider);
			return val?.trim() || undefined;
		} catch {
			return undefined;
		}
	}

	/** Probes the current repository's `@musepi` GitHub Runner setup (workflow file,
	 *  remote secret existence by name only, default-branch protection, and local key availability). */
	async runnerStatus(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as { cwd?: string; repo?: string; model?: string };
		const cwd = p.cwd && p.cwd.trim() !== "" ? path.resolve(p.cwd) : this.host.cwd();
		const origin = probeRepoOrigin(cwd);
		const repoRoot = origin.root ? path.resolve(origin.root) : null;
		const slug = validRepoSlug(p.repo) ?? origin.slug ?? null;
		const workflowPath = path.join(repoRoot ?? cwd, ".github", "workflows", "musepi.yml");

		let workflowExists = false;
		let workflow: ReturnType<typeof parseGithubWorkflowYaml> | null = null;
		if (repoRoot) {
			try {
				const text = await fs.promises.readFile(workflowPath, "utf8");
				workflowExists = true;
				workflow = parseGithubWorkflowYaml(text);
			} catch {
				workflowExists = false;
			}
		}

		const resolvedModel = workflow?.model ?? resolveDefaultGithubInstallModel(p.model);
		const secretName = workflow?.secretName ?? inferSecretNameForModel(resolvedModel);

		if (!repoRoot && !slug) {
			return {
				isGitRepo: false,
				repoRoot: null,
				slug: null,
				defaultBranch: null,
				defaultBranchProtected: null,
				dirty: false,
				workflowExists: false,
				workflowPath,
				workflow: null,
				ghInstalled: this.#gh() !== null,
				ghAuthenticated: false,
				secretName,
				secretConfigured: null,
				localSecretAvailable: Boolean(await this.#localSecretValue(resolvedModel, secretName)),
				status: "no-repo",
			};
		}

		const statusRes = repoRoot ? await runGitRead(repoRoot, ["status", "--short"]) : null;
		const dirty = Boolean(statusRes && statusRes.exitCode === 0 && statusRes.stdout.trim().length > 0);
		const ghInstalled = this.#gh() !== null;
		let ghAuthenticated = false;
		let defaultBranch: string | null = null;
		let defaultBranchProtected: boolean | null = null;
		let secretConfigured: boolean | null = null;
		let secretsList: string[] = [];

		if (ghInstalled) {
			const repoFlag = slug ? ["--repo", slug] : [];
			const repoViewArgs = slug
				? ["repo", "view", slug, "--json", "defaultBranchRef,nameWithOwner"]
				: ["repo", "view", "--json", "defaultBranchRef,nameWithOwner"];
			const [secretsRes, repoRes] = await Promise.all([
				this.#runGh(repoRoot ?? cwd, ["secret", "list", ...repoFlag, "--json", "name"]),
				this.#runGh(repoRoot ?? cwd, repoViewArgs),
			]);
			if (secretsRes.exitCode === 0) {
				ghAuthenticated = true;
				try {
					const rows = JSON.parse(secretsRes.stdout) as Array<{ name?: string }>;
					secretsList = rows.map(r => r.name ?? "").filter(Boolean);
					secretConfigured = secretsList.includes(secretName);
				} catch {
					secretConfigured = null;
				}
			}
			if (repoRes.exitCode === 0) {
				ghAuthenticated = true;
				try {
					const info = JSON.parse(repoRes.stdout) as { defaultBranchRef?: { name?: string } };
					defaultBranch = info.defaultBranchRef?.name ?? null;
				} catch {
					defaultBranch = null;
				}
			}
			if (slug && defaultBranch) {
				const protRes = await this.#runGh(repoRoot ?? cwd, [
					"api",
					`repos/${slug}/branches/${encodeURIComponent(defaultBranch)}/protection`,
				]);
				if (protRes.exitCode === 0) defaultBranchProtected = true;
				else if (protRes.stderr.includes("404") || protRes.stdout.includes("Branch not protected"))
					defaultBranchProtected = false;
			}
		}

		const localSecretAvailable = Boolean(await this.#localSecretValue(resolvedModel, secretName));
		let status: "ready" | "missing-secret" | "local-only" | "not-configured" = "not-configured";
		if (!workflowExists) status = "not-configured";
		else if (secretConfigured === false) status = "missing-secret";
		else if (dirty) status = "local-only";
		else status = "ready";

		return {
			isGitRepo: Boolean(repoRoot),
			repoRoot,
			slug,
			defaultBranch,
			defaultBranchProtected,
			dirty,
			workflowExists,
			workflowPath,
			workflow,
			ghInstalled,
			ghAuthenticated,
			secretName,
			secretConfigured,
			secretsList,
			localSecretAvailable,
			status,
		};
	}

	/** Generates/updates `.github/workflows/musepi.yml`, optionally writes the
	 *  Actions Secret over stdin (never argv/logs), and optionally commits to a
	 *  branch and opens a setup PR when the default branch is protected. */
	async runnerSetup(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as {
			cwd?: string;
			repo?: string;
			model?: string;
			identityMode?: "app" | "github-token";
			mentions?: string[];
			allowedAssociations?: string[];
			allowedUsers?: string[];
			fallbackModels?: string[];
			tokenUrl?: string;
			appSlug?: string;
			secretName?: string;
			syncLocalSecret?: boolean;
			secretValue?: string;
			deliveryMode?: "write-only" | "branch-pr";
			reviewTrigger?: "mention" | "pr_open" | "every_push";
			severityThreshold?: "critical" | "high" | "medium" | "low";
			reviewInstructions?: string;
			pathSeverityRules?: Array<{ pathPrefix: string; severity: "critical" | "high" | "medium" | "low" }>;
		};
		const cwd = p.cwd && p.cwd.trim() !== "" ? path.resolve(p.cwd) : this.host.cwd();
		const origin = probeRepoOrigin(cwd);
		const repoRoot = origin.root ? path.resolve(origin.root) : cwd;
		const slug = validRepoSlug(p.repo) ?? origin.slug ?? null;
		const deliveryMode = p.deliveryMode === "branch-pr" ? "branch-pr" : "write-only";

		if (deliveryMode === "branch-pr") {
			const statusRes = await runGitRead(repoRoot, ["status", "--short"]);
			if (statusRes.exitCode !== 0) return { error: "not a git repository" };
			if (statusRes.stdout.trim().length > 0) {
				return { error: "Working tree has uncommitted changes; commit them or choose write-only mode." };
			}
		}

		let installed: Awaited<ReturnType<typeof installGithubWorkflow>>;
		try {
			installed = await installGithubWorkflow({
				cwd: repoRoot,
				model: p.model,
				mentions: p.mentions,
				allowedAssociations: p.allowedAssociations,
				allowedUsers: p.allowedUsers,
				fallbackModels: p.fallbackModels,
				secretName: p.secretName,
				tokenUrl: p.identityMode === "github-token" ? undefined : p.tokenUrl,
				useGithubToken: p.identityMode === "github-token",
				appSlug: p.appSlug,
				reviewTrigger: p.reviewTrigger,
				severityThreshold: p.severityThreshold,
				reviewInstructions: p.reviewInstructions,
				pathSeverityRules: p.pathSeverityRules,
				force: true,
			});
		} catch (err) {
			return { error: err instanceof Error ? err.message : String(err) };
		}

		let secretSynced = false;
		let secretError: string | undefined;
		const explicitSecret = typeof p.secretValue === "string" ? p.secretValue.trim() : "";
		if (explicitSecret || p.syncLocalSecret === true) {
			const value = explicitSecret || (await this.#localSecretValue(installed.model, installed.secretName));
			if (!value) {
				secretError = `No local API key found for ${installed.secretName}`;
			} else {
				const repoFlag = slug ? ["--repo", slug] : [];
				const setRes = await this.#runGh(
					repoRoot,
					["secret", "set", installed.secretName, ...repoFlag],
					15_000,
					value,
				);
				if (setRes.exitCode === 0) secretSynced = true;
				else secretError = setRes.stderr.trim() || `Failed to set secret ${installed.secretName}`;
			}
		}

		let prUrl: string | undefined;
		let branch: string | undefined;
		if (deliveryMode === "branch-pr") {
			branch = "chore/setup-musepi-runner";
			const checkoutRes = await runGit(repoRoot, ["checkout", "-B", branch]);
			if (checkoutRes.exitCode !== 0) {
				return { error: checkoutRes.stderr.trim() || `Failed to create branch ${branch}` };
			}
			const addRes = await runGit(repoRoot, ["add", ".github/workflows/musepi.yml"]);
			if (addRes.exitCode !== 0) {
				return { error: addRes.stderr.trim() || "Failed to stage workflow file" };
			}
			const commitRes = await runGit(repoRoot, ["commit", "-m", "ci: add @musepi GitHub runner workflow"]);
			if (commitRes.exitCode !== 0) {
				return { error: commitRes.stderr.trim() || "Failed to commit workflow file" };
			}
			const pushRes = await runGit(repoRoot, ["push", "-u", "origin", branch], 30_000);
			if (pushRes.exitCode !== 0) {
				return { error: pushRes.stderr.trim() || `Failed to push branch ${branch}` };
			}
			const repoFlag = slug ? ["--repo", slug] : [];
			const prRes = await runGh(repoRoot, [
				"pr",
				"create",
				"--title",
				"ci: add @musepi GitHub runner workflow",
				"--body",
				`Adds \`.github/workflows/musepi.yml\` configured with \`${installed.model}\` (${installed.identityMode === "app" ? `MusePiBot OIDC` : "built-in GITHUB_TOKEN"}).`,
				"--head",
				branch,
				...repoFlag,
			]);
			if (prRes.exitCode === 0) {
				prUrl = prRes.stdout.trim();
			} else {
				return {
					ok: false,
					workflowPath: installed.workflowPath,
					branch,
					secretSynced,
					error: prRes.stderr.trim() || "Failed to create pull request",
				};
			}
		}

		return {
			ok: true,
			workflowPath: installed.workflowPath,
			model: installed.model,
			secretName: installed.secretName,
			identityMode: installed.identityMode,
			tokenUrl: installed.tokenUrl,
			appSlug: installed.appSlug,
			secretSynced,
			...(secretError ? { secretError } : {}),
			...(branch ? { branch } : {}),
			...(prUrl ? { prUrl } : {}),
		};
	}

	/** Checks out a GitHub PR head into an isolated local linked worktree. */
	async prCheckoutWorktree(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as { cwd?: string; repo?: string; number?: number | string; worktreeDir?: string };
		const cwd = p.cwd && p.cwd.trim() !== "" ? path.resolve(p.cwd) : this.host.cwd();
		const prNumber = parsePrNumber(p.number);
		if (prNumber === null) return { error: "Valid PR number required" };
		return checkoutGithubPrWorktree({
			cwd,
			repo: p.repo,
			number: prNumber,
			worktreeDir: p.worktreeDir,
		});
	}
}
