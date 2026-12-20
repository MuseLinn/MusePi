import { describe, expect, test } from "bun:test";
import {
	buildDownloadStats,
	buildRecentChanges,
	buildStarHistory,
	classifyAssetPlatform,
	isCountedDownloadAsset,
	pickLatestReleases,
} from "./build-site-stats.ts";

describe("build-site-stats", () => {
	test("counts real installers and CLI binaries while excluding updater manifests", () => {
		expect(isCountedDownloadAsset("MusePi-0.8.2-arm64.dmg")).toBe(true);
		expect(isCountedDownloadAsset("MusePi-0.8.2-setup.exe")).toBe(true);
		expect(isCountedDownloadAsset("MusePi-0.8.2-x86_64.AppImage")).toBe(true);
		expect(isCountedDownloadAsset("MusePi-0.8.2-amd64.deb")).toBe(true);
		expect(isCountedDownloadAsset("MusePi-0.8.2-app-debug.apk")).toBe(true);
		expect(isCountedDownloadAsset("musepi-darwin-arm64")).toBe(true);
		expect(isCountedDownloadAsset("musepi-windows-x64.exe")).toBe(true);

		expect(isCountedDownloadAsset("latest-mac.yml")).toBe(false);
		expect(isCountedDownloadAsset("latest.yml")).toBe(false);
		expect(isCountedDownloadAsset("beta-linux.yml")).toBe(false);
		expect(isCountedDownloadAsset("update-manifest.json")).toBe(false);
		expect(isCountedDownloadAsset("SHA256SUMS.txt")).toBe(false);
	});

	test("classifies release assets by platform", () => {
		expect(classifyAssetPlatform("MusePi-0.8.2-arm64.dmg")).toBe("macos");
		expect(classifyAssetPlatform("MusePi-0.8.2-arm64-mac.zip")).toBe("macos");
		expect(classifyAssetPlatform("MusePi-0.8.2-setup.exe")).toBe("windows");
		expect(classifyAssetPlatform("MusePi-0.8.2-x86_64.AppImage")).toBe("linux");
		expect(classifyAssetPlatform("MusePi-0.8.2-amd64.deb")).toBe("linux");
		expect(classifyAssetPlatform("MusePi-0.8.2-app-debug.apk")).toBe("android");
		expect(classifyAssetPlatform("musepi-linux-x64")).toBe("cli");
	});

	test("aggregates monthly downloads and platform breakdown without manifests", () => {
		const stats = buildDownloadStats([
			{
				tag_name: "v0.8.1",
				html_url: "https://example.com/v0.8.1",
				published_at: "2026-11-10T00:00:00Z",
				assets: [
					{ name: "MusePi-0.8.1-arm64.dmg", browser_download_url: "https://example.com/a", download_count: 10 },
					{ name: "latest-mac.yml", browser_download_url: "https://example.com/b", download_count: 500 },
					{ name: "musepi-linux-x64", browser_download_url: "https://example.com/c", download_count: 4 },
				],
			},
			{
				tag_name: "mobile-v0.8.2",
				html_url: "https://example.com/m",
				prerelease: true,
				published_at: "2026-12-01T00:00:00Z",
				assets: [
					{
						name: "MusePi-0.8.2-app-debug.apk",
						browser_download_url: "https://example.com/apk",
						download_count: 7,
					},
				],
			},
			{
				tag_name: "v0.9.0-draft",
				html_url: "https://example.com/draft",
				draft: true,
				published_at: "2026-12-02T00:00:00Z",
				assets: [
					{ name: "MusePi-0.9.0-setup.exe", browser_download_url: "https://example.com/d", download_count: 99 },
				],
			},
		]);

		expect(stats.total).toBe(21);
		expect(stats.byMonth).toEqual([
			{ month: "2026-11", downloads: 14, releases: 1 },
			{ month: "2026-12", downloads: 7, releases: 1 },
		]);
		expect(stats.byPlatform.macos).toBe(10);
		expect(stats.byPlatform.cli).toBe(4);
		expect(stats.byPlatform.android).toBe(7);
	});

	test("builds cumulative star history and filters housekeeping commits", () => {
		const history = buildStarHistory(["2026-08-05T10:00:00Z", "2026-08-05T12:00:00Z", "2026-09-01T08:00:00Z"], 3);
		expect(history).toEqual([
			{ date: "2026-08-05", total: 2 },
			{ date: "2026-09-01", total: 3 },
		]);

		const changes = buildRecentChanges([
			{
				html_url: "https://example.com/1",
				sha: "aaaaaaa",
				commit: { message: "chore: bump version", committer: { date: "2026-12-19" } },
			},
			{
				html_url: "https://example.com/2",
				sha: "bbbbbbb",
				commit: { message: "feat(bot): add DM capsule (#42)", committer: { date: "2026-12-18" } },
			},
		]);
		expect(changes).toEqual([
			{ title: "add DM capsule", tag: "#42", url: "https://example.com/2", date: "2026-12-18", kind: "commit" },
		]);
	});

	test("picks the newest stable desktop and mobile releases separately", () => {
		const picked = pickLatestReleases([
			{
				tag_name: "channel-beta",
				html_url: "https://example.com/beta",
				prerelease: true,
				published_at: "2026-12-19T00:00:00Z",
				assets: [
					{
						name: "MusePi-0.8.3-beta.2-arm64.dmg",
						browser_download_url: "https://example.com/b",
						download_count: 1,
					},
				],
			},
			{
				tag_name: "v0.8.2",
				html_url: "https://example.com/v0.8.2",
				prerelease: false,
				published_at: "2026-12-17T00:00:00Z",
				assets: [
					{ name: "MusePi-0.8.2-arm64.dmg", browser_download_url: "https://example.com/d", download_count: 5 },
				],
			},
			{
				tag_name: "mobile-v0.8.2",
				html_url: "https://example.com/m2",
				prerelease: true,
				published_at: "2026-12-17T00:00:00Z",
				assets: [
					{ name: "MusePi-0.8.2-app-debug.apk", browser_download_url: "https://example.com/a", download_count: 4 },
				],
			},
		]);
		expect(picked.latestDesktop?.tag).toBe("v0.8.2");
		expect(picked.latestMobile?.tag).toBe("mobile-v0.8.2");
		expect(picked.latestMobile?.asset?.name).toBe("MusePi-0.8.2-app-debug.apk");
	});
});
