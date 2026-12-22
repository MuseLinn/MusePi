import type { GithubRepoRef, GithubThreadComment, GithubThreadContext } from "./types";

const DEFAULT_API_BASE_URL = "https://api.github.com";
const MAX_COMMENTS_FETCHED = 30;

export interface GithubApiClientOptions {
	token: string;
	apiBaseUrl?: string;
	fetchImpl?: typeof fetch;
}

export interface GithubOidcExchangeOptions {
	tokenUrl: string;
	repository: string;
	oidcRequestUrl?: string;
	oidcRequestToken?: string;
	audience?: string;
	fetchImpl?: typeof fetch;
}

/**
 * Exchanges the GitHub Actions OIDC JWT for a short-lived GitHub App installation token
 * via a configured MusePi token broker endpoint.
 */
export async function exchangeOidcForGithubAppToken(options: GithubOidcExchangeOptions): Promise<string> {
	const fetchFn = options.fetchImpl ?? fetch;
	const requestUrl = options.oidcRequestUrl ?? process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
	const requestToken = options.oidcRequestToken ?? process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
	if (!requestUrl || !requestToken) {
		throw new Error(
			"OIDC token exchange requires ACTIONS_ID_TOKEN_REQUEST_URL and ACTIONS_ID_TOKEN_REQUEST_TOKEN (grant `permissions: id-token: write` in the workflow).",
		);
	}

	const audience = options.audience ?? "musepi-github-agent";
	const oidcUrl = new URL(requestUrl);
	oidcUrl.searchParams.set("audience", audience);

	const oidcRes = await fetchFn(oidcUrl.toString(), {
		headers: {
			Authorization: `Bearer ${requestToken}`,
			Accept: "application/json",
		},
	});
	if (!oidcRes.ok) {
		throw new Error(`Failed to fetch GitHub Actions OIDC token: HTTP ${oidcRes.status}`);
	}
	const oidcBody = (await oidcRes.json()) as { value?: string };
	if (!oidcBody.value) {
		throw new Error("GitHub Actions OIDC response did not contain a token value.");
	}

	const exchangeRes = await fetchFn(options.tokenUrl, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${oidcBody.value}`,
			"Content-Type": "application/json",
			Accept: "application/json",
		},
		body: JSON.stringify({ repository: options.repository }),
	});
	if (!exchangeRes.ok) {
		const errorText = await exchangeRes.text().catch(() => "");
		throw new Error(`Token broker rejected OIDC exchange (HTTP ${exchangeRes.status}): ${errorText.slice(0, 200)}`);
	}
	const exchangeBody = (await exchangeRes.json()) as { token?: string };
	if (!exchangeBody.token) {
		throw new Error("Token broker response did not contain a `token` field.");
	}
	return exchangeBody.token;
}

/**
 * Revokes a GitHub App installation access token when a runner finishes.
 * Best-effort: returns true when GitHub confirms revocation (HTTP 204).
 */
export async function revokeGithubAppToken(
	token: string,
	options: { apiBaseUrl?: string; fetchImpl?: typeof fetch } = {},
): Promise<boolean> {
	const fetchFn = options.fetchImpl ?? fetch;
	const baseUrl = (options.apiBaseUrl ?? DEFAULT_API_BASE_URL).replace(/\/+$/, "");
	const res = await fetchFn(`${baseUrl}/installation/token`, {
		method: "DELETE",
		headers: {
			Authorization: `Bearer ${token}`,
			Accept: "application/vnd.github+json",
			"X-GitHub-Api-Version": "2022-11-28",
			"User-Agent": "musepi-github-runner",
		},
	});
	return res.status === 204;
}

export class GithubApiClient {
	readonly #token: string;
	readonly #baseUrl: string;
	readonly #fetch: typeof fetch;

	constructor(options: GithubApiClientOptions) {
		this.#token = options.token;
		this.#baseUrl = (options.apiBaseUrl ?? DEFAULT_API_BASE_URL).replace(/\/+$/, "");
		this.#fetch = options.fetchImpl ?? fetch;
	}

	async #request<T>(method: string, endpoint: string, body?: unknown): Promise<T> {
		const url = `${this.#baseUrl}${endpoint}`;
		const res = await this.#fetch(url, {
			method,
			headers: {
				Authorization: `Bearer ${this.#token}`,
				Accept: "application/vnd.github+json",
				"X-GitHub-Api-Version": "2022-11-28",
				"User-Agent": "musepi-github-runner",
				...(body !== undefined ? { "Content-Type": "application/json" } : {}),
			},
			body: body !== undefined ? JSON.stringify(body) : undefined,
		});
		if (!res.ok) {
			const text = await res.text().catch(() => "");
			throw new Error(`GitHub API ${method} ${endpoint} failed (HTTP ${res.status}): ${text.slice(0, 300)}`);
		}
		if (res.status === 204) return undefined as T;
		return (await res.json()) as T;
	}

	async addCommentReaction(
		repo: GithubRepoRef,
		commentId: number,
		kind: "issue" | "review",
		content: "eyes" | "+1" | "rocket" | "confused" = "eyes",
	): Promise<void> {
		const endpoint =
			kind === "review"
				? `/repos/${repo.owner}/${repo.repo}/pulls/comments/${commentId}/reactions`
				: `/repos/${repo.owner}/${repo.repo}/issues/comments/${commentId}/reactions`;
		await this.#request("POST", endpoint, { content });
	}

	async fetchThreadContext(repo: GithubRepoRef, issueNumber: number): Promise<GithubThreadContext> {
		const issue = await this.#request<{
			title?: string;
			body?: string | null;
			state?: string;
			html_url?: string;
			user?: { login?: string };
			pull_request?: unknown;
		}>("GET", `/repos/${repo.owner}/${repo.repo}/issues/${issueNumber}`);

		const isPullRequest = Boolean(issue.pull_request);
		let headRef: string | undefined;
		let baseRef: string | undefined;
		if (isPullRequest) {
			try {
				const pr = await this.#request<{
					head?: { ref?: string };
					base?: { ref?: string };
				}>("GET", `/repos/${repo.owner}/${repo.repo}/pulls/${issueNumber}`);
				headRef = pr.head?.ref;
				baseRef = pr.base?.ref;
			} catch {
				// Best-effort PR branch metadata
			}
		}

		const rawComments = await this.#request<
			Array<{
				id?: number;
				body?: string | null;
				created_at?: string;
				user?: { login?: string };
			}>
		>("GET", `/repos/${repo.owner}/${repo.repo}/issues/${issueNumber}/comments?per_page=${MAX_COMMENTS_FETCHED}`);

		const comments: GithubThreadComment[] = (Array.isArray(rawComments) ? rawComments : []).map(c => ({
			id: c.id ?? 0,
			author: c.user?.login ?? "unknown",
			body: c.body ?? "",
			createdAt: c.created_at ?? "",
		}));

		return {
			title: issue.title ?? "",
			body: issue.body ?? "",
			state: issue.state ?? "open",
			author: issue.user?.login ?? "unknown",
			url: issue.html_url ?? `https://github.com/${repo.fullName}/issues/${issueNumber}`,
			isPullRequest,
			headRef,
			baseRef,
			comments,
		};
	}

	async postIssueComment(repo: GithubRepoRef, issueNumber: number, body: string): Promise<{ htmlUrl: string }> {
		const result = await this.#request<{ html_url?: string }>(
			"POST",
			`/repos/${repo.owner}/${repo.repo}/issues/${issueNumber}/comments`,
			{ body },
		);
		return { htmlUrl: result.html_url ?? `https://github.com/${repo.fullName}/issues/${issueNumber}` };
	}
}
