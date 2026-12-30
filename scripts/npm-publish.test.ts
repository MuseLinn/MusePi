import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { $, Glob } from "bun";
import {
	familyForManifest,
	formatPlan,
	inspectPackedTarball,
	isVersionAlreadyPublished,
	npmPublishDistTag,
	packages,
	parseReleaseTag,
	planPublish,
	prepareNativeCorePackage,
	type RegistryProbe,
	validatePackedPlugin,
	verifyPublishedPlan,
} from "./npm-publish.ts";

const temporaryDirectories: string[] = [];

afterEach(async () => {
	await Promise.all(temporaryDirectories.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
});

async function tempPackageRoot(files: Record<string, unknown>): Promise<string> {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "omp-npm-publish-test-"));
	temporaryDirectories.push(root);
	for (const [relative, manifest] of Object.entries(files)) {
		await Bun.write(path.join(root, relative), JSON.stringify(manifest));
	}
	return root;
}

describe("release publish", () => {
	it("uses the packed manifest identity for an exact-version registry preflight", async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "omp-release-publish-test-"));
		temporaryDirectories.push(root);
		const packageDir = path.join(root, "package");
		await fs.mkdir(packageDir);
		await Bun.write(
			path.join(packageDir, "package.json"),
			JSON.stringify({ name: "@musepi/pi-test", version: "1.2.3" }),
		);
		const tarball = path.join(root, "test.tgz");
		// GNU tar needs --force-local for Windows drive paths; bsdtar (Windows) rejects it.
		const forceLocal = process.platform === "win32" ? [] : ["--force-local"];
		await $`tar ${forceLocal} -czf ${tarball} -C ${root} package`.quiet();

		await expect(inspectPackedTarball(tarball)).resolves.toEqual({
			name: "@musepi/pi-test",
			version: "1.2.3",
			path: tarball,
		});
	});

	it("recognizes npm's existing-version machine codes and registry-precheck prose", () => {
		expect(isVersionAlreadyPublished("npm error code E409\nnpm error Cannot publish over existing version")).toBe(
			true,
		);
		expect(isVersionAlreadyPublished("npm ERR! code E409")).toBe(true);
		expect(isVersionAlreadyPublished("npm error code EPUBLISHCONFLICT")).toBe(true);
		expect(isVersionAlreadyPublished("You cannot publish over the previously published versions: 1.2.3.")).toBe(true);
		expect(isVersionAlreadyPublished("cannot publish over the previously published version")).toBe(false);
	});

	it("keeps prereleases off the npm latest dist-tag", () => {
		expect(npmPublishDistTag("1.2.3")).toBe("latest");
		expect(npmPublishDistTag("1.2.4-beta.1")).toBe("beta");
		expect(npmPublishDistTag("1.2.4-rc.1")).toBe("latest");
	});

	it("ships every file required by the lazy desktop export in the native core", async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "omp-native-core-publish-test-"));
		temporaryDirectories.push(root);
		await Bun.write(
			path.join(root, "package.json"),
			JSON.stringify({
				name: "@musepi/pi-natives",
				version: "1.2.3",
				exports: {
					"./desktop": { types: "./native/desktop.d.ts", import: "./native/desktop.js" },
				},
			}),
		);

		const manifest = await prepareNativeCorePackage(root, false);
		expect(manifest.files).toEqual(expect.arrayContaining(["native/desktop.js", "native/desktop.d.ts"]));
	});
});

describe("release tag gate", () => {
	it("parses stable product and tui tags", () => {
		expect(parseReleaseTag("v0.8.2")).toEqual({ tag: "v0.8.2", familyId: "product", version: "0.8.2" });
		expect(parseReleaseTag("tui-v0.7.9")).toEqual({ tag: "tui-v0.7.9", familyId: "tui", version: "0.7.9" });
	});

	it("rejects pre-release and non-release tags", () => {
		expect(() => parseReleaseTag("v0.8.3-beta.1")).toThrow(/pre-release/);
		expect(() => parseReleaseTag("channel-beta")).toThrow(/not a release tag/);
		expect(() => parseReleaseTag("v0.8")).toThrow(/not a stable/);
	});

	it("maps manifest paths to the right version family", () => {
		expect(familyForManifest("packages/coding-agent/package.json")).toBe("product");
		expect(familyForManifest("packages/coding-agent/src/plugins/prompt/memory-musemem/package.json")).toBe("product");
		expect(familyForManifest("packages/tui/package.json")).toBe("tui");
		expect(familyForManifest("tools/metaharness/package.json")).toBe("tooling");
	});
});

