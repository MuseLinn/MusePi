import { describe, expect, test } from "bun:test";
import {
	expectedReleaseAssets,
	isTuiBundleAsset,
	isTuiOnlyGap,
	parseVerifyArgs,
	type ReleaseEvidence,
	stableReleaseVersion,
	TUI_BUNDLE_ASSETS,
	verifyRelease,
} from "./release-verify";

const VERSION = "0.8.2";
const TAG = `v${VERSION}`;
const ALL_ASSETS = expectedReleaseAssets(VERSION);

function evidence(overrides: Partial<ReleaseEvidence> = {}): ReleaseEvidence {
	return {
		release: {
			tag: TAG,
			isDraft: false,
			isPrerelease: false,
			assets: [...ALL_ASSETS],
			body: `## [${VERSION}] - 2026-12-16\n\n本次发布：10 项新功能 · 14 项改进 · 9 项修复\n\n| Android | [MusePi-${VERSION}-app-debug.apk](https://github.com/MuseLinn/MusePi/releases/download/mobile-v${VERSION}/MusePi-${VERSION}-app-debug.apk) |`,
		},
		latestTag: TAG,
		manifest: {
			version: VERSION,
			notes: `## [${VERSION}] - 2026-12-16\n\n本次发布：10 项新功能 · 14 项改进 · 9 项修复`,
		},
		webFallbacks: [`v${VERSION}`, `v${VERSION}`],
		changelogHasHeading: true,
		...overrides,
	};
}

describe("expectedReleaseAssets", () => {
	test("lists the eight desktop installers, the five update feeds and the TUI bundle", () => {
		expect(ALL_ASSETS).toHaveLength(21);
		expect(ALL_ASSETS).toContain(`MusePi-${VERSION}-arm64.dmg`);
		expect(ALL_ASSETS).toContain(`MusePi-${VERSION}-arm64-setup.exe`);
		expect(ALL_ASSETS).toContain(`MusePi-${VERSION}-amd64.deb`);
		expect(ALL_ASSETS).toContain("latest-linux-arm64.yml");
		expect(ALL_ASSETS).toContain("update-manifest.json");
		for (const asset of TUI_BUNDLE_ASSETS) expect(ALL_ASSETS).toContain(asset);
		expect(isTuiBundleAsset("musepi-linux-x64")).toBe(true);
		expect(isTuiBundleAsset("SHA256SUMS.txt")).toBe(true);
		expect(isTuiBundleAsset(`MusePi-${VERSION}-arm64.dmg`)).toBe(false);
		expect(isTuiBundleAsset("update-manifest.json")).toBe(false);
	});
});

