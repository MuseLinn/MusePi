import { afterEach, describe, expect, it, vi } from "bun:test";
import {
	getLatestRelease,
	getReleaseBinaryAsset,
	parseSha256SumForBinary,
	pickNewerReleaseInfo,
	type ReleaseInfo,
	releaseBinaryName,
	resolveConfiguredUpdateChannel,
	resolveGitHubToken,
	runUpdateCommand,
} from "../../src/cli/update-cli";
import { Settings } from "../../src/config/settings";

type FetchInput = string | URL | Request;
type FetchInit = RequestInit | BunFetchRequestInit;

describe("runUpdateCommand fetch cancellation", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("checks release metadata with a timeout signal", async () => {
		let requestSignal: AbortSignal | undefined;
		vi.spyOn(console, "log").mockImplementation(() => {});
		const fetchStub = Object.assign(
			async (input: FetchInput, init?: FetchInit) => {
				requestSignal = init?.signal ?? undefined;
				// The default channel follows the running version (stable builds
				// read /latest, prerelease builds read /beta), so answer with a
				// matching manifest for whichever dist-tag the code requested.
				const url = String(input);
				return Response.json({ version: url.endsWith("/beta") ? "999.0.0-beta.1" : "999.0.0" });
			},
			{ preconnect: globalThis.fetch.preconnect },
		);
		vi.spyOn(globalThis, "fetch").mockImplementation(fetchStub);

		await runUpdateCommand({ force: false, check: true });

		expect(requestSignal).toBeInstanceOf(AbortSignal);
	});
});

describe("resolveConfiguredUpdateChannel", () => {
	const withChannel = (value: string | undefined) => async () =>
		Settings.isolated(value === undefined ? {} : { "update.channel": value });

	it("follows a beta update.channel setting from a stable build", async () => {
		expect(await resolveConfiguredUpdateChannel("0.8.2", withChannel("beta"))).toBe("beta");
	});

	it("keeps the stable default when the setting is absent or stable", async () => {
		expect(await resolveConfiguredUpdateChannel("0.8.2", withChannel(undefined))).toBe("stable");
		expect(await resolveConfiguredUpdateChannel("0.8.2", withChannel("stable"))).toBe("stable");
	});

	it("never downgrades a beta build to stable", async () => {
		expect(await resolveConfiguredUpdateChannel("0.8.2-beta.1", withChannel("stable"))).toBe("beta");
	});

	it("falls back to the version-derived channel when settings fail to load", async () => {
		const failing = async () => {
			throw new Error("settings unavailable");
		};
		expect(await resolveConfiguredUpdateChannel("0.8.2", failing)).toBe("stable");
		expect(await resolveConfiguredUpdateChannel("0.8.2-beta.1", failing)).toBe("beta");
	});
});

