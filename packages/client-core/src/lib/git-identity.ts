/**
 * Commit-identity helpers for connected GitHub accounts.
 *
 * The pure builders live in `@musepi/pi-utils` so the daemon (commit identity
 * injection) and the GUI (identity settings) share one implementation. This
 * module keeps the existing client import path.
 */

export {
	type GithubAccountIdentityInput,
	githubCommitIdentity,
	githubNoreplyEmail,
	isValidGitEmail,
} from "@musepi/pi-utils/github-identity";
