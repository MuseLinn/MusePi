/**
 * Update detection and same-source upgrades for npm- and Git-installed plugins.
 *
 * Follows Magpie's dual-source rules (`internal/plugin/updates.go` & `gitrev.go`):
 * - `plugins/package.json` `dependencies[name]` is the sole source of truth:
 *   never guess npm by package name when a plugin came from a Git repository
 *   (a same-named package on npm may belong to someone else).
 * - Marketplace installs (`installed_plugins.json`) stay owned by
 *   `MarketplaceManager.checkForUpdates()`.
 * - Local copied directories, dev symlinks, `file:`/`link:` specs, and raw
 *   tarball URLs have no mutable remote channel to poll and are skipped.
 * - Git specs compare installed commit vs remote branch/tag HEAD (GitHub API
 *   for github.com, `git ls-remote` otherwise); pinned commit SHAs stay fixed.
 * - npm specs ask the configured registry chain's `/<pkg>/latest` directly;
 *   exact SemVer pins report `pinned: true` so nothing silently drifts them.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { getPluginsDir, getPluginsNodeModules, getPluginsPackageJson } from "@musepi/pi-utils";
import { readInstalledPluginsRegistry } from "../marketplace/registry";
import { isNewerVersion } from "../marketplace/version";
import { resolveRegistryConfig } from "../profile/registry-config";
import { OFFICIAL_NPM_REGISTRY, registryPlan } from "../profile/registry-fallback";
import type { InstalledPlugin } from "../runtime/types";
import { type GitSource, parseGitUrl } from "../shared/git-url";
import type { PluginManager } from "./manager";

export interface InstalledPluginUpdate {
	readonly name: string;
	readonly source: "npm" | "git";
	readonly spec: string;
	readonly installedVersion: string;
	readonly latestVersion?: string;
	readonly currentCommit?: string;
	readonly latestCommit?: string;
	readonly updateAvailable: boolean;
	readonly pinned?: boolean;
	readonly targetSpec: string;
	readonly error?: string;
}

export interface CheckInstalledPluginUpdatesOptions {
	readonly pluginsDir?: string;
	readonly packageJsonPath?: string;
	readonly nodeModulesDir?: string;
	readonly marketplaceNames?: ReadonlySet<string>;
	readonly registries?: readonly string[];
	readonly fetchImpl?: typeof fetch;
	readonly gitLsRemote?: (repo: string, ref?: string) => Promise<string | null>;
	readonly timeoutMs?: number;
}

const HEX_SHA_RE = /^[0-9a-f]{7,40}$/i;
const EXACT_SEMVER_RE = /^=?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const DEFAULT_TIMEOUT_MS = 8_000;

function shortSha(sha: string): string {
	return sha.slice(0, 7).toLowerCase();
}

function sameCommit(a: string | null | undefined, b: string | null | undefined): boolean {
	if (!a || !b) return false;
	const left = a.trim().toLowerCase();
	const right = b.trim().toLowerCase();
	if (!HEX_SHA_RE.test(left) || !HEX_SHA_RE.test(right)) return false;
	const min = Math.min(left.length, right.length);
	return left.slice(0, min) === right.slice(0, min);
}

function isPinnedNpmSpec(spec: string): boolean {
	const trimmed = spec.trim();
	return EXACT_SEMVER_RE.test(trimmed);
}

function isFixedGitRef(ref: string | undefined): boolean {
	return Boolean(ref && HEX_SHA_RE.test(ref.trim()));
}

function isTarballSpec(spec: string): boolean {
	const lower = spec.trim().toLowerCase();
	return (
		/^https?:\/\/.+\.(?:tgz|tar\.gz)(?:\?|#|$)/.test(lower) ||
		(lower.startsWith("file:") && (lower.endsWith(".tgz") || lower.endsWith(".tar.gz")))
	);
}

function isLocalSpec(spec: string): boolean {
	const lower = spec.trim().toLowerCase();
	return lower.startsWith("file:") || lower.startsWith("link:") || lower.startsWith("workspace:");
}

function readJsonObject(filePath: string): Record<string, unknown> | null {
	try {
		const raw = fs.readFileSync(filePath, "utf8");
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

async function defaultMarketplaceNames(pluginsDir: string): Promise<Set<string>> {
	const names = new Set<string>();
	const registry = await readInstalledPluginsRegistry(path.join(pluginsDir, "installed_plugins.json"));
	for (const entries of Object.values(registry.plugins)) {
		for (const entry of entries) {
			const pkg = readJsonObject(path.join(entry.installPath, "package.json"));
			if (typeof pkg?.name === "string" && pkg.name.trim()) {
				names.add(pkg.name.trim());
			}
		}
	}
	return names;
}

/** Read Bun's recorded commit SHA for an installed Git package (`.bun-tag` or `bun.lock`). */
function readInstalledGitCommit(pluginsDir: string, nodeModulesDir: string, name: string): string | null {
	const tagFile = path.join(nodeModulesDir, name, ".bun-tag");
	try {
		const tag = fs.readFileSync(tagFile, "utf8").trim();
		const m = /([0-9a-f]{7,40})$/i.exec(tag);
		if (m?.[1]) return m[1].toLowerCase();
	} catch {
		// Fall through to bun.lock inspection.
	}
	const lockFile = path.join(pluginsDir, "bun.lock");
	try {
		const text = fs.readFileSync(lockFile, "utf8");
		const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		const re = new RegExp(`"${escaped}"\\s*:\\s*\\[\\s*"[^"]*[#@]([0-9a-f]{7,40})"`, "i");
		const match = re.exec(text);
		if (match?.[1]) return match[1].toLowerCase();
	} catch {
		// Unknown commit.
	}
	return null;
}