describe("publish plan", () => {
	const absent: RegistryProbe = async () => "absent";
	const published: RegistryProbe = async () => "published";

	async function planOne(
		manifest: Record<string, unknown>,
		tag: string,
		probe: RegistryProbe,
		dir = "packages/demo",
	): Promise<Awaited<ReturnType<typeof planPublish>>> {
		const root = await tempPackageRoot({ [`${dir}/package.json`]: manifest });
		return planPublish({ root, tag, packages: [{ dir, kind: "typescript" }], probe });
	}

	it("plans a publish when the exact version is absent from the registry", async () => {
		const plan = await planOne({ name: "@musepi/demo", version: "1.2.3" }, "v1.2.3", absent);
		expect(plan.errors).toEqual([]);
		expect(plan.entries).toEqual([
			{
				dir: "packages/demo",
				name: "@musepi/demo",
				version: "1.2.3",
				kind: "typescript",
				family: "product",
				status: "publish",
			},
		]);
		expect(formatPlan(plan)).toContain("publish: @musepi/demo@1.2.3");
	});

	it("skips a version that is already published instead of re-publishing it", async () => {
		const plan = await planOne({ name: "@musepi/demo", version: "1.2.3" }, "v1.2.3", published);
		expect(plan.errors).toEqual([]);
		expect(plan.entries[0]?.status).toBe("skip-existing");
		expect(formatPlan(plan)).toContain("skip (already published): @musepi/demo@1.2.3");
	});

	it("skips private packages without probing the registry", async () => {
		let probes = 0;
		const plan = await planOne({ name: "musepi-private", version: "1.2.3", private: true }, "v1.2.3", async () => {
			probes++;
			return "absent";
		});
		expect(plan.errors).toEqual([]);
		expect(plan.entries[0]?.status).toBe("skip-private");
		expect(probes).toBe(0);
	});

	it("refuses a tag whose version disagrees with the package manifest", async () => {
		const plan = await planOne({ name: "@musepi/demo", version: "1.2.4" }, "v1.2.3", absent);
		expect(plan.errors).toHaveLength(1);
		expect(plan.errors[0]).toContain("package.json says 1.2.4 but tag v1.2.3 names 1.2.3");
		expect(plan.entries).toEqual([]);
	});

	it("ignores packages from another version family when unreferenced", async () => {
		const plan = await planOne({ name: "@musepi/pi-tui", version: "0.7.9" }, "v1.2.3", absent, "packages/tui");
		expect(plan.errors).toEqual([]);
		expect(plan.entries).toEqual([]);
	});

	it("includes cross-family workspace dependencies ahead of their consumer and skips ones already published", async () => {
		const root = await tempPackageRoot({
			"packages/tui/package.json": { name: "@musepi/pi-tui", version: "0.7.9" },
			"packages/coding-agent/package.json": {
				name: "@musepi/pi-coding-agent",
				version: "1.2.3",
				dependencies: { "@musepi/pi-tui": "catalog:" },
			},
		});
		const pkgList = [
			{ dir: "packages/tui", kind: "typescript" as const },
			{ dir: "packages/coding-agent", kind: "typescript" as const },
		];

		const missingPlan = await planPublish({ root, tag: "v1.2.3", packages: pkgList, probe: absent });
		expect(missingPlan.errors).toEqual([]);
		expect(
			missingPlan.entries.map(entry => ({ name: entry.name, version: entry.version, status: entry.status })),
		).toEqual([
			{ name: "@musepi/pi-tui", version: "0.7.9", status: "publish" },
			{ name: "@musepi/pi-coding-agent", version: "1.2.3", status: "publish" },
		]);

		const partialProbe: RegistryProbe = async (name, version) =>
			name === "@musepi/pi-tui" && version === "0.7.9" ? "published" : "absent";
		const partialPlan = await planPublish({ root, tag: "v1.2.3", packages: pkgList, probe: partialProbe });
		expect(partialPlan.errors).toEqual([]);
		expect(partialPlan.entries.map(entry => ({ name: entry.name, status: entry.status }))).toEqual([
			{ name: "@musepi/pi-tui", status: "skip-existing" },
			{ name: "@musepi/pi-coding-agent", status: "publish" },
		]);
	});

	it("refuses private or pre-release cross-family workspace dependencies", async () => {
		const pkgList = [
			{ dir: "packages/tui", kind: "typescript" as const },
			{ dir: "packages/coding-agent", kind: "typescript" as const },
		];
		const prereleaseRoot = await tempPackageRoot({
			"packages/tui/package.json": { name: "@musepi/pi-tui", version: "0.8.0-beta.1" },
			"packages/coding-agent/package.json": {
				name: "@musepi/pi-coding-agent",
				version: "1.2.3",
				dependencies: { "@musepi/pi-tui": "catalog:" },
			},
		});
		const prereleasePlan = await planPublish({
			root: prereleaseRoot,
			tag: "v1.2.3",
			packages: pkgList,
			probe: absent,
		});
		expect(prereleasePlan.errors).toHaveLength(1);
		expect(prereleasePlan.errors[0]).toContain("not a stable semver");

		const privateRoot = await tempPackageRoot({
			"packages/tui/package.json": { name: "@musepi/pi-tui", version: "0.7.9", private: true },
			"packages/coding-agent/package.json": {
				name: "@musepi/pi-coding-agent",
				version: "1.2.3",
				dependencies: { "@musepi/pi-tui": "catalog:" },
			},
		});
		const privatePlan = await planPublish({ root: privateRoot, tag: "v1.2.3", packages: pkgList, probe: absent });
		expect(privatePlan.errors).toHaveLength(1);
		expect(privatePlan.errors[0]).toContain("marked private");
	});

	it("verifies that every package including cross-family deps is present on npm", async () => {
		const root = await tempPackageRoot({
			"packages/tui/package.json": { name: "@musepi/pi-tui", version: "0.7.9" },
			"packages/coding-agent/package.json": {
				name: "@musepi/pi-coding-agent",
				version: "1.2.3",
				dependencies: { "@musepi/pi-tui": "catalog:" },
			},
		});
		const pkgList = [
			{ dir: "packages/tui", kind: "typescript" as const },
			{ dir: "packages/coding-agent", kind: "typescript" as const },
		];

		const okResult = await verifyPublishedPlan({ root, tag: "v1.2.3", packages: pkgList, probe: published });
		expect(okResult.ok).toBe(true);
		expect(okResult.missing).toEqual([]);

		const missingProbe: RegistryProbe = async name => (name === "@musepi/pi-coding-agent" ? "published" : "absent");
		const failResult = await verifyPublishedPlan({ root, tag: "v1.2.3", packages: pkgList, probe: missingProbe });
		expect(failResult.ok).toBe(false);
		expect(failResult.missing.map(entry => `${entry.name}@${entry.version}`)).toEqual(["@musepi/pi-tui@0.7.9"]);
	});

	it("re-probes only missing packages with capped progressive backoff during indexing lag", async () => {
		const root = await tempPackageRoot({
			"packages/tui/package.json": { name: "@musepi/pi-tui", version: "0.7.9" },
			"packages/coding-agent/package.json": {
				name: "@musepi/pi-coding-agent",
				version: "1.2.3",
				dependencies: { "@musepi/pi-tui": "catalog:" },
			},
		});
		const pkgList = [
			{ dir: "packages/tui", kind: "typescript" as const },
			{ dir: "packages/coding-agent", kind: "typescript" as const },
		];
		const probeCounts = new Map<string, number>();
		const waits: number[] = [];
		const retries: Array<{ attempt: number; attempts: number; remaining: string[]; waitMs: number }> = [];
		const flakyProbe: RegistryProbe = async name => {
			const count = (probeCounts.get(name) ?? 0) + 1;
			probeCounts.set(name, count);
			if (name === "@musepi/pi-tui") return "published";
			return count >= 3 ? "published" : "absent";
		};
		const result = await verifyPublishedPlan({
			root,
			tag: "v1.2.3",
			packages: pkgList,
			probe: flakyProbe,
			attempts: 4,
			delayMs: 10,
			maxDelayMs: 14,
			sleep: async ms => {
				waits.push(ms);
			},
			onRetry: info => {
				retries.push({
					attempt: info.attempt,
					attempts: info.attempts,
					remaining: info.remaining.map(entry => `${entry.name}@${entry.version}`),
					waitMs: info.waitMs,
				});
			},
		});
		expect(result.ok).toBe(true);
		expect(result.missing).toEqual([]);
		expect(result.plan.entries.every(entry => entry.status === "skip-existing")).toBe(true);
		expect(probeCounts.get("@musepi/pi-tui")).toBe(1);
		expect(probeCounts.get("@musepi/pi-coding-agent")).toBe(3);
		expect(waits).toEqual([10, 14]);
		expect(retries).toEqual([
			{ attempt: 1, attempts: 4, remaining: ["@musepi/pi-coding-agent@1.2.3"], waitMs: 10 },
			{ attempt: 2, attempts: 4, remaining: ["@musepi/pi-coding-agent@1.2.3"], waitMs: 14 },
		]);

		const alwaysMissingCounts = new Map<string, number>();
		const alwaysMissing: RegistryProbe = async name => {
			alwaysMissingCounts.set(name, (alwaysMissingCounts.get(name) ?? 0) + 1);
			return name === "@musepi/pi-tui" ? "published" : "absent";
		};
		const exhausted = await verifyPublishedPlan({
			root,
			tag: "v1.2.3",
			packages: pkgList,
			probe: alwaysMissing,
			attempts: 3,
			delayMs: 0,
		});
		expect(exhausted.ok).toBe(false);
		expect(exhausted.missing.map(entry => `${entry.name}@${entry.version}`)).toEqual([
			"@musepi/pi-coding-agent@1.2.3",
		]);
		expect(alwaysMissingCounts.get("@musepi/pi-tui")).toBe(1);
		expect(alwaysMissingCounts.get("@musepi/pi-coding-agent")).toBe(3);
	});

	it("excludes tests, node_modules, source maps, and tsbuildinfo from the coding-agent tarball", async () => {
		const repoRoot = path.join(import.meta.dir, "..");
		const manifest = (await Bun.file(path.join(repoRoot, "packages/coding-agent/package.json")).json()) as {
			files: string[];
		};
		const srcIdx = manifest.files.indexOf("src");
		expect(srcIdx).toBeGreaterThanOrEqual(0);
		const requiredExclusions = [
			"!src/**/*.test.ts",
			"!src/**/*.test.tsx",
			"!src/**/*.spec.ts",
			"!src/**/*.spec.tsx",
			"!src/**/__tests__/**",
			"!src/**/node_modules/**",
			"!src/**/*.tsbuildinfo",
			"!src/**/.tsbuildinfo",
			"!src/**/*.map",
		];
		for (const pattern of requiredExclusions) {
			expect(manifest.files.indexOf(pattern)).toBeGreaterThan(srcIdx);
		}
		const tsconfig = (await Bun.file(path.join(repoRoot, "packages/coding-agent/tsconfig.publish.json")).text())
			.replace(/^\s*\/\/.*$/gm, "")
			.trim();
		const parsedTsconfig = JSON.parse(tsconfig) as { compilerOptions?: { incremental?: boolean } };
		expect(parsedTsconfig.compilerOptions?.incremental).toBe(false);

		const fixtureRoot = await fs.mkdtemp(path.join(os.tmpdir(), "omp-coding-agent-pack-test-"));
		temporaryDirectories.push(fixtureRoot);
		const fixtureFiles: Record<string, string> = {
			"package.json": JSON.stringify({
				name: "@musepi/pack-fixture",
				version: "1.0.0",
				files: manifest.files.filter(entry => entry === "src" || entry.startsWith("!src/")),
			}),
			"src/index.ts": "export const ok = true;\n",
			"src/foo.test.ts": "export {};\n",
			"src/.tsbuildinfo": "{}",
			"src/plugins/demo/index.ts": "export default {};\n",
			"src/plugins/demo/package.json": "{}\n",
			"src/plugins/demo/foo.js.map": "{}",
			"src/plugins/demo/node_modules/.cache/tsbuildinfo": "{}",
		};
		for (const [rel, content] of Object.entries(fixtureFiles)) {
			const target = path.join(fixtureRoot, rel);
			await fs.mkdir(path.dirname(target), { recursive: true });
			await Bun.write(target, content);
		}
		const pack = Bun.spawnSync(["bun", "pm", "pack", "--dry-run"], {
			cwd: fixtureRoot,
			stdout: "pipe",
			stderr: "pipe",
		});
		expect(pack.exitCode).toBe(0);
		const output = `${pack.stdout.toString()}\n${pack.stderr.toString()}`;
		expect(output).toContain("src/index.ts");
		expect(output).toContain("src/plugins/demo/index.ts");
		expect(output).toContain("src/plugins/demo/package.json");
		expect(output).not.toContain("node_modules");
		expect(output).not.toContain("foo.test.ts");
		expect(output).not.toContain("foo.js.map");
		expect(output).not.toContain("tsbuildinfo");
	});

	it("plans no publish entries for a family without publishable packages", async () => {
		const root = await tempPackageRoot({
			"packages/demo/package.json": { name: "@musepi/demo", version: "1.2.3" },
		});
		const plan = await planPublish({
			root,
			tag: "v1.2.3",
			packages: [{ dir: "packages/demo", kind: "typescript" }],
			probe: absent,
		});
		const mobile = await planPublish({
			root,
			tag: "mobile-v1.2.3",
			packages: [{ dir: "packages/demo", kind: "typescript" }],
			probe: absent,
		});
		expect(plan.entries).toHaveLength(1);
		expect(mobile.entries).toEqual([]);
	});

	it("expands the native core into platform leaves published before it", async () => {
		const root = await tempPackageRoot({
			"packages/natives/package.json": { name: "@musepi/pi-natives", version: "1.2.3" },
		});
		const plan = await planPublish({
			root,
			tag: "v1.2.3",
			packages: [{ dir: "packages/natives", kind: "native" }],
			probe: absent,
		});
		const names = plan.entries.map(entry => entry.name);
		expect(names.slice(0, 4)).toEqual([
			"@musepi/pi-natives-linux-x64",
			"@musepi/pi-natives-linux-arm64",
			"@musepi/pi-natives-darwin-arm64",
			"@musepi/pi-natives-win32-x64",
		]);
		expect(names.at(-1)).toBe("@musepi/pi-natives");
	});
});

