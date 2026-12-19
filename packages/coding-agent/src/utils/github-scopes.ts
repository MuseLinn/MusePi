/**
 * GitHub OAuth scope policy shared by the daemon device-flow login, the gh
 * runners, git push/fetch/pull and gist sharing.
 *
 * Base device-flow scopes are `repo` and `read:org`:
 * - `repo` covers private/public repository read/write (clone, push, pull),
 *   PR/issue read/write, review comments, checks and Actions run reads.
 * - `read:org` is needed because gh's PR GraphQL queries ask for
 *   `reviewRequests.requestedReviewer ... on Team { organization { login } }`
 *   and PR editing; without it gh fails or loses team reviewers.
 *
 * `gist` (secret gist share) and `workflow` (pushing workflow files through
 * an OAuth token) are optional capabilities requested only by an explicit
 * re-authorization. Existing tokens are never rejected for missing scope
 * metadata: no metadata means "unknown", not "missing".
 */
export const GITHUB_BASE_SCOPES = ["repo", "read:org"] as const;
export const GITHUB_OPTIONAL_SCOPES = ["gist", "workflow"] as const;
export type GithubOptionalScope = (typeof GITHUB_OPTIONAL_SCOPES)[number];

export interface GithubDeviceFlowScopes {
	scopes: string[];
	scope: string;
}

function addScopeTokens(target: string[], raw: string, allowQuoted = false): void {
	const pattern = allowQuoted ? /['"`]([^'"`\s]+)['"`]|([a-z0-9:_-]+)/gi : /[a-z0-9:_-]+/gi;
	for (const match of raw.matchAll(pattern)) {
		const token = (allowQuoted ? (match[1] ?? match[2] ?? "") : (match[0] ?? "")).trim().toLowerCase();
		if (!token || target.includes(token)) continue;
		target.push(token);
	}
}

/**
 * Normalize a scope list from token metadata, an API header or a token
 * response. Accepts comma/space separated strings or arrays. Returns
 * undefined when nothing usable is present (unknown, not "none").
 */
export function normalizeGithubScopeList(value: unknown): string[] | undefined {
	if (value === null || value === undefined) return undefined;
	const scopes: string[] = [];
	if (Array.isArray(value)) {
		for (const item of value) {
			if (typeof item === "string" && item.trim() !== "") addScopeTokens(scopes, item);
		}
	} else if (typeof value === "string" && value.trim() !== "") {
		addScopeTokens(scopes, value);
	}
	return scopes.length > 0 ? scopes : undefined;
}

/** `X-OAuth-Scopes` response header -> normalized scope list (undefined when absent/empty). */
export function parseGithubScopesHeader(value: string | null | undefined): string[] | undefined {
	return normalizeGithubScopeList(value ?? undefined);
}

/** `scope` field from the OAuth access_token response -> normalized scope list. */
export function parseGithubTokenScopes(scope: unknown): string[] | undefined {
	return normalizeGithubScopeList(scope);
}

/** `gh auth status` text -> the first reported `Token scopes:` list. */
export function parseGhAuthStatusScopes(text: string): string[] | undefined {
	const match = /Token scopes:\s*([^\r\n]+)/i.exec(text);
	if (!match) return undefined;
	const raw = match[1]!.trim();
	if (/^\(?none\)?$/i.test(raw)) return [];
	return normalizeGithubScopeList(raw);
}

/**
 * Resolve the scopes a device-flow start should request. Unknown or malformed
 * extra scopes are rejected instead of silently dropped, so a caller cannot
 * believe a wider permission was requested when it was not.
 */
export function resolveGithubDeviceFlowScopes(params: unknown): GithubDeviceFlowScopes | { error: string } {
	const p = (params && typeof params === "object" ? params : {}) as { extraScopes?: unknown };
	const allowed = new Set<string>(GITHUB_OPTIONAL_SCOPES);
	const requested = new Set<string>();
	if (p.extraScopes !== undefined) {
		if (!Array.isArray(p.extraScopes)) {
			return { error: `extraScopes must be an array containing: ${GITHUB_OPTIONAL_SCOPES.join(", ")}` };
		}
		for (const item of p.extraScopes) {
			if (typeof item !== "string" || item.trim() === "") {
				return { error: `extraScopes entries must be one of: ${GITHUB_OPTIONAL_SCOPES.join(", ")}` };
			}
			const scope = item.trim().toLowerCase();
			if (!allowed.has(scope)) {
				return {
					error: `unsupported GitHub scope "${item.trim()}" (allowed extra scopes: ${GITHUB_OPTIONAL_SCOPES.join(", ")})`,
				};
			}
			requested.add(scope);
		}
	}
	const scopes = [...GITHUB_BASE_SCOPES, ...GITHUB_OPTIONAL_SCOPES.filter(scope => requested.has(scope))];
	return { scopes, scope: scopes.join(" ") };
}

/** Whether a granted scope list satisfies a required scope, including
 *  GitHub's `write:org`/`admin:org` implication of `read:org`. Returns
 *  undefined when the granted list is unknown. */
export function githubScopeSatisfied(granted: readonly string[] | undefined, required: string): boolean | undefined {
	if (!granted) return undefined;
	const set = new Set(granted.map(scope => scope.toLowerCase()));
	const wanted = required.toLowerCase();
	if (wanted === "read:org") return set.has("read:org") || set.has("write:org") || set.has("admin:org");
	return set.has(wanted);
}

/** Missing required scopes, or undefined when granted scopes are unknown. */
export function missingGithubScopes(
	granted: readonly string[] | undefined,
	required: readonly string[],
): string[] | undefined {
	if (!granted) return undefined;
	return required.filter(scope => githubScopeSatisfied(granted, scope) === false);
}

/** Actionable reconnect instruction naming both GUI and gh CLI paths. */
export function githubReauthHint(scope: string, host = "github.com"): string {
	const normalizedHost = host.trim().toLowerCase() || "github.com";
	const scopes = scope.trim() || "repo,read:org";
	const list = scopes.replace(/\s*,\s*/g, ",");
	if (normalizedHost !== "github.com") {
		return `Reconnect ${normalizedHost} in Settings → Git with a token that has the "${scopes}" scope, or run \`gh auth refresh -h ${normalizedHost} -s ${list}\` for a GitHub CLI login.`;
	}
	return `Reconnect GitHub in Settings → Git ("Re-authorize extra permissions" grants gist/workflow) or run \`gh auth refresh -s ${list}\` for a GitHub CLI login.`;
}