async function fetchWithTimeout(
	fetchImpl: typeof fetch,
	url: string,
	timeoutMs: number,
	headers?: Record<string, string>,
): Promise<Response> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		return await fetchImpl(url, { headers, signal: controller.signal });
	} finally {
		clearTimeout(timer);
	}
}

async function fetchLatestNpmVersion(
	name: string,
	registries: readonly string[],
	fetchImpl: typeof fetch,
	timeoutMs: number,
): Promise<{ version: string | null; error?: string }> {
	const encoded = name.startsWith("@") ? `@${encodeURIComponent(name.slice(1))}` : encodeURIComponent(name);
	let lastError: string | undefined;
	for (const base of registries) {
		const normalized = base.endsWith("/") ? base : `${base}/`;
		const url = `${normalized}${encoded}/latest`;
		try {
			const res = await fetchWithTimeout(fetchImpl, url, timeoutMs, {
				accept: "application/json",
			});
			if (!res.ok) {
				lastError = `HTTP ${res.status} from ${normalized}`;
				continue;
			}
			const data = (await res.json()) as { version?: unknown };
			if (typeof data?.version === "string" && data.version.trim()) {
				return { version: data.version.trim() };
			}
			lastError = `Missing version in ${normalized}`;
		} catch (err) {
			lastError = err instanceof Error ? err.message : String(err);
		}
	}
	return { version: null, ...(lastError ? { error: lastError } : {}) };
}

async function defaultGitLsRemote(repo: string, ref: string | undefined, timeoutMs: number): Promise<string | null> {
	const args = ["git", "ls-remote", repo, ref?.trim() ? ref.trim() : "HEAD"];
	const proc = Bun.spawn(args, {
		stdout: "pipe",
		stderr: "ignore",
		env: {
			...process.env,
			GIT_TERMINAL_PROMPT: "0",
			GIT_SSH_COMMAND: "ssh -o BatchMode=yes",
		},
	});
	const timer = setTimeout(() => {
		try {
			proc.kill();
		} catch {
			// Ignore kill failures.
		}
	}, timeoutMs);
	try {
		const out = await new Response(proc.stdout).text();
		const code = await proc.exited;
		if (code !== 0) return null;
		const firstLine = out.split(/\r?\n/)[0] ?? "";
		const sha = firstLine.trim().split(/\s+/)[0] ?? "";
		return HEX_SHA_RE.test(sha) ? sha.toLowerCase() : null;
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
	}
}

