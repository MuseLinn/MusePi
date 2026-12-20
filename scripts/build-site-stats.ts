#!/usr/bin/env bun
/**
 * Generate `web/data/repo-stats.json` at Pages build time.
 *
 * Keeps GitHub stars, cumulative star trend, real installer/binary download
 * trends (excluding updater metadata manifests and checksums), latest desktop
 * and mobile release assets, recent repository activity, and 30-day npm
 * downloads fresh without forcing visitors to hit GitHub's anonymous
 * 60 req/hr API rate limit.
 *
 * Usage:
 *   bun scripts/build-site-stats.ts
 */

import * as fs from "node:fs";
import * as path from "node:path";

export const REPO = "MuseLinn/MusePi";
export const NPM_PACKAGE = "@musepi/pi-coding-agent";
const OUTPUT_PATH = path.resolve(import.meta.dirname, "../web/data/repo-stats.json");
const API_BASE = "https://api.github.com";

export type PlatformKey = "macos" | "windows" | "linux" | "android" | "cli" | "other";

export interface ReleaseAssetSummary {
	name: string;
	size: number;
	url: string;
	downloads: number;
	platform: PlatformKey;
}

export interface MonthlyDownloadPoint {
	month: string;
	downloads: number;
	releases: number;
}

export interface StarHistoryPoint {
	date: string;
	total: number;
}

export interface RecentChangeItem {
	title: string;
	tag: string | null;
	url: string;
	date: string;
	kind: "release" | "commit";
}

export interface RepoStatsSnapshot {
	repo: string;
	generatedAt: string;
	stars: number;
	forks: number;
	license: string;
	pushedAt: string | null;
	releasesCount: number;
	downloads: {
		total: number;
		byMonth: MonthlyDownloadPoint[];
		byPlatform: Record<PlatformKey, number>;
	};
	starHistory: StarHistoryPoint[];
	npm: {
		package: string;
		lastMonth: number | null;
	};
	latestDesktop: {
		tag: string;
		publishedAt: string | null;
		url: string;
		assets: ReleaseAssetSummary[];
	} | null;
	latestMobile: {
		tag: string;
		publishedAt: string | null;
		url: string;
		asset: ReleaseAssetSummary | null;
	} | null;
	recentChanges: RecentChangeItem[];
}

export interface GithubReleaseAssetRaw {
	name: string;
	size?: number;
	browser_download_url: string;
	download_count?: number;
}

export interface GithubReleaseRaw {
	tag_name: string;
	name?: string | null;
	html_url: string;
	prerelease?: boolean;
	draft?: boolean;
	published_at?: string | null;
	created_at?: string | null;
	assets?: GithubReleaseAssetRaw[];
}

export interface GithubCommitRaw {
	html_url: string;
	sha?: string;
	commit?: {
		message?: string;
		committer?: { date?: string };
	};
}

/** Real user downloads only: exclude auto-updater manifests and checksums. */
const DOWNLOAD_ASSET_RE = /\.(dmg|exe|AppImage|deb|apk|zip)$/i;
const CLI_BINARY_RE = /^musepi-(darwin|linux|windows)/i;
const QUIET_COMMIT_RE = /^(chore|test|ci|build|docs|style|refactor)(\(.*?\))?!?:|^Merge /i;

export function isCountedDownloadAsset(name: string): boolean {
	if (!name) return false;
	if (/\.yml$/i.test(name) || /\.json$/i.test(name) || /SHA256SUMS/i.test(name)) return false;
	return DOWNLOAD_ASSET_RE.test(name) || CLI_BINARY_RE.test(name);
}

export function classifyAssetPlatform(name: string): PlatformKey {
	if (/\.apk$/i.test(name)) return "android";
	if (CLI_BINARY_RE.test(name)) return "cli";
	if (/\.(dmg)$/i.test(name) || /-mac\.zip$/i.test(name)) return "macos";
	if (/\.exe$/i.test(name)) return "windows";
	if (/\.(AppImage|deb)$/i.test(name)) return "linux";
	return "other";
}