describe("publish package set", () => {
	it("lists every workspace dependency of a published package before it", async () => {
		const root = path.join(import.meta.dir, "..");
		const workspace = new Map<string, string>();
		for (const pattern of [
			"packages/*/package.json",
			"packages/client/*/package.json",
			"packages/coding-agent/src/plugins/*/*/package.json",
		]) {
			for await (const match of new Glob(pattern).scan(root)) {
				const manifestPath = path.join(root, match);
				const manifest = (await Bun.file(manifestPath).json()) as { name?: unknown };
				if (typeof manifest.name === "string") {
					workspace.set(manifest.name, path.dirname(match).replaceAll("\\", "/"));
				}
			}
		}
		const publishDirs = packages.map(pkg => pkg.dir);
		const indexOf = new Map(publishDirs.map((dir, index) => [dir, index]));
		expect(indexOf.has("packages/library")).toBe(true);
		for (const pkg of packages) {
			const manifest = (await Bun.file(path.join(root, pkg.dir, "package.json")).json()) as Record<string, unknown>;
			for (const field of ["dependencies", "peerDependencies", "optionalDependencies"] as const) {
				const deps = manifest[field];
				if (!deps || typeof deps !== "object" || Array.isArray(deps)) continue;
				for (const name of Object.keys(deps)) {
					const dependencyDir = workspace.get(name);
					if (!dependencyDir) continue;
					expect(
						indexOf.get(dependencyDir),
						`${pkg.dir} depends on ${dependencyDir}, which is missing from the npm publish list`,
					).toBeDefined();
					// The native core is listed late because its manifest is prepared and its
					// platform leaves are expanded immediately before it at publish time;
					// other workspace dependencies follow the listed order.
					if (dependencyDir === "packages/natives") continue;
					expect(indexOf.get(dependencyDir)!).toBeLessThan(indexOf.get(pkg.dir)!);
				}
			}
		}
	});
});