describe("getLatestRelease rename pointers", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	function stubRegistry(manifests: Record<string, unknown>): string[] {
		const urls: string[] = [];
		const fetchStub = Object.assign(
			async (input: FetchInput) => {
				const url = String(input);
				urls.push(url);
				let manifest: unknown;
				for (const pkg in manifests) {
					if (url.includes(pkg)) {
						manifest = manifests[pkg];
						break;
					}
				}
				if (!manifest) return new Response(null, { status: 404, statusText: "Not Found" });
				return Response.json(manifest);
			},
			{ preconnect: globalThis.fetch.preconnect },
		);
		vi.spyOn(globalThis, "fetch").mockImplementation(fetchStub);
		return urls;
	}

	it("follows musepi.rename to the new package and resolves version, dist, and names from its manifest", async () => {
		const urls = stubRegistry({
			"@new/omp": { version: "999.1.0", musepi: { dist: "npm" } },
			"@musepi/pi-coding-agent": {
				version: "999.0.0",
				musepi: { dist: "binary", rename: { package: "@new/omp", natives: "@new/natives" } },
			},
		});

		const release = await getLatestRelease({ channel: "stable" });

		expect(release.version).toBe("999.1.0");
		expect(release.dist).toBe("npm");
		expect(release.packages).toEqual({ pkg: "@new/omp", natives: "@new/natives" });
		expect(urls).toEqual([
			"https://registry.npmjs.org/@musepi/pi-coding-agent/latest",
			"https://registry.npmjs.org/@new/omp/latest",
		]);
	});

	it("ignores a rename pointer that cycles back to an already-visited package", async () => {
		const urls = stubRegistry({
			"@musepi/pi-coding-agent": {
				version: "999.0.0",
				musepi: { rename: { package: "@musepi/pi-coding-agent" } },
			},
		});

		const release = await getLatestRelease({ channel: "stable" });

		expect(urls).toHaveLength(1);
		expect(release.version).toBe("999.0.0");
		expect(release.packages).toEqual({ pkg: "@musepi/pi-coding-agent", natives: "@musepi/pi-natives" });
	});

	it("falls back to the GitHub release when the npm registry 404s", async () => {
		const urls: string[] = [];
		const fetchStub = Object.assign(
			async (input: FetchInput) => {
				const url = String(input);
				urls.push(url);
				if (url.startsWith("https://registry.npmjs.org/")) {
					return new Response(null, { status: 404, statusText: "Not Found" });
				}
				if (url === "https://api.github.com/repos/MuseLinn/MusePi/releases/latest") {
					return Response.json({ tag_name: "v0.4.11" });
				}
				return new Response(null, { status: 404, statusText: "Not Found" });
			},
			{ preconnect: globalThis.fetch.preconnect },
		);
		vi.spyOn(globalThis, "fetch").mockImplementation(fetchStub);

		const release = await getLatestRelease({ channel: "stable" });

		expect(release.version).toBe("0.4.11");
		expect(release.dist).toBe("binary");
		expect(release.packages).toEqual({ pkg: "@musepi/pi-coding-agent", natives: "@musepi/pi-natives" });
		expect(urls).toEqual([
			"https://registry.npmjs.org/@musepi/pi-coding-agent/latest",
			"https://api.github.com/repos/MuseLinn/MusePi/releases/latest",
		]);
	});

	it("queries both stable and beta npm dist-tags for beta builds and picks the newest", async () => {
		const urls: string[] = [];
		const fetchStub = Object.assign(
			async (input: FetchInput) => {
				const url = String(input);
				urls.push(url);
				if (url === "https://registry.npmjs.org/@musepi/pi-coding-agent/latest") {
					return Response.json({ version: "0.6.3", musepi: { dist: "npm" } });
				}
				if (url === "https://registry.npmjs.org/@musepi/pi-coding-agent/beta") {
					return Response.json({ version: "0.6.4-beta.2", musepi: { dist: "npm" } });
				}
				return new Response(null, { status: 404, statusText: "Not Found" });
			},
			{ preconnect: globalThis.fetch.preconnect },
		);
		vi.spyOn(globalThis, "fetch").mockImplementation(fetchStub);

		const release = await getLatestRelease({ channel: "beta" });

		expect(release.version).toBe("0.6.4-beta.2");
		expect(urls).toEqual([
			"https://registry.npmjs.org/@musepi/pi-coding-agent/latest",
			"https://registry.npmjs.org/@musepi/pi-coding-agent/beta",
		]);
	});

	it("resolves beta binary updates from both stable and channel-beta GitHub feeds", async () => {
		const urls: string[] = [];
		const manifestUrl = "https://github.com/MuseLinn/MusePi/releases/download/channel-beta/update-manifest.json";
		const fetchStub = Object.assign(
			async (input: FetchInput) => {
				const url = String(input);
				urls.push(url);
				if (url.startsWith("https://registry.npmjs.org/")) {
					return new Response(null, { status: 404, statusText: "Not Found" });
				}
				if (url === "https://api.github.com/repos/MuseLinn/MusePi/releases/latest") {
					return Response.json({ tag_name: "v0.6.3" });
				}
				if (url === "https://api.github.com/repos/MuseLinn/MusePi/releases/tags/channel-beta") {
					return Response.json({
						tag_name: "channel-beta",
						draft: false,
						prerelease: true,
						assets: [{ name: "update-manifest.json", state: "uploaded", browser_download_url: manifestUrl }],
					});
				}
				if (url === manifestUrl) return Response.json({ version: "0.6.4-beta.2" });
				return new Response(null, { status: 404, statusText: "Not Found" });
			},
			{ preconnect: globalThis.fetch.preconnect },
		);
		vi.spyOn(globalThis, "fetch").mockImplementation(fetchStub);

		const release = await getLatestRelease({ channel: "beta" });

		expect(release).toMatchObject({ tag: "v0.6.4-beta.2", version: "0.6.4-beta.2", dist: "binary" });
		expect(urls).toContain("https://registry.npmjs.org/@musepi/pi-coding-agent/latest");
		expect(urls).toContain("https://registry.npmjs.org/@musepi/pi-coding-agent/beta");
		expect(urls).toContain("https://api.github.com/repos/MuseLinn/MusePi/releases/latest");
		expect(urls).toContain("https://api.github.com/repos/MuseLinn/MusePi/releases/tags/channel-beta");
		expect(urls).toContain(manifestUrl);
	});

	it("returns the newer stable GitHub release on beta channel when beta lags or is 404", async () => {
		const manifestUrl = "https://github.com/MuseLinn/MusePi/releases/download/channel-beta/update-manifest.json";
		let betaMissing = false;
		const fetchStub = Object.assign(
			async (input: FetchInput) => {
				const url = String(input);
				if (url.startsWith("https://registry.npmjs.org/")) {
					return new Response(null, { status: 404, statusText: "Not Found" });
				}
				if (url === "https://api.github.com/repos/MuseLinn/MusePi/releases/latest") {
					return Response.json({ tag_name: betaMissing ? "v0.8.7" : "v0.8.6" });
				}
				if (url === "https://api.github.com/repos/MuseLinn/MusePi/releases/tags/channel-beta") {
					if (betaMissing) return new Response(null, { status: 404, statusText: "Not Found" });
					return Response.json({
						tag_name: "channel-beta",
						draft: false,
						prerelease: true,
						assets: [{ name: "update-manifest.json", state: "uploaded", browser_download_url: manifestUrl }],
					});
				}
				if (url === manifestUrl) return Response.json({ version: "0.8.5-beta.5" });
				return new Response(null, { status: 404, statusText: "Not Found" });
			},
			{ preconnect: globalThis.fetch.preconnect },
		);
		vi.spyOn(globalThis, "fetch").mockImplementation(fetchStub);

		expect(await getLatestRelease({ channel: "beta" })).toMatchObject({ tag: "v0.8.6", version: "0.8.6" });

		betaMissing = true;
		expect(await getLatestRelease({ channel: "beta" })).toMatchObject({ tag: "v0.8.7", version: "0.8.7" });
	});

	it("checks GitHub channel-beta when npm /latest succeeds and npm /beta 404s, picking the newer release", async () => {
		const manifestUrl = "https://github.com/MuseLinn/MusePi/releases/download/channel-beta/update-manifest.json";
		let ghBetaVersion: string | null = "0.9.1-beta.1";
		const fetchStub = Object.assign(
			async (input: FetchInput) => {
				const url = String(input);
				if (url === "https://registry.npmjs.org/@musepi/pi-coding-agent/latest") {
					return Response.json({ version: "0.9.0", musepi: { dist: "npm" } });
				}
				if (url === "https://registry.npmjs.org/@musepi/pi-coding-agent/beta") {
					return new Response(null, { status: 404, statusText: "Not Found" });
				}
				if (url === "https://api.github.com/repos/MuseLinn/MusePi/releases/tags/channel-beta") {
					if (ghBetaVersion === null) return new Response(null, { status: 404, statusText: "Not Found" });
					return Response.json({
						tag_name: "channel-beta",
						draft: false,
						prerelease: true,
						assets: [{ name: "update-manifest.json", state: "uploaded", browser_download_url: manifestUrl }],
					});
				}
				if (url === manifestUrl && ghBetaVersion !== null) {
					return Response.json({ version: ghBetaVersion });
				}
				return new Response(null, { status: 404, statusText: "Not Found" });
			},
			{ preconnect: globalThis.fetch.preconnect },
		);
		vi.spyOn(globalThis, "fetch").mockImplementation(fetchStub);

		expect(await getLatestRelease({ channel: "beta" })).toMatchObject({
			tag: "v0.9.1-beta.1",
			version: "0.9.1-beta.1",
			dist: "binary",
		});

		ghBetaVersion = "0.8.5-beta.5";
		expect(await getLatestRelease({ channel: "beta" })).toMatchObject({
			tag: "v0.9.0",
			version: "0.9.0",
			dist: "npm",
		});

		ghBetaVersion = null;
		expect(await getLatestRelease({ channel: "beta" })).toMatchObject({
			tag: "v0.9.0",
			version: "0.9.0",
			dist: "npm",
		});
	});

	it("propagates non-404 registry failures on beta when no feed succeeds", async () => {
		const fetchStub = Object.assign(
			async (input: FetchInput) => {
				const url = String(input);
				if (url.endsWith("/latest")) {
					return new Response(null, { status: 500, statusText: "Internal Server Error" });
				}
				return new Response(null, { status: 404, statusText: "Not Found" });
			},
			{ preconnect: globalThis.fetch.preconnect },
		);
		vi.spyOn(globalThis, "fetch").mockImplementation(fetchStub);

		await expect(getLatestRelease({ channel: "beta" })).rejects.toThrow(
			"Failed to fetch release info for @musepi/pi-coding-agent",
		);
	});

	it("propagates non-404 registry failures without falling back to GitHub", async () => {
		const fetchStub = Object.assign(
			async () => new Response(null, { status: 500, statusText: "Internal Server Error" }),
			{ preconnect: globalThis.fetch.preconnect },
		);
		vi.spyOn(globalThis, "fetch").mockImplementation(fetchStub);

		await expect(getLatestRelease({ channel: "stable" })).rejects.toThrow(
			"Failed to fetch release info for @musepi/pi-coding-agent",
		);
	});
});