export function buildDownloadStats(releases: GithubReleaseRaw[]): RepoStatsSnapshot["downloads"] {
	const monthly = new Map<string, { downloads: number; releases: number }>();
	const byPlatform: Record<PlatformKey, number> = {
		macos: 0,
		windows: 0,
		linux: 0,
		android: 0,
		cli: 0,
		other: 0,
	};
	let total = 0;

	for (const release of releases) {
		if (release.draft) continue;
		const month = (release.published_at || release.created_at || "").slice(0, 7);
		if (month && !monthly.has(month)) monthly.set(month, { downloads: 0, releases: 0 });
		const bucket = month ? monthly.get(month)! : null;
		if (bucket) bucket.releases += 1;

		for (const asset of release.assets ?? []) {
			if (!isCountedDownloadAsset(asset.name)) continue;
			const count = typeof asset.download_count === "number" ? asset.download_count : 0;
			total += count;
			if (bucket) bucket.downloads += count;
			byPlatform[classifyAssetPlatform(asset.name)] += count;
		}
	}

	const byMonth = [...monthly.entries()]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([month, data]) => ({ month, downloads: data.downloads, releases: data.releases }));

	return { total, byMonth, byPlatform };
}

export function buildStarHistory(
	starredAtDates: string[],
	currentTotal: number,
	fallbackDate?: string,
): StarHistoryPoint[] {
	const sorted = starredAtDates
		.map(raw => raw.slice(0, 10))
		.filter(day => /^\d{4}-\d{2}-\d{2}$/.test(day))
		.sort();

	if (sorted.length === 0) {
		const date = (fallbackDate || new Date().toISOString()).slice(0, 10);
		return [{ date, total: currentTotal }];
	}

	const byDay = new Map<string, number>();
	let cumulative = 0;
	for (const day of sorted) {
		cumulative += 1;
		byDay.set(day, cumulative);
	}

	const points: StarHistoryPoint[] = [...byDay.entries()].map(([date, total]) => ({ date, total }));
	const lastPoint = points[points.length - 1]!;
	if (currentTotal > lastPoint.total) {
		const today = new Date().toISOString().slice(0, 10);
		if (lastPoint.date === today) lastPoint.total = currentTotal;
		else points.push({ date: today, total: currentTotal });
	}
	return points;
}

export function pickLatestReleases(
	releases: GithubReleaseRaw[],
): Pick<RepoStatsSnapshot, "latestDesktop" | "latestMobile"> {
	const published = releases.filter(release => !release.draft);

	const toAsset = (asset: GithubReleaseAssetRaw): ReleaseAssetSummary => ({
		name: asset.name,
		size: typeof asset.size === "number" ? asset.size : 0,
		url: asset.browser_download_url,
		downloads: typeof asset.download_count === "number" ? asset.download_count : 0,
		platform: classifyAssetPlatform(asset.name),
	});

	const desktop = published
		.filter(release => !release.prerelease && /^v\d/.test(release.tag_name))
		.sort((a, b) => (b.published_at || b.created_at || "").localeCompare(a.published_at || a.created_at || ""))[0];

	const mobile = published
		.filter(release => /^mobile-v\d/.test(release.tag_name))
		.sort((a, b) => (b.published_at || b.created_at || "").localeCompare(a.published_at || a.created_at || ""))[0];

	return {
		latestDesktop: desktop
			? {
					tag: desktop.tag_name,
					publishedAt: desktop.published_at || desktop.created_at || null,
					url: desktop.html_url,
					assets: (desktop.assets ?? []).filter(asset => isCountedDownloadAsset(asset.name)).map(toAsset),
				}
			: null,
		latestMobile: mobile
			? {
					tag: mobile.tag_name,
					publishedAt: mobile.published_at || mobile.created_at || null,
					url: mobile.html_url,
					asset: (() => {
						const apk = (mobile.assets ?? []).find(asset => /\.apk$/i.test(asset.name));
						return apk ? toAsset(apk) : null;
					})(),
				}
			: null,
	};
}

