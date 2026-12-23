import * as fs from "node:fs";
import * as path from "node:path";
import { runGitRead } from "../daemon/git-runner";
import { runGh, validRepoSlug } from "../daemon/github-cli";
import { worktree as gitWorktrees } from "../utils/git";
import { probeRepoOrigin } from "../utils/github-agent-auth";

export interface GithubPrWorktreeOptions {
	cwd: string;
	repo?: string;
	number: number;
	worktreeDir?: string;
	runGhImpl?: typeof runGh;
	runGitReadImpl?: typeof runGitRead;
	listWorktrees?: typeof gitWorktrees.list;
	addWorktree?: typeof gitWorktrees.add;
}

export interface GithubPrWorktreeResult {
	ok: true;
	reused: boolean;
	worktreePath: string;
	branch: string;
	number: number;
	title: string;
	url: string;
	headRefName: string;
	baseRefName: string;
}

/** Parses a PR number like `42` or `#42`. Returns null when invalid. */
export function parsePrNumber(raw: string | number | undefined): number | null {
	if (typeof raw === "number") {
		return Number.isInteger(raw) && raw > 0 ? raw : null;
	}
	if (typeof raw !== "string") return null;
	const cleaned = raw.trim().replace(/^#/, "");
	if (!/^\d+$/.test(cleaned)) return null;
	const n = Number.parseInt(cleaned, 10);
	return Number.isInteger(n) && n > 0 ? n : null;
}

function normalizePathKey(p: string): string {
	return path.resolve(p).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

/** True when `target` resolves to `repoRoot` or a path strictly inside it. */
export function isPathInsideRepo(repoRoot: string, target: string): boolean {
	const root = normalizePathKey(repoRoot);
	const resolved = normalizePathKey(target);
	return resolved === root || resolved.startsWith(`${root}/`);
}

function resolveWorktreeTargetDir(
	repoRoot: string,
	prNumber: number,
	worktreeDir: string | undefined,
): { targetDir: string } | { error: string } {
	const targetDir = worktreeDir
		? path.resolve(repoRoot, worktreeDir)
		: path.join(repoRoot, ".worktrees", `pr-${prNumber}`);
	if (!isPathInsideRepo(repoRoot, targetDir)) {
		return { error: "worktreeDir must stay inside the repository root" };
	}
	return { targetDir };
}

/**
 * Fetches a GitHub PR head into a local linked worktree (`.worktrees/pr-<n>`
 * under the repo root by default), reusing an existing worktree when present.
 */
export async function checkoutGithubPrWorktree(
	options: GithubPrWorktreeOptions,
): Promise<GithubPrWorktreeResult | { error: string }> {
	const prNumber = parsePrNumber(options.number);
	if (prNumber === null) return { error: "Valid PR number required" };

	const ghExec = options.runGhImpl ?? runGh;
	const gitExec = options.runGitReadImpl ?? runGitRead;
	const listWorktrees = options.listWorktrees ?? gitWorktrees.list;
	const addWorktree = options.addWorktree ?? gitWorktrees.add;

	const cwd = path.resolve(options.cwd);
	const origin = probeRepoOrigin(cwd);
	const repoRoot = origin.root ? path.resolve(origin.root) : cwd;

	const slug = validRepoSlug(options.repo);
	const viewArgs = [
		"pr",
		"view",
		String(prNumber),
		"--json",
		"number,title,url,headRefName,baseRefName",
		...(slug ? ["--repo", slug] : []),
	];
	const viewRes = await ghExec(repoRoot, viewArgs);
	if (viewRes.exitCode === null) return { error: "gh CLI not installed" };
	if (viewRes.exitCode !== 0) {
		return { error: viewRes.stderr.trim() || `Failed to load PR #${prNumber}` };
	}

	let pr: { number?: number; title?: string; url?: string; headRefName?: string; baseRefName?: string };
	try {
		pr = JSON.parse(viewRes.stdout) as typeof pr;
	} catch {
		return { error: "invalid gh output" };
	}
	const title = typeof pr.title === "string" ? pr.title : `PR #${prNumber}`;
	const url = typeof pr.url === "string" ? pr.url : "";
	const headRefName = typeof pr.headRefName === "string" && pr.headRefName ? pr.headRefName : `pr-${prNumber}`;
	const baseRefName = typeof pr.baseRefName === "string" && pr.baseRefName ? pr.baseRefName : "main";

	const resolvedTarget = resolveWorktreeTargetDir(repoRoot, prNumber, options.worktreeDir);
	if ("error" in resolvedTarget) return resolvedTarget;
	const targetDir = resolvedTarget.targetDir;
	const targetKey = normalizePathKey(targetDir);
	const localBranch = `pr/${prNumber}`;

	try {
		const existing = await listWorktrees(repoRoot);
		const matched = existing.find(entry => normalizePathKey(entry.path) === targetKey);
		if (matched && fs.existsSync(matched.path)) {
			return {
				ok: true,
				reused: true,
				worktreePath: matched.path,
				branch: (matched.branch ?? "").replace(/^refs\/heads\//, "") || localBranch,
				number: prNumber,
				title,
				url,
				headRefName,
				baseRefName,
			};
		}
		const sameBranch = existing.find(
			entry => (entry.branch ?? "").replace(/^refs\/heads\//, "") === headRefName && fs.existsSync(entry.path),
		);
		if (sameBranch) {
			return {
				ok: true,
				reused: true,
				worktreePath: sameBranch.path,
				branch: headRefName,
				number: prNumber,
				title,
				url,
				headRefName,
				baseRefName,
			};
		}
	} catch {
		// Fall through to creating the worktree.
	}

	const remoteRef = `refs/remotes/origin/pr-${prNumber}`;
	const fetchRes = await gitExec(repoRoot, ["fetch", "origin", `pull/${prNumber}/head:${remoteRef}`], 30_000);
	if (fetchRes.exitCode !== 0) {
		return { error: fetchRes.stderr.trim() || `Failed to fetch PR #${prNumber} from origin` };
	}

	await fs.promises.mkdir(path.dirname(targetDir), { recursive: true });
	try {
		await addWorktree(repoRoot, targetDir, localBranch, { createBranch: true, startPoint: remoteRef });
		return {
			ok: true,
			reused: false,
			worktreePath: targetDir,
			branch: localBranch,
			number: prNumber,
			title,
			url,
			headRefName,
			baseRefName,
		};
	} catch {
		// If branch `pr/<number>` already exists locally, reset to fetched PR head via detached checkout.
		try {
			await addWorktree(repoRoot, targetDir, remoteRef, { detach: true });
			return {
				ok: true,
				reused: false,
				worktreePath: targetDir,
				branch: "",
				number: prNumber,
				title,
				url,
				headRefName,
				baseRefName,
			};
		} catch (err) {
			return { error: err instanceof Error ? err.message : String(err) };
		}
	}
}