describe("plugin tarball validation", () => {
	async function packPluginFixture(manifest: Record<string, unknown>, files: Record<string, string>) {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "omp-plugin-pack-test-"));
		temporaryDirectories.push(root);
		await fs.mkdir(path.join(root, "package"), { recursive: true });
		await Bun.write(path.join(root, "package", "package.json"), JSON.stringify(manifest));
		for (const [relative, content] of Object.entries(files)) {
			const target = path.join(root, "package", relative);
			await fs.mkdir(path.dirname(target), { recursive: true });
			await Bun.write(target, content);
		}
		const tarball = path.join(root, "plugin.tgz");
		const forceLocal = process.platform === "win32" ? [] : ["--force-local"];
		await $`tar ${forceLocal} -czf ${tarball} -C ${root} package`.quiet();
		return tarball;
	}

	it("rejects private or unresolved packed plugins and accepts a shippable one", async () => {
		const files = { "index.ts": "export {}\n", "lib/index.js": "export {}\n" };
		const good = await packPluginFixture(
			{
				name: "musepi-demo",
				version: "1.2.3",
				main: "./lib/index.js",
				peerDependencies: { "@musepi/pi-coding-agent": "1.2.3" },
				musepi: { extensions: ["./index.ts"] },
			},
			files,
		);
		await expect(validatePackedPlugin(good)).resolves.toMatchObject({ name: "musepi-demo", version: "1.2.3" });

		const isPrivate = await packPluginFixture(
			{
				name: "musepi-demo",
				version: "1.2.3",
				private: true,
				main: "./lib/index.js",
				musepi: { extensions: ["./index.ts"] },
			},
			files,
		);
		await expect(validatePackedPlugin(isPrivate)).rejects.toThrow(/private/);

		const unresolved = await packPluginFixture(
			{
				name: "musepi-demo",
				version: "1.2.3",
				main: "./lib/index.js",
				peerDependencies: { "@musepi/pi-coding-agent": "workspace:*" },
				musepi: { extensions: ["./index.ts"] },
			},
			files,
		);
		await expect(validatePackedPlugin(unresolved)).rejects.toThrow(/unresolved peerDependencies/);

		const missingEntry = await packPluginFixture(
			{
				name: "musepi-demo",
				version: "1.2.3",
				main: "./lib/index.js",
				musepi: { extensions: ["./entry.ts"] },
			},
			files,
		);
		await expect(validatePackedPlugin(missingEntry)).rejects.toThrow(/missing declared entry/);
	});
});