export function buildRecentChanges(commits: GithubCommitRaw[], limit = 5): RecentChangeItem[] {
	const items: RecentChangeItem[] = [];
	for (const entry of commits) {
		const message = entry.commit?.message ?? "";
		const subject = message.split("\n", 1)[0]?.trim() ?? "";
		if (!subject || QUIET_COMMIT_RE.test(subject)) continue;
		const date = entry.commit?.committer?.date ?? "";
		const prMatch = subject.match(/\s*\(#([A-Za-z0-9-]+)\)$/);
		const cleanTitle = subject
			.slice(0, prMatch?.index ?? subject.length)
			.replace(/^\w+(?:\([^)]*\))?!?:\s*/, "")
			.trim();
		if (!cleanTitle) continue;
		items.push({
			title: cleanTitle,
			tag: prMatch ? `#${prMatch[1]}` : entry.sha ? entry.sha.slice(0, 7) : null,
			url: entry.html_url,
			date,
			kind: "commit",
		});
		if (items.length >= limit) break;
	}
	return items;
}

function githubHeaders(accept = "application/vnd.github+json"): HeadersInit {
	const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
	const headers: Record<string, string> = {
		Accept: accept,
		"User-Agent": "musepi-pages-stats",
	};
	if (token) headers.Authorization = `Bearer ${token}`;
	return headers;
}

async function fetchJson<T>(url: string, headers?: HeadersInit, timeoutMs = 10_000): Promise<T | null> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const response = await fetch(url, { headers, signal: controller.signal });
		if (!response.ok) return null;
		return (await response.json()) as T;
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
	}
}

async function fetchPaginated<T>(urlPath: string, accept: string, maxPages = 10): Promise<T[] | null> {
	const items: T[] = [];
	for (let page = 1; page <= maxPages; page += 1) {
		const separator = urlPath.includes("?") ? "&" : "?";
		const chunk = await fetchJson<T[]>(
			`${API_BASE}${urlPath}${separator}per_page=100&page=${page}`,
			githubHeaders(accept),
		);
		if (!chunk) return page === 1 ? null : items;
		items.push(...chunk);
		if (chunk.length < 100) break;
	}
	return items;
}

async function collectSnapshot(): Promise<RepoStatsSnapshot | null> {
	const [repo, releases, stargazers, commits, npmPoint] = await Promise.all([
		fetchJson<{
			stargazers_count?: number;
			forks_count?: number;
			license?: { spdx_id?: string | null } | null;
			pushed_at?: string | null;
		}>(`${API_BASE}/repos/${REPO}`, githubHeaders()),
		fetchPaginated<GithubReleaseRaw>(`/repos/${REPO}/releases`, "application/vnd.github+json", 10),
		fetchPaginated<{ starred_at?: string }>(`/repos/${REPO}/stargazers`, "application/vnd.github.star+json", 20),
		fetchJson<GithubCommitRaw[]>(`${API_BASE}/repos/${REPO}/commits?per_page=30`, githubHeaders()),
		fetchJson<{ downloads?: number }>(
			`https://api.npmjs.org/downloads/point/last-month/${encodeURIComponent(NPM_PACKAGE)}`,
		),
	]);

	if (!repo || !releases) return null;

	const stars = typeof repo.stargazers_count === "number" ? repo.stargazers_count : 0;
	const forks = typeof repo.forks_count === "number" ? repo.forks_count : 0;
	const starredDates = (stargazers ?? [])
		.map(entry => entry.starred_at)
		.filter((value): value is string => typeof value === "string");
	const { latestDesktop, latestMobile } = pickLatestReleases(releases);

	return {
		repo: REPO,
		generatedAt: new Date().toISOString(),
		stars,
		forks,
		license: repo.license?.spdx_id || "Apache-2.0",
		pushedAt: repo.pushed_at ?? null,
		releasesCount: releases.filter(release => !release.draft).length,
		downloads: buildDownloadStats(releases),
		starHistory: buildStarHistory(starredDates, stars, repo.pushed_at ?? undefined),
		npm: {
			package: NPM_PACKAGE,
			lastMonth: typeof npmPoint?.downloads === "number" ? npmPoint.downloads : null,
		},
		latestDesktop,
		latestMobile,
		recentChanges: buildRecentChanges(commits ?? [], 5),
	};
}

if (import.meta.main) {
	const snapshot = await collectSnapshot();
	if (snapshot) {
		fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
		fs.writeFileSync(OUTPUT_PATH, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
		console.log(
			`[site-stats] stars=${snapshot.stars} downloads=${snapshot.downloads.total} releases=${snapshot.releasesCount} -> web/data/repo-stats.json`,
		);
	} else if (fs.existsSync(OUTPUT_PATH)) {
		console.warn("[site-stats] GitHub API unavailable; keeping existing web/data/repo-stats.json");
	} else {
		console.error("[site-stats] GitHub API unavailable and no existing snapshot found");
		process.exit(1);
	}
}