async function fetchLatestGitCommit(
	git: GitSource,
	fetchImpl: typeof fetch,
	gitLsRemote: (repo: string, ref?: string) => Promise<string | null>,
	timeoutMs: number,
): Promise<string | null> {
	if (git.host.toLowerCase() === "github.com" && git.path) {
		const refPath = git.ref ? `/${encodeURIComponent(git.ref)}` : "/HEAD";
		const apiUrl = `https://api.github.com/repos/${git.path}/commits${refPath}`;
		try {
			const res = await fetchWithTimeout(fetchImpl, apiUrl, timeoutMs, {
				accept: "application/vnd.github+json",
				"user-agent": "musepi-plugin-updater",
			});
			if (res.ok) {
				const data = (await res.json()) as { sha?: unknown };
				if (typeof data?.sha === "string" && HEX_SHA_RE.test(data.sha)) {
					return data.sha.toLowerCase();
				}
			}
		} catch {
			// Fall back to `git ls-remote`.
		}
	}
	return gitLsRemote(git.repo, git.ref);
}

function defaultRegistries(): string[] {
	const plan = registryPlan(undefined, resolveRegistryConfig());
	const urls = plan.filter((u): u is string => typeof u === "string" && u.length > 0);
	return urls.length > 0 ? urls : [OFFICIAL_NPM_REGISTRY];
}

/** Check remote updates for all npm- and Git-installed plugins (skipping marketplace & local copies). */
export async function checkInstalledPluginUpdates(
	options: CheckInstalledPluginUpdatesOptions = {},
): Promise<{ checkedAt: string; updates: InstalledPluginUpdate[] }> {
	const pluginsDir = options.pluginsDir ?? getPluginsDir();
	const pkgJsonPath = options.packageJsonPath ?? getPluginsPackageJson();
	const nodeModulesDir = options.nodeModulesDir ?? getPluginsNodeModules();
	const fetchImpl = options.fetchImpl ?? fetch;
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const registries = options.registries ?? defaultRegistries();
	const gitLsRemote =
		options.gitLsRemote ?? ((repo: string, ref?: string) => defaultGitLsRemote(repo, ref, timeoutMs));
	const marketplaceNames = options.marketplaceNames ?? (await defaultMarketplaceNames(pluginsDir));

	const rootPkg = readJsonObject(pkgJsonPath);
	const deps =
		rootPkg?.dependencies && typeof rootPkg.dependencies === "object" && !Array.isArray(rootPkg.dependencies)
			? (rootPkg.dependencies as Record<string, unknown>)
			: {};

	const tasks: Array<Promise<InstalledPluginUpdate | null>> = [];
	for (const [name, rawSpec] of Object.entries(deps)) {
		if (typeof rawSpec !== "string") continue;
		const spec = rawSpec.trim();
		if (!spec || marketplaceNames.has(name) || isLocalSpec(spec) || isTarballSpec(spec)) continue;

		const installedPkg = readJsonObject(path.join(nodeModulesDir, name, "package.json"));
		const installedVersion = typeof installedPkg?.version === "string" ? installedPkg.version.trim() : "";

		const gitSource = parseGitUrl(spec);
		if (gitSource) {
			tasks.push(
				(async (): Promise<InstalledPluginUpdate> => {
					const currentCommit = readInstalledGitCommit(pluginsDir, nodeModulesDir, name);
					if (isFixedGitRef(gitSource.ref)) {
						return {
							name,
							source: "git",
							spec,
							installedVersion,
							...(currentCommit ? { currentCommit: shortSha(currentCommit) } : {}),
							updateAvailable: false,
							pinned: true,
							targetSpec: spec,
						};
					}
					const latestCommit = await fetchLatestGitCommit(gitSource, fetchImpl, gitLsRemote, timeoutMs);
					if (!latestCommit) {
						return {
							name,
							source: "git",
							spec,
							installedVersion,
							...(currentCommit ? { currentCommit: shortSha(currentCommit) } : {}),
							updateAvailable: false,
							targetSpec: spec,
							error: "Could not resolve remote commit",
						};
					}
					const updateAvailable = currentCommit ? !sameCommit(currentCommit, latestCommit) : false;
					return {
						name,
						source: "git",
						spec,
						installedVersion,
						...(currentCommit ? { currentCommit: shortSha(currentCommit) } : {}),
						latestCommit: shortSha(latestCommit),
						updateAvailable,
						targetSpec: spec,
					};
				})(),
			);
			continue;
		}

		// Plain npm registry spec.
		tasks.push(
			(async (): Promise<InstalledPluginUpdate> => {
				const pinned = isPinnedNpmSpec(spec);
				const { version: latestVersion, error } = await fetchLatestNpmVersion(
					name,
					registries,
					fetchImpl,
					timeoutMs,
				);
				if (!latestVersion) {
					return {
						name,
						source: "npm",
						spec,
						installedVersion,
						updateAvailable: false,
						...(pinned ? { pinned: true } : {}),
						targetSpec: `${name}@latest`,
						...(error ? { error } : {}),
					};
				}
				const updateAvailable = installedVersion ? isNewerVersion(latestVersion, installedVersion) : false;
				return {
					name,
					source: "npm",
					spec,
					installedVersion,
					latestVersion,
					updateAvailable,
					...(pinned ? { pinned: true } : {}),
					targetSpec: `${name}@${latestVersion}`,
				};
			})(),
		);
	}

	const settled = await Promise.all(tasks);
	return {
		checkedAt: new Date().toISOString(),
		updates: settled
			.filter((row): row is InstalledPluginUpdate => row !== null)
			.sort((a, b) => a.name.localeCompare(b.name)),
	};
}

