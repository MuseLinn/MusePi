/**
 * Commit-identity helpers for connected GitHub accounts.
 *
 * GitHub attributes a commit to an account when the author email is that
 * account's noreply address: `<id>+<login>@users.noreply.github.com` when the
 * numeric user id is known, otherwise `<login>@users.noreply.github.com`.
 */

export interface GithubAccountIdentityInput {
	login?: string | null;
	userId?: number | null;
}

/** Build the GitHub noreply email for a connected account. */
export function githubNoreplyEmail(account: GithubAccountIdentityInput): string | null {
	const login = typeof account.login === "string" ? account.login.trim() : "";
	if (!login) return null;
	const id =
		typeof account.userId === "number" && Number.isFinite(account.userId) && account.userId > 0
			? Math.trunc(account.userId)
			: null;
	return id !== null ? `${id}+${login}@users.noreply.github.com` : `${login}@users.noreply.github.com`;
}

/** Commit identity generated from a connected GitHub account. */
export function githubCommitIdentity(account: GithubAccountIdentityInput): { name: string; email: string } | null {
	const login = typeof account.login === "string" ? account.login.trim() : "";
	const email = githubNoreplyEmail(account);
	if (!login || !email) return null;
	return { name: login, email };
}

/** Practical email shape check for manually entered commit identities. */
export function isValidGitEmail(raw: string): boolean {
	const email = raw.trim();
	if (email.length === 0 || email.length > 254) return false;
	return /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email);
}