describe("npm publish workflow", () => {
	it("gates publication on stable releases and manual dry runs", async () => {
		const workflowPath = path.join(import.meta.dir, "..", ".github", "workflows", "npm-publish.yml");
		const workflow = Bun.YAML.parse(await Bun.file(workflowPath).text()) as {
			on: {
				release?: { types?: string[] };
				workflow_dispatch?: {
					inputs?: { tag?: { required?: boolean }; dry_run?: { type?: string; default?: boolean } };
				};
			};
			jobs: Record<
				string,
				{
					needs?: string[];
					permissions?: Record<string, string>;
					env?: Record<string, string>;
					if?: string;
					steps?: Array<{ run?: string; uses?: string; env?: Record<string, string> }>;
				}
			>;
		};
		expect(workflow.on.release?.types).toEqual(["published"]);
		expect(workflow.on.workflow_dispatch?.inputs?.tag?.required).toBe(true);
		expect(workflow.on.workflow_dispatch?.inputs?.dry_run).toMatchObject({ type: "boolean", default: true });

		const validate = workflow.jobs.validate;
		expect(validate?.if).toContain("github.event.release.prerelease == false");
		expect(
			validate?.steps?.some(step => step.run?.includes("scripts/npm-publish.ts") && step.run.includes("--dry-run")),
		).toBe(true);

		const addons = workflow.jobs.native_addons;
		expect(addons?.needs).toEqual(["validate"]);
		expect(addons?.if).toContain("needs.validate.outputs.is_product == 'true'");

		const publish = workflow.jobs.publish;
		expect(publish?.permissions?.["id-token"]).toBe("write");
		expect(publish?.if).toContain("needs.validate.outputs.dry_run != 'true'");
		expect(publish?.steps?.some(step => step.run === 'bun scripts/npm-publish.ts --tag "$TAG"')).toBe(true);
		expect(publish?.steps?.some(step => step.run === 'bun scripts/npm-publish.ts --tag "$TAG" --verify')).toBe(true);
		const publishIdx =
			publish?.steps?.findIndex(step => step.run === 'bun scripts/npm-publish.ts --tag "$TAG"') ?? -1;
		const verifyIdx =
			publish?.steps?.findIndex(step => step.run === 'bun scripts/npm-publish.ts --tag "$TAG" --verify') ?? -1;
		expect(verifyIdx).toBeGreaterThan(publishIdx);
		expect(publish?.env?.NODE_AUTH_TOKEN).toBe("${{ secrets.NPM_TOKEN }}");
		expect(publish?.env?.NPM_TRUSTED_PUBLISHING).toBe("${{ vars.NPM_TRUSTED_PUBLISHING }}");
	});
});