/**
 * Upgrade one installed plugin strictly along its recorded source (`npm` or `git`).
 * Local/marketplace/tarball plugins throw an explicit error instead of switching sources.
 */
export async function upgradeInstalledPlugin(
	manager: Pick<PluginManager, "install">,
	name: string,
	options: {
		targetVersion?: string;
		packageJsonPath?: string;
		pluginsDir?: string;
		marketplaceNames?: ReadonlySet<string>;
	} = {},
): Promise<InstalledPlugin> {
	const pkgJsonPath = options.packageJsonPath ?? getPluginsPackageJson();
	const pluginsDir = options.pluginsDir ?? getPluginsDir();
	const marketplaceNames = options.marketplaceNames ?? (await defaultMarketplaceNames(pluginsDir));
	if (marketplaceNames.has(name)) {
		throw new Error(`Plugin "${name}" is managed by a marketplace; upgrade it from the Marketplace view.`);
	}
	const rootPkg = readJsonObject(pkgJsonPath);
	const deps =
		rootPkg?.dependencies && typeof rootPkg.dependencies === "object" && !Array.isArray(rootPkg.dependencies)
			? (rootPkg.dependencies as Record<string, unknown>)
			: {};
	const rawSpec = deps[name];
	if (typeof rawSpec !== "string" || !rawSpec.trim()) {
		throw new Error(`Plugin "${name}" has no remote npm/Git dependency entry (local or unmanaged install).`);
	}
	const spec = rawSpec.trim();
	if (isLocalSpec(spec) || isTarballSpec(spec)) {
		throw new Error(`Plugin "${name}" uses "${spec}" and cannot be upgraded automatically.`);
	}
	const gitSource = parseGitUrl(spec);
	if (gitSource) {
		if (isFixedGitRef(gitSource.ref)) {
			throw new Error(`Plugin "${name}" is pinned to commit ${gitSource.ref}.`);
		}
		return manager.install(spec);
	}
	const version = options.targetVersion?.trim();
	const installSpec = version ? `${name}@${version}` : `${name}@latest`;
	return manager.install(installSpec);
}