/**
 * The name the updater asks the release for. Windows ARM64 is the contract
 * that broke: `process.arch` reports `arm64` there while no
 * `musepi-windows-arm64.exe` is ever published, so every ARM Windows
 * self-update died with `has 0 assets named musepi-windows-arm64.exe`
 * (user: arm Windows 找不到可执行程序).
 */
describe("releaseBinaryName", () => {
	it("takes the published x64 asset on Windows ARM64", () => {
		expect(releaseBinaryName("win32", "arm64", false)).toBe("musepi-windows-x64.exe");
		expect(releaseBinaryName("win32", "x64", false)).toBe("musepi-windows-x64.exe");
	});

	it("names the published asset for every other supported target", () => {
		expect(releaseBinaryName("darwin", "arm64", false)).toBe("musepi-darwin-arm64");
		expect(releaseBinaryName("linux", "x64", false)).toBe("musepi-linux-x64");
		expect(releaseBinaryName("linux", "x64", true)).toBe("musepi-linux-musl-x64");
		expect(releaseBinaryName("linux", "arm64", true)).toBe("musepi-linux-musl-arm64");
	});

	it("rejects platforms and architectures the release does not serve", () => {
		expect(() => releaseBinaryName("freebsd" as NodeJS.Platform, "x64", false)).toThrow("Unsupported platform");
		expect(() => releaseBinaryName("linux", "ia32", false)).toThrow("Unsupported architecture");
	});
});