export function formatGithubScopeError(
	required: string,
	options: { host?: string; granted?: readonly string[]; action?: string } = {},
): string {
	const host = options.host ?? "github.com";
	const action = options.action ?? "This GitHub operation";
	const granted = options.granted;
	const note = granted ? ` (token scopes: ${granted.length > 0 ? granted.join(", ") : "none"})` : "";
	return `${action} requires the "${required}" GitHub OAuth scope${note}. ${githubReauthHint(required, host)}`;
}

/** Extract scope names from GitHub GraphQL/REST scope errors. */
export function extractMissingOAuthScopes(text: string): string[] {
	const scopes: string[] = [];
	for (const match of text.matchAll(
		/(?:requires one of the following scopes|following scopes)\s*:\s*\[([^\]]*)\]/gi,
	)) {
		addScopeTokens(scopes, match[1] ?? "", true);
	}
	for (const match of text.matchAll(/missing required scopes?\s+([^\r\n.]+)/gi)) {
		addScopeTokens(scopes, match[1] ?? "", true);
	}
	return scopes;
}

/**
 * Map GitHub's raw scope/permission errors to an actionable message naming
 * the missing scope and the re-login path. Non-scope errors pass through
 * unchanged so callers keep their own diagnostics.
 */
export function mapGithubScopeErrorText(
	text: string,
	options: { host?: string; granted?: readonly string[] } = {},
): string {
	if (!text.trim()) return text;
	if (text.includes("Re-authorize extra permissions") || text.includes("gh auth refresh")) return text;
	const host = options.host ?? "github.com";
	if (
		/refusing to allow an OAuth App to (?:create|update) workflow/i.test(text) ||
		/without ['`"]?workflow['`"]? scope/i.test(text)
	) {
		const pathMatch = /workflow ['"`]([^'"`]+)['"`]/i.exec(text);
		const action = pathMatch?.[1]
			? `Pushing ${pathMatch[1]} requires`
			: "Pushing GitHub Actions workflow files requires";
		return `${action} the "workflow" scope. ${githubReauthHint("workflow", host)}`;
	}
	if (/token has not been granted the required scopes/i.test(text) || /missing required scope/i.test(text)) {
		const scopes = extractMissingOAuthScopes(text);
		if (scopes.length > 0) {
			const joined = scopes.join(", ");
			return `GitHub token is missing required OAuth scope${scopes.length > 1 ? "s" : ""}: ${joined}. ${githubReauthHint(joined, host)}`;
		}
		return `GitHub token is missing a required OAuth scope. ${githubReauthHint("repo, read:org", host)}`;
	}
	if (/Resource not accessible by (?:integration|personal access token)/i.test(text)) {
		const missingBase = missingGithubScopes(options.granted, GITHUB_BASE_SCOPES);
		if (missingBase && missingBase.length > 0) {
			return formatGithubScopeError(missingBase.join(", "), {
				host,
				granted: options.granted,
				action: "This GitHub request failed",
			});
		}
		return `GitHub rejected this request (HTTP 403: Resource not accessible). The token lacks repository access or an OAuth scope; reconnect GitHub in Settings → Git with a token that can access this repository (classic scopes: repo, read:org), or grant the fine-grained token repository access. ${githubReauthHint("repo, read:org", host)}`;
	}
	const missingBase = missingGithubScopes(options.granted, GITHUB_BASE_SCOPES);
	if (
		missingBase &&
		missingBase.length > 0 &&
		/\b(?:401|403)\b|forbidden|not accessible|could not resolve to a repository/i.test(text)
	) {
		return formatGithubScopeError(missingBase.join(", "), {
			host,
			granted: options.granted,
			action: "This GitHub request failed",
		});
	}
	if (/\bHTTP 403\b|\b403 Forbidden\b/i.test(text)) {
		const detail = text.trim().split(/\r?\n/)[0]?.slice(0, 240) ?? "";
		return `GitHub rejected the request (HTTP 403)${detail ? `: ${detail.replace(/^HTTP 403[:\s-]*/i, "")}` : ""}. Check that the account can access this repository, or reconnect GitHub in Settings → Git so the token has the "repo" and "read:org" scopes; ${githubReauthHint("read:org", host)}`;
	}
	return text;
}

/** Actionable error for a failed secret-gist creation. */
export function formatGistScopeFailure(
	options: { stderr?: string; granted?: readonly string[]; host?: string } = {},
): string {
	const host = options.host ?? "github.com";
	const missing = missingGithubScopes(options.granted, ["gist"]);
	const detail = (options.stderr ?? "").trim().split(/\r?\n/).slice(0, 2).join(" ").slice(0, 240);
	if (missing && missing.length > 0) {
		return `Creating a secret GitHub gist requires the "gist" scope (token scopes: ${options.granted?.join(", ") || "none"}). ${githubReauthHint("gist", host)}`;
	}
	if (detail) {
		return `Creating a secret GitHub gist failed: ${detail}. A GitHub token needs the "gist" scope; ${githubReauthHint("gist", host)}`;
	}
	return `Creating a secret GitHub gist requires the "gist" scope. ${githubReauthHint("gist", host)}`;
}

/** True when a gist failure is consistent with a missing gist permission. */
export function isGistScopeFailure(stderr: string, granted?: readonly string[]): boolean {
	if (missingGithubScopes(granted, ["gist"])?.length) return true;
	return /\b(?:401|403|404)\b|forbidden|not found|not accessible|required scopes?|missing.*scope/i.test(stderr);
}