describe("verifyRelease", () => {
	test("passes when every surface agrees", () => {
		expect(verifyRelease(TAG, evidence())).toEqual([]);
	});

	test("reports every missing TUI asset and classifies that as the recoverable gap", () => {
		const problems = verifyRelease(
			TAG,
			evidence({
				release: {
					...evidence().release!,
					assets: ALL_ASSETS.filter(name => !name.startsWith("musepi-") && name !== "SHA256SUMS.txt"),
				},
			}),
		);
		expect(problems.map(p => p.asset).sort()).toEqual([...TUI_BUNDLE_ASSETS].sort());
		expect(problems.every(p => p.code === "missing-asset")).toBe(true);
		expect(isTuiOnlyGap(problems)).toBe(true);
	});

	test("does not treat a missing desktop asset or another gap as the recoverable gap", () => {
		const withDesktopGap = verifyRelease(
			TAG,
			evidence({
				release: {
					...evidence().release!,
					assets: ALL_ASSETS.filter(name => name !== "musepi-linux-x64" && name !== `MusePi-${VERSION}-arm64.dmg`),
				},
			}),
		);
		expect(isTuiOnlyGap(withDesktopGap)).toBe(false);
		const withWebGap = verifyRelease(TAG, evidence({ webFallbacks: ["v0.8.1"] }));
		expect(isTuiOnlyGap(withWebGap)).toBe(false);
	});

	test("reports a missing release once instead of guessing at its contents", () => {
		const problems = verifyRelease(TAG, evidence({ release: null }));
		expect(problems).toHaveLength(1);
		expect(problems[0]!.code).toBe("release-missing");
	});

	test("flags draft, prerelease and not-latest releases", () => {
		const codes = (overrides: Partial<ReleaseEvidence>) => verifyRelease(TAG, evidence(overrides)).map(p => p.code);
		expect(codes({ release: { ...evidence().release!, isDraft: true } })).toContain("draft");
		expect(codes({ release: { ...evidence().release!, isPrerelease: true } })).toContain("prerelease");
		expect(codes({ latestTag: "v0.8.1" })).toContain("not-latest");
		expect(codes({ latestTag: undefined })).not.toContain("not-latest");
	});

	test("checks the update manifest version and notes", () => {
		expect(verifyRelease(TAG, evidence({ manifest: null })).map(p => p.code)).toContain("manifest-missing");
		expect(
			verifyRelease(TAG, evidence({ manifest: { version: "0.8.1", notes: evidence().manifest!.notes } })).map(
				p => p.code,
			),
		).toContain("manifest-version");
		const noHeading = verifyRelease(
			TAG,
			evidence({ manifest: { version: VERSION, notes: "本次发布：1 项修复" } }),
		).map(p => p.code);
		expect(noHeading).toContain("manifest-notes");
		const noCounts = verifyRelease(
			TAG,
			evidence({ manifest: { version: VERSION, notes: `## [${VERSION}] - 2026-12-16` } }),
		).map(p => p.code);
		expect(noCounts).toContain("manifest-notes");
	});

	test("checks the release body counts line and the mobile-tag Android link", () => {
		const body = evidence().release!.body;
		expect(
			verifyRelease(
				TAG,
				evidence({
					release: { ...evidence().release!, body: body.replace("本次发布：", "What's in this release: ") },
				}),
			),
		).toEqual([]);
		expect(
			verifyRelease(
				TAG,
				evidence({ release: { ...evidence().release!, body: body.replace("本次发布：", "") } }),
			).map(p => p.code),
		).toContain("body-counts");
		expect(
			verifyRelease(
				TAG,
				evidence({ release: { ...evidence().release!, body: body.replace(`mobile-v${VERSION}`, `v${VERSION}`) } }),
			).map(p => p.code),
		).toContain("body-android-link");
	});

	test("checks the website fallback and the changelog section on main", () => {
		expect(verifyRelease(TAG, evidence({ webFallbacks: [`v${VERSION}`, "v0.8.1"] })).map(p => p.code)).toContain(
			"web-fallback",
		);
		expect(verifyRelease(TAG, evidence({ webFallbacks: [] })).map(p => p.code)).toContain("web-fallback");
		expect(verifyRelease(TAG, evidence({ changelogHasHeading: false })).map(p => p.code)).toContain(
			"changelog-heading",
		);
	});

	test("refuses beta and non-product tags rather than verifying the wrong asset set", () => {
		for (const tag of ["v0.8.2-beta.1", "mobile-v0.8.2", "nightly"]) {
			const problems = verifyRelease(tag, evidence());
			expect(
				problems.map(p => p.code),
				tag,
			).toEqual(["unsupported-tag"]);
		}
		expect(stableReleaseVersion("v0.8.2")).toBe("0.8.2");
		expect(stableReleaseVersion("v0.8.2-beta.1")).toBeNull();
	});
});

describe("parseVerifyArgs", () => {
	test("accepts a tag or --latest, with an optional --recover-tui", () => {
		expect(parseVerifyArgs(["v0.8.2"])).toEqual({ tag: "v0.8.2", latest: false, recoverTui: false });
		expect(parseVerifyArgs(["--latest", "--recover-tui"])).toEqual({
			tag: undefined,
			latest: true,
			recoverTui: true,
		});
	});

	test("rejects an empty, mixed or unknown invocation", () => {
		expect(typeof parseVerifyArgs([])).toBe("string");
		expect(typeof parseVerifyArgs(["v0.8.2", "--latest"])).toBe("string");
		expect(typeof parseVerifyArgs(["--nope"])).toBe("string");
		expect(typeof parseVerifyArgs(["v0.8.2", "v0.8.1"])).toBe("string");
	});
});