describe("pickNewerReleaseInfo", () => {
	const makeRelease = (version: string, dist: "npm" | "binary" = "binary"): ReleaseInfo => ({
		tag: `v${version}`,
		version,
		dist,
		packages: { pkg: "@musepi/pi-coding-agent", natives: "@musepi/pi-natives" },
	});

	it("picks stable 0.8.6 over stale beta 0.8.5-beta.5", () => {
		expect(pickNewerReleaseInfo([makeRelease("0.8.5-beta.5"), makeRelease("0.8.6")])?.version).toBe("0.8.6");
	});

	it("picks newer beta 0.8.7-beta.1 over stable 0.8.6", () => {
		expect(pickNewerReleaseInfo([makeRelease("0.8.6"), makeRelease("0.8.7-beta.1")])?.version).toBe("0.8.7-beta.1");
	});

	it("preserves the first (stable) candidate on exact tie and returns undefined when empty", () => {
		const stable = makeRelease("0.8.6", "npm");
		const duplicate = makeRelease("0.8.6", "binary");
		expect(pickNewerReleaseInfo([stable, duplicate])).toBe(stable);
		expect(pickNewerReleaseInfo([])).toBeUndefined();
	});
});

describe("GitHub rate-limit fallbacks", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("prefers env token and falls back silently to gh auth token", () => {
		expect(resolveGitHubToken({ envToken: "env-tok", hasGh: () => true, runGhAuthToken: () => "gh-tok" })).toBe(
			"env-tok",
		);
		expect(resolveGitHubToken({ envToken: "", hasGh: () => true, runGhAuthToken: () => "gh-tok\n" })).toBe("gh-tok");
		expect(
			resolveGitHubToken({
				envToken: "",
				hasGh: () => true,
				runGhAuthToken: () => {
					throw new Error("not logged in");
				},
			}),
		).toBeUndefined();
		expect(resolveGitHubToken({ envToken: "", hasGh: () => false })).toBeUndefined();
	});

	it("resolves stable latest version via HTML redirect when GitHub API returns 429", async () => {
		const fetchStub = Object.assign(
			async (input: FetchInput) => {
				const url = String(input);
				if (url === "https://registry.npmjs.org/@musepi/pi-coding-agent/latest") {
					return new Response(null, { status: 404 });
				}
				if (url === "https://api.github.com/repos/MuseLinn/MusePi/releases/latest") {
					return new Response(null, { status: 429, statusText: "Too Many Requests" });
				}
				if (url === "https://github.com/MuseLinn/MusePi/releases/latest") {
					return new Response(null, {
						status: 302,
						headers: { location: "https://github.com/MuseLinn/MusePi/releases/tag/v0.8.3" },
					});
				}
				throw new Error(`Unexpected URL: ${url}`);
			},
			{ preconnect: globalThis.fetch.preconnect },
		);
		vi.spyOn(globalThis, "fetch").mockImplementation(fetchStub);

		const release = await getLatestRelease({ channel: "stable" });
		expect(release).toMatchObject({ tag: "v0.8.3", version: "0.8.3", dist: "binary" });
	});

	it("falls back to SHA256SUMS.txt on 429 and refuses missing checksums", async () => {
		const hex = "a".repeat(64);
		expect(parseSha256SumForBinary(`${hex}  musepi-linux-x64\n`, "musepi-linux-x64")).toBe(`sha256:${hex}`);
		expect(parseSha256SumForBinary(`${hex}  other-file\n`, "musepi-linux-x64")).toBeUndefined();

		const fetchOk = async (input: FetchInput, init?: FetchInit) => {
			const url = String(input);
			if (url.includes("/api.github.com/")) return new Response(null, { status: 429 });
			if (url.endsWith("/SHA256SUMS.txt")) return new Response(`${hex}  musepi-linux-x64\n`, { status: 200 });
			if (init?.method === "HEAD" && url.endsWith("/musepi-linux-x64")) {
				return new Response(null, { status: 200, headers: { "content-length": "123456" } });
			}
			throw new Error(`Unexpected URL: ${url}`);
		};
		const asset = await getReleaseBinaryAsset("0.8.3", "musepi-linux-x64", fetchOk, "tok");
		expect(asset).toEqual({
			url: "https://github.com/MuseLinn/MusePi/releases/download/v0.8.3/musepi-linux-x64",
			size: 123456,
			digest: `sha256:${hex}`,
		});

		const fetchBadSum = async (input: FetchInput) => {
			const url = String(input);
			if (url.includes("/api.github.com/")) return new Response(null, { status: 429 });
			return new Response(`${"b".repeat(64)}  unrelated-binary\n`, { status: 200 });
		};
		await expect(getReleaseBinaryAsset("0.8.3", "musepi-linux-x64", fetchBadSum, "tok")).rejects.toThrow(
			/rate limit/i,
		);
	});
});
