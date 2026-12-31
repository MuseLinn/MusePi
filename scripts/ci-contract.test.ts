import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const repoRoot = path.resolve(import.meta.dir, "..");

interface WorkflowStep {
	id?: string;
	uses?: string;
	run?: string;
	env?: Record<string, string>;
	with?: Record<string, unknown>;
}

interface WorkflowJob {
	needs?: string[];
	if?: string;
	outputs?: Record<string, string>;
	strategy?: { matrix?: unknown };
	"runs-on"?: string;
	"timeout-minutes"?: number;
	steps?: WorkflowStep[];
}

interface Workflow {
	on?: Record<string, { paths?: unknown }>;
	jobs?: Record<string, WorkflowJob>;
}

function readYaml(file: string): Workflow {
	return Bun.YAML.parse(fs.readFileSync(path.join(repoRoot, file), "utf8")) as Workflow;
}

function allSteps(document: unknown): WorkflowStep[] {
	if (!document || typeof document !== "object") return [];
	if (Array.isArray(document)) return document.flatMap(allSteps);
	const record = document as Record<string, unknown>;
	if (Array.isArray(record.steps)) return record.steps as WorkflowStep[];
	return Object.values(record).flatMap(allSteps);
}

describe("CI runtime and delivery contracts", () => {
	it("uses the root packageManager version for every setup-bun installation", () => {
		const files = fs
			.readdirSync(path.join(repoRoot, ".github"), { recursive: true, withFileTypes: true })
			.filter(entry => entry.isFile() && entry.name.endsWith(".yml"))
			.map(entry => path.relative(repoRoot, path.join(entry.parentPath, entry.name)).replaceAll(path.sep, "/"));
		const setupSteps = files.flatMap(file =>
			allSteps(readYaml(file))
				.filter(step => step.uses?.startsWith("oven-sh/setup-bun@"))
				.map(step => ({ file, step })),
		);
		expect(setupSteps.length).toBeGreaterThan(0);
		for (const { file, step } of setupSteps) {
			expect(step.uses, file).toBe("oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6");
			expect(step.with?.["bun-version-file"], file).toBe("package.json");
			expect(step.with?.["bun-version"], file).toBeUndefined();
		}
	});

	it("keeps workspace engine requirements and the type catalog on the root Bun version", () => {
		const root = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8")) as {
			packageManager?: string;
			workspaces?: { catalog?: Record<string, string> };
		};
		const version = /^bun@(\d+\.\d+\.\d+)$/.exec(root.packageManager ?? "")?.[1];
		expect(version).toBeDefined();
		expect(root.workspaces?.catalog?.["@types/bun"]).toBe(version);
		const globs = [
			"packages/*/package.json",
			"packages/client/*/package.json",
			"apps/*/package.json",
			"tools/*/package.json",
			"packages/coding-agent/src/plugins/*/*/package.json",
		];
		let withEngines = 0;
		for (const pattern of globs) {
			for (const rel of new Bun.Glob(pattern).scanSync({ cwd: repoRoot })) {
				const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, rel), "utf8")) as {
					engines?: { bun?: string };
				};
				if (manifest.engines?.bun === undefined) continue;
				withEngines += 1;
				expect(manifest.engines.bun, rel).toBe(`>=${version}`);
			}
		}
		expect(withEngines).toBeGreaterThanOrEqual(18);
	});

	it("pins checkout, cache, Java setup and Pages actions to releases with Node 24 support", () => {
		const expected = new Map([
			["actions/checkout", "df4cb1c069e1874edd31b4311f1884172cec0e10"],
			["actions/cache", "55cc8345863c7cc4c66a329aec7e433d2d1c52a9"],
			["actions/cache/save", "55cc8345863c7cc4c66a329aec7e433d2d1c52a9"],
			["actions/cache/restore", "55cc8345863c7cc4c66a329aec7e433d2d1c52a9"],
			["actions/setup-java", "b843ebf9b913146b38da2eaa7aeddf76074ae1ad"],
			["actions/configure-pages", "45bfe0192ca1faeb007ade9deae92b16b8254a0d"],
			["actions/upload-pages-artifact", "fc324d3547104276b827a68afc52ff2a11cc49c9"],
			["actions/deploy-pages", "368f82528645a54fb793d4d04e342629a3f51346"],
		]);
		const files = fs
			.readdirSync(path.join(repoRoot, ".github"), { recursive: true, withFileTypes: true })
			.filter(entry => entry.isFile() && entry.name.endsWith(".yml"))
			.map(entry => path.relative(repoRoot, path.join(entry.parentPath, entry.name)).replaceAll(path.sep, "/"));
		const steps = files.flatMap(file =>
			allSteps(readYaml(file))
				.filter(step => [...expected.keys()].some(action => step.uses?.startsWith(`${action}@`)))
				.map(step => ({ file, step })),
		);
		expect(steps.length).toBeGreaterThan(2);
		for (const { file, step } of steps) {
			const action = [...expected.keys()].find(name => step.uses?.startsWith(`${name}@`))!;
			expect(step.uses, file).toBe(`${action}@${expected.get(action)}`);
		}
	});

	it("keys Bun dependency caches by the resolved runtime and lockfile", () => {
		const files = fs
			.readdirSync(path.join(repoRoot, ".github"), { recursive: true, withFileTypes: true })
			.filter(entry => entry.isFile() && entry.name.endsWith(".yml"))
			.map(entry => path.relative(repoRoot, path.join(entry.parentPath, entry.name)).replaceAll(path.sep, "/"));
		const cacheSteps = files.flatMap(file =>
			allSteps(readYaml(file))
				.filter(step => typeof step.with?.key === "string" && step.with.key.startsWith("bun-"))
				.map(step => ({ file, key: step.with?.key as string })),
		);
		expect(cacheSteps.length).toBeGreaterThan(0);
		for (const { file, key } of cacheSteps) {
			expect(key, file).toContain("steps.bun.outputs.bun-version");
			expect(key, file).toContain("hashFiles('**/bun.lock')");
		}
		const bunInstall = fs.readFileSync(path.join(repoRoot, ".github/actions/bun-install/action.yml"), "utf8");
		expect(bunInstall).toContain("restore-keys:");
		expect(bunInstall).toContain("Fail extracting tarball");
		expect(bunInstall).toContain("retrying with a clean job-local cache");
		const nix = fs.readFileSync(path.join(repoRoot, ".github/workflows/nix.yml"), "utf8");
		expect(nix).toContain("cachix/install-nix-action@3dc140bfc76c49fbd4dd958429132e3746bcb086");
		const syncModels = fs.readFileSync(path.join(repoRoot, ".github/workflows/sync-models.yml"), "utf8");
		expect(syncModels).toContain("git fetch origin");
		expect(syncModels).toContain("--force-with-lease=");
	});

	it("pins hosted Ubuntu jobs to 22.04 and gives every job a timeout", () => {
		const files = fs
			.readdirSync(path.join(repoRoot, ".github/workflows"))
			.filter(name => name.endsWith(".yml"))
			.map(name => `.github/workflows/${name}`);
		for (const file of files) {
			const workflow = readYaml(file);
			for (const [jobId, job] of Object.entries(workflow.jobs ?? {})) {
				const runsOn = job["runs-on"] ?? "";
				expect(runsOn, `${file} ${jobId}`).not.toContain("ubuntu-latest");
				expect(job["timeout-minutes"], `${file} ${jobId}`).toBeGreaterThan(0);
			}
		}
	});

	it("keeps the hosted bazel cache warmer mirroring native_addons_x64", () => {
		// The warm workflow exists only to seed the disk-cache archive that the
		// hosted CI job restores; if its invocation set drifts, the archive stops
		// covering the required job and every PR pays for a cold rebuild.
		const ci = readYaml(".github/workflows/ci.yml");
		const warm = readYaml(".github/workflows/bazel-cache-warm.yml");
		const native = ci.jobs?.native_addons_x64;
		const warmJob = warm.jobs?.warm;
		expect(warmJob?.["runs-on"]).toBe(native?.["runs-on"]);
		expect(warmJob?.["timeout-minutes"]).toBeGreaterThan(0);
		const nativeSteps = native?.steps ?? [];
		const warmSteps = warmJob?.steps ?? [];
		const cacheScope = (steps: WorkflowStep[]) => steps.find(step => step.id === "cache")?.with?.scope;
		expect(cacheScope(nativeSteps)).toBe("linux");
		expect(cacheScope(warmSteps)).toBe("linux");
		const normalize = (script: string) =>
			script
				.split(/\r?\n/)
				.map(line => line.replace(/#.*$/, ""))
				.join("\n")
				.replace(/\\\r?\n\s*/g, " ")
				.replace(/\s+/g, " ")
				.trim();
		for (const name of [
			"Rust tests",
			"Clippy (workspace lint policy on opted-in crates)",
			"Clippy (default lints elsewhere)",
			"Clippy (manifest allows on ported pi-builtins)",
			"Rustfmt",
		]) {
			const nativeRun = nativeSteps.find(step => step.name === name)?.run;
			const warmRun = warmSteps.find(step => step.name === name)?.run;
			expect(nativeRun, name).toBeDefined();
			expect(warmRun, name).toBeDefined();
			expect(normalize(warmRun!), name).toContain(normalize(nativeRun!));
		}
		const nativeAddonRun = nativeSteps.find(step => step.name === "Build native addons (x64 gnu)")?.run ?? "";
		const warmAddonRun = warmSteps.find(step => step.name === "Build native addons")?.run ?? "";
		for (const target of ["natives-linux-x64-baseline", "natives-linux-x64-modern"]) {
			expect(nativeAddonRun).toContain(target);
			expect(warmAddonRun).toContain(target);
		}
		const pushPaths = (warm.on as { push?: { paths?: string[] } } | undefined)?.push?.paths ?? [];
		expect(pushPaths).toEqual(expect.arrayContaining(["crates/**", "bazel/**", "Cargo.lock", ".github/**"]));
		for (const tsOnly of ["packages/**", "apps/**", "tools/**", "scripts/**"]) {
			expect(pushPaths, tsOnly).not.toContain(tsOnly);
		}
	});

	it("routes release and packaging installs through the shared bun-install action", () => {
		// One owner for setup-bun + cache key + retry keeps the Bun 1.5 cache
		// entry and the corrupt-store retry identical across every consumer.
		const cases: Array<[string, string]> = [
			[".github/workflows/ci.yml", "release_binary"],
			[".github/workflows/ci.yml", "release_binary_darwin"],
			[".github/workflows/ci.yml", "release_github"],
			[".github/workflows/gui-release.yml", "package_desktop"],
			[".github/workflows/mobile-release.yml", "package_mobile"],
			[".github/workflows/sync-models.yml", "sync"],
		];
		for (const [file, jobName] of cases) {
			const steps = readYaml(file).jobs?.[jobName]?.steps ?? [];
			expect(
				steps.some(step => step.uses === "./.github/actions/bun-install"),
				`${file}:${jobName}`,
			).toBe(true);
			expect(
				steps.some(step => step.uses?.startsWith("oven-sh/setup-bun@")),
				`${file}:${jobName}`,
			).toBe(false);
			expect(
				steps.some(step => step.run?.includes("bun install")),
				`${file}:${jobName}`,
			).toBe(false);
		}
	});

	it("keeps the desktop suite in the GUI client bucket and out of the workspace bucket", () => {
		// Desktop suites moved out of the fast workspace bucket when the surfaces
		// split: desktop work must verify through the client bucket, which runs it
		// with the isolation it needs, and an engine-only change must not pay for
		// the desktop suite.
		const workspace = Bun.spawnSync(["bun", "scripts/ci-test-ts.ts", "workspace", "--dry-run"], {
			cwd: repoRoot,
			stdout: "pipe",
			stderr: "pipe",
		});
		expect(workspace.stderr.toString()).toBe("");
		expect(workspace.exitCode).toBe(0);
		expect(workspace.stdout.toString()).not.toContain("==> apps/desktop");

		const client = Bun.spawnSync(["bun", "scripts/ci-test-ts.ts", "client", "--dry-run"], {
			cwd: repoRoot,
			stdout: "pipe",
			stderr: "pipe",
		});
		expect(client.stderr.toString()).toBe("");
		expect(client.exitCode).toBe(0);
		expect(client.stdout.toString()).toContain("==> apps/desktop");
		expect(client.stdout.toString()).toContain("--isolate");
	});

	it("verifies the GUI client suite without the native or mobile path", () => {
		// Desktop work and mobile work must not drag each other's build in. The
		// client suite has its own bucket and its own job; a change that put it back
		// into the native/integration bucket would make every client-only run pay
		// for the addon fan-out, which is the coupling this split removes.
		const client = Bun.spawnSync(["bun", "scripts/ci-test-ts.ts", "client", "--dry-run"], {
			cwd: repoRoot,
			stdout: "pipe",
			stderr: "pipe",
		});
		expect(client.stderr.toString()).toBe("");
		expect(client.exitCode).toBe(0);
		expect(client.stdout.toString()).toContain("==> packages/client-core");

		const native = Bun.spawnSync(["bun", "scripts/ci-test-ts.ts", "native", "--dry-run"], {
			cwd: repoRoot,
			stdout: "pipe",
			stderr: "pipe",
		});
		expect(native.stdout.toString()).not.toContain("==> packages/client-core");

		const workflow = readYaml(".github/workflows/ci.yml");
		expect(workflow.jobs?.test_client?.needs).toEqual(["changes", "native_addons_x64"]);
		expect(workflow.jobs?.ci_required?.needs).toContain("test_client");
		expect(workflow.jobs?.release_gate?.needs).toContain("test_client");
	});

	it("releases the mobile shell from its own tag, not the desktop tag", () => {
		// A desktop tag used to rebuild and republish the APK. The surfaces share no
		// version contract, so the shell has its own tag, its own workflow and its
		// own version read from Android's build.gradle.
		const desktop = readYaml(".github/workflows/gui-release.yml");
		expect(Object.keys(desktop.jobs ?? {})).not.toContain("package_mobile");

		const mobile = readYaml(".github/workflows/mobile-release.yml");
		const triggers = mobile.on as unknown as { push?: { tags?: string[] } };
		expect(triggers.push?.tags).toEqual(["mobile-v*"]);
		expect(mobile.jobs?.publish?.if).toContain("refs/tags/mobile-v");
	});

	it("gates releases on the real Electron desktop smoke job", () => {
		const workflow = readYaml(".github/workflows/ci.yml");
		const smoke = workflow.jobs?.test_desktop_smoke;
		const steps = allSteps(smoke);
		expect(steps.some(step => step.run?.includes("bun run ci:test:desktop-smoke"))).toBe(true);
		const gate = workflow.jobs?.release_gate;
		expect(gate?.needs).toContain("test_desktop_smoke");
		expect(gate?.if).toContain("needs.test_desktop_smoke.result == 'success'");
	});

	it("does not publish CLI binaries when the release validation gate failed", () => {
		const workflow = readYaml(".github/workflows/ci.yml");
		const publish = workflow.jobs?.release_github;
		expect(publish?.needs).toContain("release_gate");
		expect(publish?.if).toContain("needs.release_gate.result == 'success'");
	});

	it("verifies BUN_BE_BUN=1 install and script execution in release binary smoke steps", () => {
		const workflow = readYaml(".github/workflows/ci.yml");
		for (const jobName of ["release_binary", "release_binary_darwin", "release_github_verify"]) {
			const smokeRuns = allSteps(workflow.jobs?.[jobName])
				.map(step => step.run ?? "")
				.filter(run => run.includes("--smoke-test"));
			expect(smokeRuns.length, jobName).toBeGreaterThan(0);
			for (const run of smokeRuns) {
				expect(run, jobName).toContain("BUN_BE_BUN=1");
				expect(run, jobName).toContain("install --help");
				expect(run, jobName).toContain("--no-orphans");
			}
		}
	});

	it("does not start a second CI run from the tag push that release.ts also emits", () => {
		const push = readYaml(".github/workflows/ci.yml").on?.push as { branches?: string[]; tags?: unknown };
		expect(push?.branches).toContain("main");
		expect(push?.tags).toBeUndefined();
	});

	it("dispatches CI for a tag pushed onto an already published commit", () => {
		const workflow = readYaml(".github/workflows/tui-release-recover.yml");
		const push = workflow.on?.push as { tags?: string[] };
		expect(push?.tags).toEqual(["v*"]);
		const steps = allSteps(workflow);
		const checkout = steps.find(step => step.uses?.startsWith("actions/checkout@"));
		expect(checkout?.with?.ref).toBe("${{ github.event.repository.default_branch }}");
		expect(checkout?.with?.["persist-credentials"]).toBe(false);
		const dispatch = steps.find(step => step.run?.includes("scripts/ci-tui-release-recover.ts"));
		expect(dispatch?.run).toBe("bun scripts/ci-tui-release-recover.ts");
		expect(dispatch?.run).not.toContain("${{");
		expect(dispatch?.env?.GITHUB_SHA).toBe("${{ github.sha }}");
		expect(dispatch?.env?.GITHUB_REF_NAME).toBe("${{ github.ref_name }}");
		expect(dispatch?.env?.RECOVER_BASE_REF).toBe("${{ github.event.repository.default_branch }}");
		expect(steps.some(step => step.uses?.startsWith("softprops/action-gh-release@"))).toBe(false);
		const metadata = allSteps(readYaml(".github/workflows/ci.yml").jobs?.release_metadata);
		expect(metadata.some(step => step.run?.includes("HEAD carries release tag"))).toBe(true);
	});

	it("reconciles the latest published release and recovers only a missing TUI bundle", () => {
		const raw = fs.readFileSync(path.join(repoRoot, ".github/workflows/release-reconcile.yml"), "utf8");
		expect(raw).toContain("schedule:");
		expect(raw).toContain("workflow_dispatch:");
		const workflow = readYaml(".github/workflows/release-reconcile.yml");
		const steps = allSteps(workflow.jobs?.reconcile);
		const verify = steps.find(step => step.run?.includes("scripts/release-verify.ts"));
		expect(verify?.run).toContain("--recover-tui");
		expect(verify?.run).not.toContain("${{");
		expect(verify?.env?.RECONCILE_TAG).toBe("${{ inputs.tag }}");
		expect(verify?.env?.GH_TOKEN).toBe("${{ github.token }}");
		const checkout = steps.find(step => step.uses?.startsWith("actions/checkout@"));
		expect(checkout?.with?.ref).toBe("${{ github.event.repository.default_branch }}");
		expect(checkout?.with?.["persist-credentials"]).toBe(false);
		expect(steps.some(step => step.uses?.startsWith("softprops/action-gh-release@"))).toBe(false);
	});

	it("adds TUI assets to an existing GitHub release without replacing its notes", () => {
		const steps = allSteps(readYaml(".github/workflows/ci.yml").jobs?.release_github);
		const create = steps.find(step => step.with?.body_path === "release-notes.md");
		const update = steps.find(
			step => step.uses?.startsWith("softprops/action-gh-release@") && step.with?.generate_release_notes === false,
		);
		expect(create?.with?.generate_release_notes).toBe(true);
		expect(update?.with?.body_path).toBeUndefined();
		expect(update?.if).toContain("exists == 'true'");
	});

	it("does not build or publish GUI assets before main CI succeeds for the tagged commit", () => {
		const workflow = readYaml(".github/workflows/gui-release.yml");
		const gateSteps = allSteps(workflow.jobs?.version_gate);
		expect(gateSteps.some(step => step.run?.includes("scripts/ci-require-workflow-success.ts CI"))).toBe(true);
		expect(workflow.jobs?.package_desktop?.needs).toContain("version_gate");
	});

	it("publishes immutable beta GUI releases and keeps the shared channel-beta prerelease updated", () => {
		const ciSteps = allSteps(readYaml(".github/workflows/ci.yml"));
		const ciRelease = ciSteps.find(step => step.uses?.startsWith("softprops/action-gh-release@"));
		expect(ciRelease?.with?.tag_name, ".github/workflows/ci.yml").toContain("channel-beta");
		expect(ciRelease?.with?.prerelease, ".github/workflows/ci.yml").toContain("-beta.");

		const guiSteps = allSteps(readYaml(".github/workflows/gui-release.yml").jobs?.publish);
		const immutable = guiSteps.find(
			step =>
				step.uses?.startsWith("softprops/action-gh-release@") && step.with?.tag_name === "${{ github.ref_name }}",
		);
		const channel = guiSteps.find(
			step => step.uses?.startsWith("softprops/action-gh-release@") && step.with?.tag_name === "channel-beta",
		);
		expect(immutable?.with?.prerelease).toContain("-beta.");
		expect(channel?.if).toContain("-beta.");
		expect(channel?.with?.prerelease).toBe(true);
	});

	it("keeps beta releases out of the stable Homebrew formula", () => {
		const publish = readYaml(".github/workflows/ci.yml").jobs?.release_brew;
		expect(publish?.if).toContain("!contains(needs.release_metadata.outputs.release-tag, '-beta.')");
	});

	it("verifies the published GUI manifest version after upload", () => {
		const steps = allSteps(readYaml(".github/workflows/gui-release.yml").jobs?.publish);
		const upload = steps.findIndex(step => step.uses?.startsWith("softprops/action-gh-release@"));
		const verify = steps.findIndex(step => step.run?.includes("gui-release-channel.ts verify-published"));
		expect(verify).toBeGreaterThan(upload);
	});

	it("never references matrix context inside job-level if expressions and resolves gui-release matrix dynamically", () => {
		const workflowDir = path.join(repoRoot, ".github/workflows");
		const entries = fs.readdirSync(workflowDir).filter(name => name.endsWith(".yml") || name.endsWith(".yaml"));
		for (const name of entries) {
			const wf = readYaml(`.github/workflows/${name}`);
			for (const [jobId, job] of Object.entries(wf.jobs ?? {})) {
				if (typeof job.if === "string") {
					expect(job.if, `${name}:${jobId}`).not.toMatch(/\bmatrix\./);
				}
			}
		}

		const gui = readYaml(".github/workflows/gui-release.yml");
		expect(gui.jobs?.version_gate?.outputs?.matrix).toBe("${{ steps.resolve_matrix.outputs.matrix }}");
		expect(gui.jobs?.package_desktop?.strategy?.matrix).toBe("${{ fromJson(needs.version_gate.outputs.matrix) }}");
	});

	it("stages matching Linux WSL daemon archives for Windows desktop releases without polluting publish glob", () => {
		const gui = readYaml(".github/workflows/gui-release.yml");
		const wslJob = gui.jobs?.wsl_daemon;
		expect(wslJob?.needs).toContain("version_gate");
		expect(wslJob?.if).toContain("needs_wsl");
		const wslSteps = allSteps(wslJob);
		expect(wslSteps.some(step => step.uses === "./.github/actions/bun-install")).toBe(true);
		expect(wslSteps.some(step => step.run?.includes("stage-wsl-daemon.ts"))).toBe(true);
		const upload = wslSteps.find(step => step.uses?.startsWith("actions/upload-artifact@"));
		expect(String(upload?.with?.name ?? "")).toContain("wsl-daemon-linux-");
		expect(String(upload?.with?.name ?? "")).not.toMatch(/^musepi-/);

		const pkgJob = gui.jobs?.package_desktop;
		expect(pkgJob?.needs).toEqual(expect.arrayContaining(["version_gate", "wsl_daemon"]));
		expect(String(pkgJob?.if ?? "")).toContain("needs.wsl_daemon.result == 'skipped'");
		const pkgSteps = allSteps(pkgJob);
		const download = pkgSteps.find(step => step.uses?.startsWith("actions/download-artifact@"));
		expect(String(download?.if ?? "")).toContain("matrix.builder == 'win'");
		expect(download?.with?.path).toBe("apps/desktop/vendor/wsl");
	});
});

describe("CI merge gate", () => {
	const workflow = readYaml(".github/workflows/ci.yml");
	const jobs = workflow.jobs ?? {};

	it("starts the workflow for every pull request so the required check always exists", () => {
		expect(workflow.on?.pull_request).toBeDefined();
		expect(workflow.on?.pull_request?.paths).toBeUndefined();
	});

	it("starts a push run for docs-only commits", () => {
		const paths = (workflow.on?.push?.paths ?? []) as string[];
		expect(paths).toContain("docs/**");
	});

	it("starts a push run for the root README pair the pairing gate reads", () => {
		// The classifier side is guarded by the README classify cases; this is the
		// half that decides whether a run starts at all, and losing one entry here
		// lets a stale pairing record ship with a green suite.
		const paths = (workflow.on?.push?.paths ?? []) as string[];
		expect(paths).toEqual(expect.arrayContaining(["README.md", "README.zh-CN.md", "README.i18n.yaml"]));
	});

	it("aggregates every blocking job into one always-run check", () => {
		const gate = jobs.ci_required;
		expect(gate).toBeDefined();
		expect(gate?.if).toContain("always()");
		const needs = new Set(gate?.needs ?? []);
		const excluded = new Set([
			"changes",
			"ci_required",
			"release_metadata",
			"release_gate",
			"release_binary",
			"release_binary_darwin",
			"release_github",
			"release_github_verify",
			"release_brew",
			"native_addons_arm64",
			"native_addons_musl_arm64",
			"native_addons_musl",
			"native_addons_win",
		]);
		for (const job of Object.keys(jobs)) {
			if (excluded.has(job)) continue;
			expect(needs.has(job), `${job} must feed CI required`).toBe(true);
		}
		for (const job of needs) {
			expect(job.startsWith("release_"), `${job} must not gate merges`).toBe(false);
		}
	});

	it("gates every heavy job on a surface the changes detector reports", () => {
		const alwaysRuns = new Set(["changes", "ci_required", "check", "check_lint", "docs_spec"]);
		const surfaces = ["engine", "gui", "desktop_pet", "mobile", "tui", "native", "rust", "code"];
		for (const [name, job] of Object.entries(jobs)) {
			if (alwaysRuns.has(name) || name.startsWith("release_")) continue;
			const condition = job.if ?? "";
			expect(
				surfaces.some(surface => condition.includes(`needs.changes.outputs.${surface}`)),
				`${name} must wait for a change surface`,
			).toBe(true);
			expect(job.needs, `${name} must depend on changes`).toContain("changes");
		}
	});

	it("accepts a skipped heavy job only when its own surface did not change", () => {
		const python = requiredChecksInterpreter();
		expect(python).toBeDefined();
		const result = (value: string, outputs: Record<string, string> = {}) => ({ result: value, outputs });
		const run = (needs: Record<string, unknown>) =>
			Bun.spawnSync([python!, ".github/scripts/required_checks.py"], {
				cwd: repoRoot,
				env: { ...process.env, NEEDS: JSON.stringify(needs) },
				stdout: "pipe",
				stderr: "pipe",
			}).exitCode;

		// A docs-only run has no surface and every heavy job is legitimately out.
		expect(
			run({
				changes: result("success", {
					code: "false",
					engine: "false",
					gui: "false",
					mobile: "false",
					tui: "false",
					native: "false",
					rust: "false",
				}),
				check: result("success"),
				native_addons_x64: result("skipped"),
				test_workspace: result("skipped"),
			}),
		).toBe(0);

		// Everything it needs succeeded.
		expect(
			run({
				changes: result("success", {
					code: "true",
					engine: "true",
					gui: "true",
					mobile: "true",
					tui: "true",
					native: "true",
					rust: "true",
				}),
				check: result("success"),
				native_addons_x64: result("success"),
				test_workspace: result("success"),
			}),
		).toBe(0);

		// A mobile-only change leaves the engine suite legitimately skipped.
		expect(
			run({
				changes: result("success", {
					code: "true",
					engine: "false",
					gui: "false",
					mobile: "true",
					tui: "false",
					native: "false",
					rust: "false",
				}),
				check: result("success"),
				test_workspace: result("skipped"),
				test_client: result("skipped"),
			}),
		).toBe(0);

		// The same skip is a failure once the engine surface changed: a test job
		// that never ran cannot stand in for one that passed.
		expect(
			run({
				changes: result("success", {
					code: "true",
					engine: "true",
					gui: "false",
					mobile: "false",
					tui: "false",
					native: "false",
					rust: "false",
				}),
				check: result("success"),
				test_workspace: result("skipped"),
			}),
		).toBe(1);

		// `check` always runs, so skipping it is never acceptable.
		expect(
			run({
				changes: result("success", { code: "false" }),
				check: result("skipped"),
			}),
		).toBe(1);

		expect(run({ changes: result("failure"), check: result("success") })).toBe(1);
	});
});

function requiredChecksInterpreter(): string | undefined {
	for (const candidate of [process.env.PYTHON, "python3", "python"]) {
		if (!candidate) continue;
		const probe = Bun.spawnSync([candidate, "--version"], { stdout: "pipe", stderr: "pipe" });
		if (probe.exitCode === 0) return candidate;
	}
	return undefined;
}

function resolveClassifierBash(gitPath: string | null): string | null {
	if (process.platform === "win32" && gitPath) {
		const gitRoot = path.dirname(path.dirname(gitPath));
		for (const candidate of [path.join(gitRoot, "bin", "bash.exe"), path.join(gitRoot, "usr", "bin", "bash.exe")]) {
			if (fs.existsSync(candidate)) return candidate;
		}
	}
	return Bun.which("bash");
}

describe("changes classifier", () => {
	// The step's own script, run against throwaway repositories. The step must
	// not re-parse the workflow to learn what "code" means: it refuses the
	// matrix only when every changed path is documentation.
	const git = Bun.which("git");
	const bash = resolveClassifierBash(git);
	const diffStep = readYaml(".github/workflows/ci.yml").jobs?.changes?.steps?.find(step => step.id === "diff");
	const script = diffStep?.run ?? "";
	// Host git config can enable fsmonitor or commit signing. Those daemons
	// outlive `git init` in the throwaway repo and stall the next spawn until
	// the 5s test timeout kills it (`exitCode` null).
	const isolatedGitEnv = {
		...process.env,
		GIT_CONFIG_COUNT: "2",
		GIT_CONFIG_KEY_0: "core.fsmonitor",
		GIT_CONFIG_VALUE_0: "false",
		GIT_CONFIG_KEY_1: "commit.gpgsign",
		GIT_CONFIG_VALUE_1: "false",
	};

	function gitIn(cwd: string, ...args: string[]): string {
		const result = Bun.spawnSync([git!, ...args], { cwd, env: isolatedGitEnv, stdout: "pipe", stderr: "pipe" });
		// Windows git reports line-ending normalization as `warning:` lines on a
		// successful command; a real failure is never just a warning.
		const errors = result.stderr
			.toString()
			.split("\n")
			.filter(line => line.trim() !== "" && !line.startsWith("warning:"));
		expect(errors, `git ${args.join(" ")}`).toEqual([]);
		expect(result.exitCode).toBe(0);
		return result.stdout.toString().trim();
	}

	/** A clone with an `origin`, so the step's `git fetch origin <sha>` works. */
	function fixture(files: Record<string, string>): string {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-ci-contract-"));
		const origin = path.join(root, "origin.git");
		const work = path.join(root, "work");
		gitIn(root, "init", "--quiet", "--bare", origin);
		gitIn(root, "init", "--quiet", "--initial-branch=main", work);
		gitIn(work, "config", "user.email", "ci-contract@example.invalid");
		gitIn(work, "config", "user.name", "CI contract");
		fs.mkdirSync(path.join(work, ".github/workflows"), { recursive: true });
		fs.copyFileSync(path.join(repoRoot, ".github/workflows/ci.yml"), path.join(work, ".github/workflows/ci.yml"));
		// The step classifies paths through this script, so the fixture needs it.
		fs.mkdirSync(path.join(work, "scripts"), { recursive: true });
		fs.copyFileSync(
			path.join(repoRoot, "scripts", "ci-change-surfaces.ts"),
			path.join(work, "scripts", "ci-change-surfaces.ts"),
		);
		for (const [file, content] of Object.entries(files)) {
			fs.mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
			fs.writeFileSync(path.join(work, file), content);
		}
		gitIn(work, "add", "-A");
		gitIn(work, "commit", "--quiet", "-m", "base");
		gitIn(work, "remote", "add", "origin", origin);
		gitIn(work, "push", "--quiet", "--set-upstream", "origin", "main");
		return work;
	}

	/** Run the step as the runner does, returning `code`, the raw output and the written GITHUB_OUTPUT. */
	function runStep(
		work: string,
		baseSha: string,
		shell: string = bash!,
		extraEnv: Record<string, string> = {},
	): { code: string; log: string; written: string } {
		const output = path.join(path.dirname(work), "github-output");
		fs.writeFileSync(output, "");
		// A Windows checkout can leave CRLF line endings in the YAML block
		// scalar; bash would read backslash-CRLF continuations as escaped
		// carriage returns. Execute from a normalized LF script file rather than
		// `-c` so Windows CreateProcessW never mangles multiline backticked text.
		const scriptPath = path.join(path.dirname(work), "diff-step.sh");
		fs.writeFileSync(scriptPath, script.replaceAll("\r\n", "\n"), "utf8");
		const result = Bun.spawnSync([shell, scriptPath], {
			cwd: work,
			env: { ...isolatedGitEnv, GITHUB_OUTPUT: output, BASE_SHA: baseSha, IS_RELEASE: "false", ...extraEnv },
			stdout: "pipe",
			stderr: "pipe",
		});
		// git writes fetch progress and tolerated ref errors (the unreachable base
		// case) to stderr; only the step's own `::error::` annotations matter.
		expect(result.stderr.toString()).not.toContain("::error::");
		expect(result.exitCode, result.stderr.toString()).toBe(0);
		const written = fs.readFileSync(output, "utf8");
		const match = /^code=(true|false)$/m.exec(written);
		expect(match, written).toBeDefined();
		return { code: match![1]!, log: `${result.stdout.toString()}${result.stderr.toString()}`, written };
	}

	function commit(work: string, mutate: () => void): string {
		mutate();
		gitIn(work, "add", "-A");
		gitIn(work, "commit", "--quiet", "-m", "change");
		gitIn(work, "push", "--quiet", "origin", "main");
		return gitIn(work, "rev-parse", "HEAD~1");
	}

	function classify(work: string, changes: Record<string, string>, baseSha?: string): string {
		const before = commit(work, () => {
			for (const [file, content] of Object.entries(changes)) {
				fs.mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
				fs.writeFileSync(path.join(work, file), content);
			}
		});
		return runStep(work, baseSha ?? before).code;
	}

	const BASE_FILES = {
		"packages/x/entry.ts": "export {};\n",
		"docs/guide.md": "# guide\n",
		"patches/a.patch": "patch\n",
		"bazel/defs.bzl": "# defs\n",
		"README.md": "# MusePi\n",
		"README.zh-CN.md": "# MusePi\n",
		"README.i18n.yaml": "stem: README\n",
	};

	it("exists as a script the contract test can run", () => {
		expect(script).toContain("git diff --name-only");
		expect(diffStep?.env?.BASE_SHA).toContain("github.event.before");
	});

	it("installs bun before the changes job classifies paths", () => {
		const steps = readYaml(".github/workflows/ci.yml").jobs?.changes?.steps ?? [];
		const bunIdx = steps.findIndex(step => step.uses?.startsWith("oven-sh/setup-bun@"));
		const diffIdx = steps.findIndex(step => step.id === "diff");
		expect(bunIdx).toBeGreaterThanOrEqual(0);
		expect(diffIdx).toBeGreaterThan(bunIdx);
		expect(script).toContain("bun scripts/ci-change-surfaces.ts");
	});

	it("classifies a docs-only push as no code change", () => {
		if (!bash || !git) return;
		const work = fixture(BASE_FILES);
		expect(classify(work, { "docs/guide.md": "# guide\n\nmore\n" })).toBe("false");
	});

	it("runs every surface on a release run even when the pushed range is docs-only", () => {
		if (!bash || !git) return;
		// The v0.8.2 regression: a tag pointed at a commit whose last push only
		// touched docs/generated files; narrowing skipped the native addons, the
		// release gate and the TUI asset upload. A run that publishes must never
		// be narrowed.
		const work = fixture(BASE_FILES);
		const before = commit(work, () => {
			fs.writeFileSync(path.join(work, "docs/guide.md"), "# guide\n\nrelease only\n");
		});
		const output = path.join(path.dirname(work), "github-output");
		const result = Bun.spawnSync([bash!, "-c", script.replaceAll("\r\n", "\n")], {
			cwd: work,
			env: { ...process.env, GITHUB_OUTPUT: output, BASE_SHA: before, IS_RELEASE: "true" },
			stdout: "pipe",
			stderr: "pipe",
		});
		expect(result.exitCode).toBe(0);
		const written = fs.readFileSync(output, "utf8");
		for (const surface of ["code", "engine", "gui", "mobile", "tui", "native", "rust", "tla"]) {
			expect(written, surface).toContain(`${surface}=true`);
		}
		expect(result.stdout.toString()).toContain("release run: running every surface");
	});

	it("skips Java/TLA unless tla changed, caches prebuilt x64 addons, and scopes nix/pages triggers", () => {
		const ci = readYaml(".github/workflows/ci.yml");
		const docsSpec = ci.jobs?.docs_spec;
		expect(docsSpec?.needs).toContain("changes");
		const docsSteps = docsSpec?.steps ?? [];
		expect(docsSteps.some(step => step.uses === "./.github/actions/bun-install")).toBe(false);
		expect(docsSteps.some(step => step.uses?.startsWith("oven-sh/setup-bun@"))).toBe(true);
		const tlaStep = docsSteps.find(step => step.run === "bun run test:tla");
		expect(tlaStep).toBeDefined();
		expect((tlaStep as { if?: string }).if).toBe("needs.changes.outputs.tla == 'true'");

		const nativeSteps = ci.jobs?.native_addons_x64?.steps ?? [];
		const prebuiltRestore = nativeSteps.find(
			step => step.id === "prebuilt" && step.uses?.startsWith("actions/cache/restore@"),
		) as { with?: { path?: string } } | undefined;
		const prebuiltSave = nativeSteps.find(step => step.uses?.startsWith("actions/cache/save@")) as
			{ with?: { path?: string } } | undefined;
		const uploadStep = nativeSteps.find(step => step.uses?.startsWith("actions/upload-artifact@")) as
			{ with?: { path?: string } } | undefined;
		expect(prebuiltRestore).toBeDefined();
		expect(prebuiltSave).toBeDefined();
		expect(uploadStep).toBeDefined();
		expect(prebuiltRestore?.with?.path).toContain("ci-prebuilt-x64/");
		expect(prebuiltRestore?.with?.path).not.toContain(".ci-prebuilt-x64");
		expect(prebuiltRestore?.with?.path).not.toContain("bazel-bin/");
		expect(prebuiltSave?.with?.path).toContain("ci-prebuilt-x64/");
		expect(prebuiltSave?.with?.path).not.toContain(".ci-prebuilt-x64");
		expect(prebuiltSave?.with?.path).not.toContain("bazel-bin/");
		expect(uploadStep?.with?.path).toContain("ci-prebuilt-x64/");
		expect(uploadStep?.with?.path?.startsWith(".")).toBe(false);
		expect(nativeSteps.some(step => step.id === "prebuilt_ok")).toBe(true);

		const nix = readYaml(".github/workflows/nix.yml");
		for (const trigger of ["push", "pull_request"] as const) {
			const paths = (nix.on?.[trigger]?.paths ?? []) as string[];
			expect(paths).toContain("packages/coding-agent/package.json");
			for (const broad of ["packages/**", "apps/**", "tools/**", "crates/**", "scripts/**", "docs/**"]) {
				expect(paths, `${trigger}:${broad}`).not.toContain(broad);
			}
		}

		const pages = readYaml(".github/workflows/pages.yml");
		const pagesPaths = (pages.on?.push?.paths ?? []) as string[];
		expect(pagesPaths).toEqual(expect.arrayContaining(["web/**", "docs/**", "README.md"]));
	});

	it("takes the release decision from release_metadata instead of re-detecting tags", () => {
		const workflow = readYaml(".github/workflows/ci.yml");
		expect(workflow.jobs?.changes?.needs).toEqual(["release_metadata"]);
		expect(diffStep?.env?.IS_RELEASE).toBe("${{ needs.release_metadata.outputs.is-release }}");
	});

	it("classifies every non-docs family as a code change", () => {
		if (!bash || !git) return;
		// One worktree, one push per family: each push diffs its own range, which
		// is what the runner sees. Covers the families a re-parsed trigger list
		// could silently drop, including `patches/**` and an inline-commented entry.
		const work = fixture(BASE_FILES);
		for (const [file, content] of [
			["packages/x/entry.ts", "export const x = 1;\n"],
			["patches/a.patch", "patch 2\n"],
			["bazel/defs.bzl", "# defs 2\n"],
			["scripts/tool.ts", "export {};\n"],
			[".github/workflows/nix.yml", "# edited\n"],
			["package.json", "{}\n"],
			["Cargo.toml", "[workspace]\n"],
		] as const) {
			expect(classify(work, { [file]: content }), file).toBe("true");
		}
	}, 60000);

	it("classifies a mixed push as a code change", () => {
		if (!bash || !git) return;
		const work = fixture(BASE_FILES);
		expect(classify(work, { "docs/guide.md": "# guide\n\nmixed\n", "package.json": "{}\n" })).toBe("true");
	});

	it("runs the matrix when the range holds no paths at all", () => {
		if (!bash || !git) return;
		// An empty diff would vacuously satisfy "every path is docs"; the step
		// must treat a bogus base that resolves but matches nothing as code.
		const work = fixture(BASE_FILES);
		const base = commit(work, () => fs.writeFileSync(path.join(work, "docs/guide.md"), "# guide\n\nbase\n"));
		expect(runStep(work, base).code).toBe("false");
		expect(runStep(work, gitIn(work, "rev-parse", "HEAD")).code).toBe("true");
	});

	it("treats a file moved out of code and into docs as a code change", () => {
		if (!bash || !git) return;
		const work = fixture(BASE_FILES);
		const before = commit(work, () => {
			fs.mkdirSync(path.join(work, "docs"), { recursive: true });
			fs.renameSync(path.join(work, "packages/x/entry.ts"), path.join(work, "docs/entry.md"));
		});
		// With rename detection git reports only `docs/entry.md`, which would read
		// as documentation-only; the step must still see the removal.
		expect(runStep(work, before).code).toBe("true");
	});

	it("classifies a README-only push as no code change", () => {
		if (!bash || !git) return;
		// The root README pair is inside the strict pairing gate, so a commit that
		// only re-records the pair is the `477f6c9c` shape one path over.
		const work = fixture(BASE_FILES);
		expect(classify(work, { "README.md": "# MusePi\n\nnew line\n" })).toBe("false");
		expect(classify(work, { "README.i18n.yaml": "stem: README\nrecorded: 2\n" })).toBe("false");
	});

	it("classifies a mixed README and code push as a code change", () => {
		if (!bash || !git) return;
		const work = fixture(BASE_FILES);
		expect(
			classify(work, { "README.md": "# MusePi\n\nmixed\n", "packages/x/entry.ts": "export const y = 1;\n" }),
		).toBe("true");
	});

	it("keeps every other root file out of the documentation set", () => {
		if (!bash || !git) return;
		// `README.md` is allowlisted by name, not by a root-wide rule.
		const work = fixture(BASE_FILES);
		expect(classify(work, { "CONTRIBUTING.md": "# Contributing\n" })).toBe("true");
		expect(classify(work, { LICENSE: "license\n" })).toBe("true");
	});

	it("runs the matrix when the pre-push tip cannot be compared", () => {
		if (!bash || !git) return;
		const work = fixture(BASE_FILES);
		const zeros = "0".repeat(40);
		expect(classify(work, { "docs/guide.md": "# guide\n\nnew branch\n" }, zeros)).toBe("true");
		expect(classify(work, { "docs/guide.md": "# guide\n\nmissing base\n" }, "f".repeat(40))).toBe("true");
	});

	it("does not re-parse the workflow trigger to decide what code is", () => {
		if (!bash || !git) return;
		// A commented trigger entry is legal YAML that a line-regex parse mangles.
		const work = fixture(BASE_FILES);
		const ciPath = path.join(work, ".github/workflows/ci.yml");
		const original = fs.readFileSync(ciPath, "utf8");
		fs.writeFileSync(ciPath, original.replace('         - "patches/**"', '         - "patches/**" # root deps'));
		gitIn(work, "commit", "--quiet", "-am", "comment the trigger entry");
		gitIn(work, "push", "--quiet", "origin", "main");
		// `:33` is `- "README.md"`: a trigger re-parse that needs an exact-string
		// match would drop this family and classify the push as documentation,
		// while the real rule ignores the trigger list entirely.
		const markdown = original.replace('         - "README.md"', "         - 'README.md'  # quoting variant");
		fs.writeFileSync(ciPath, markdown);
		gitIn(work, "commit", "--quiet", "-am", "quote the trigger entry");
		gitIn(work, "push", "--quiet", "origin", "main");
		expect(classify(work, { "packages/x/entry.ts": "export const quoted = 1;\n" })).toBe("true");
		expect(classify(work, { "README.md": "# MusePi\n\nstill docs\n" })).toBe("false");
		expect(script).not.toContain("awk");
		expect(script).not.toContain("mapfile");
		expect(script).not.toContain("in_push");
	});

	it.skipIf(process.platform === "win32")("classifies a Chinese-named docs file as no code change", () => {
		if (!bash || !git) return;
		// git quotes non-ASCII paths unless asked not to; a quoted
		// `"docs/\345..."` does not start with `docs/` and would run the matrix.
		const work = fixture(BASE_FILES);
		expect(classify(work, { "docs/发布说明.md": "# 发布说明\n" })).toBe("false");
	});

	it.skipIf(process.platform === "win32")("classifies correctly under a bash older than 4", () => {
		if (!bash || !git) return;
		// The runner's bash is 5.x, but a contributor's macOS bash is 3.2, so the
		// step must not need mapfile/associative arrays/`${x,,}` to be runnable.
		expect(script).not.toMatch(/\b(mapfile|readarray|declare\s+-A)\b/);
		expect(script).not.toMatch(/\$\{[A-Za-z_][A-Za-z0-9_]*(,,|\^\^)\}/);
		const oldest = ["/bin/bash", "/usr/bin/bash", "/usr/local/bin/bash"]
			.filter(candidate => fs.existsSync(candidate))
			.map(candidate => {
				const version = Bun.spawnSync([candidate, "--version"], { stdout: "pipe" }).stdout.toString();
				return { candidate, major: Number(/version (\d+)\./.exec(version)?.[1]) };
			})
			.find(({ major }) => Number.isFinite(major) && major < 4);
		if (!oldest) {
			// Ubuntu runners have no bash 3.2, so this cannot execute there. Name
			// the reason instead of passing quietly: everything else above still
			// holds, but nothing here has run the step under an old bash.
			console.warn("SKIPPED bash<4 execution: no bash older than 4 on this host (ubuntu runners have none)");
			return;
		}
		const work = fixture(BASE_FILES);
		const before = commit(work, () => fs.writeFileSync(path.join(work, "docs/guide.md"), "# guide\n\nold bash\n"));
		expect(runStep(work, before, oldest.candidate).code).toBe("false");
		expect(runStep(work, gitIn(work, "rev-parse", "HEAD"), oldest.candidate).code).toBe("true");
	});
});

describe("CI contract coverage", () => {
	it("runs the CI contract test inside the required check", () => {
		const steps = allSteps(readYaml(".github/workflows/ci.yml").jobs?.check);
		expect(steps.some(step => step.run?.includes("scripts/ci-contract.test.ts"))).toBe(true);
	});

	it("uses LLVM lld on Linux Bazel runners, scopes PR cache fallback, and batches x64 addon builds", () => {
		const action = Bun.YAML.parse(
			fs.readFileSync(path.join(repoRoot, ".github/actions/bazel-cache/action.yml"), "utf8"),
		) as { runs?: { steps?: Array<WorkflowStep & { name?: string; if?: string }> } };
		const actionSteps = action.runs?.steps ?? [];

		const lldStep = actionSteps.find(step => step.name === "Ensure LLVM lld linker on Linux");
		expect(lldStep?.if).toBe("runner.os == 'Linux'");
		expect(lldStep?.run).toContain("command -v ld.lld");
		expect(lldStep?.run).toContain("apt-get install -y --no-install-recommends lld");

		const backendStep = actionSteps.find(step => step.id === "backend");
		expect(backendStep?.env?.CONFIG_HASH).toContain("'.github/actions/bazel-cache/action.yml'");
		expect(backendStep?.env?.EVENT_NAME).toBe("${{ github.event_name }}");
		expect(backendStep?.env?.ALLOW_SCOPE_FALLBACK).toBe("${{ inputs.allow-scope-fallback }}");
		expect(backendStep?.run).toContain("bazel-disk-v3-");
		expect(backendStep?.run).toContain(
			'if [ "$EVENT_NAME" = "pull_request" ] || [ "$ALLOW_SCOPE_FALLBACK" = "true" ]; then',
		);
		expect(backendStep?.run).toContain('echo "$scope_prefix"');

		const bazelNativesAction = Bun.YAML.parse(
			fs.readFileSync(path.join(repoRoot, ".github/actions/bazel-natives/action.yml"), "utf8"),
		) as { runs?: { steps?: Array<WorkflowStep & { name?: string; if?: string }> } };
		const bazelNativesSteps = bazelNativesAction.runs?.steps ?? [];
		const diskPopulated = bazelNativesSteps.find(step => step.id === "disk-populated");
		const saveDisk = bazelNativesSteps.find(step => step.name === "Save bazel disk cache");
		expect(diskPopulated?.run).toContain("omp-bazel-disk");
		expect(saveDisk?.if).toBe("steps.disk-populated.outputs.populated == 'true'");

		const restoreStep = actionSteps.find(step => step.id === "restore");
		expect(restoreStep?.with?.["restore-keys"]).toBe("${{ steps.backend.outputs.restore-keys }}");

		const ciWorkflow = readYaml(".github/workflows/ci.yml");
		const nativeSteps = ciWorkflow.jobs?.native_addons_x64?.steps ?? [];
		expect(nativeSteps.find(step => step.id === "cache")?.with?.["allow-scope-fallback"]).toBe("true");
		expect(ciWorkflow.jobs?.native_addons_arm).toBeUndefined();
		expect(ciWorkflow.jobs?.native_addons?.needs).toEqual(
			expect.arrayContaining([
				"native_addons_x64",
				"native_addons_arm64",
				"native_addons_musl_arm64",
				"native_addons_musl",
				"native_addons_win",
			]),
		);
		for (const jobId of [
			"native_addons_arm64",
			"native_addons_musl_arm64",
			"native_addons_musl",
			"native_addons_win",
		]) {
			const jobSteps = ciWorkflow.jobs?.[jobId]?.steps ?? [];
			const restore = jobSteps.find(step => step.id === "prebuilt") as { with?: { path?: string } } | undefined;
			const save = jobSteps.find(step => step.uses?.startsWith("actions/cache/save@")) as
				{ with?: { path?: string } } | undefined;
			const upload = jobSteps.find(step => step.uses?.startsWith("actions/upload-artifact@")) as
				{ with?: { path?: string } } | undefined;
			expect(restore?.with?.path, jobId).toContain("ci-prebuilt-");
			expect(save?.with?.path, jobId).toContain("ci-prebuilt-");
			expect(upload?.with?.path, jobId).toContain("ci-prebuilt-");
			expect(
				jobSteps.some(step => step.id === "prebuilt_ok"),
				jobId,
			).toBe(true);
			if (jobId !== "native_addons_win") {
				expect(jobSteps.find(step => step.id === "cache")?.with?.["allow-scope-fallback"], jobId).toBe("true");
			}
		}
		const darwinCargoCache = (ciWorkflow.jobs?.release_binary_darwin?.steps ?? []).find(
			step => (step as WorkflowStep & { name?: string }).name === "Cache cargo build (darwin-arm64)",
		) as { with?: { path?: string } } | undefined;
		expect(darwinCargoCache?.with?.path).toContain("target/ci");

		const addonRun =
			nativeSteps.find(step => (step as WorkflowStep & { name?: string }).name === "Build native addons (x64 gnu)")
				?.run ?? "";
		expect(addonRun).not.toContain("for target in");
		expect(addonRun).toContain("//:natives-linux-x64-baseline");
		expect(addonRun).toContain("//:natives-linux-x64-modern");

		const gui = readYaml(".github/workflows/gui-release.yml");
		expect(gui.jobs?.version_gate?.["timeout-minutes"]).toBeGreaterThanOrEqual(95);
		expect(gui.jobs?.version_gate?.outputs?.ci_run_id).toBe("${{ steps.ci_gate.outputs.run_id }}");
		const wslSteps = gui.jobs?.wsl_daemon?.steps ?? [];
		const reuseStep = wslSteps.find(step => step.id === "release_bin");
		expect(reuseStep?.run).toContain("gh release download");
		expect(reuseStep?.run).toContain("SHA256SUMS.txt");
		expect(reuseStep?.run).toContain("channel-beta");
		for (const stepName of ["Build Linux native addon (bazel)", "Build Linux daemon binary (musepi CLI)"]) {
			const step = wslSteps.find(candidate => (candidate as WorkflowStep & { name?: string }).name === stepName);
			expect((step as (WorkflowStep & { if?: string }) | undefined)?.if).toBe(
				"steps.release_bin.outputs.reused != 'true'",
			);
		}

		const warnStep = nativeSteps.find(
			step => (step as WorkflowStep & { name?: string }).name === "Report Rust build & linker warnings",
		);
		expect(warnStep?.run).toContain("bazel-rust-tests.log");
		expect(warnStep?.run).toContain("bazel-build.log");
		expect(warnStep?.run).toContain("gold linker is deprecated");
		expect(warnStep?.run).toContain("warning:");

		const guiBuildSteps = gui.jobs?.package_desktop?.steps ?? [];
		const reuseNative = guiBuildSteps.find(step => step.id === "reuse_native");
		const reuseDaemon = guiBuildSteps.find(step => step.id === "reuse_daemon");
		expect(reuseNative?.run).toContain("gh run download");
		expect(reuseDaemon?.run).toContain("gh release download");
		expect(reuseDaemon?.run).toContain("SHA256SUMS.txt");
		const buildBazel = guiBuildSteps.find(
			step => (step as WorkflowStep & { name?: string }).name === "Build native addon (bazel)",
		) as (WorkflowStep & { if?: string }) | undefined;
		const winCargoCache = guiBuildSteps.find(
			step => (step as WorkflowStep & { name?: string }).name === "Cache cargo build (win32)",
		) as (WorkflowStep & { if?: string; with?: { path?: string } }) | undefined;
		const winCargoBuild = guiBuildSteps.find(
			step => (step as WorkflowStep & { name?: string }).name === "Build native addon (cargo, win32)",
		) as (WorkflowStep & { if?: string; env?: Record<string, string> }) | undefined;
		const buildDaemon = guiBuildSteps.find(
			step => (step as WorkflowStep & { name?: string }).name === "Build daemon binary (musepi CLI)",
		) as (WorkflowStep & { if?: string }) | undefined;
		expect(buildBazel?.if).toContain("steps.reuse_native.outputs.reused != 'true'");
		expect(winCargoCache?.if).toContain("steps.reuse_native.outputs.reused != 'true'");
		expect(winCargoCache?.with?.path).toContain("target/ci");
		expect(winCargoBuild?.if).toContain("steps.reuse_native.outputs.reused != 'true'");
		expect(winCargoBuild?.env?.MUSEPI_NATIVE_CARGO_PROFILE).toBe("ci");
		expect(buildDaemon?.if).toContain("steps.reuse_daemon.outputs.reused != 'true'");
		const verifyIconStep = guiBuildSteps.find(
			step => (step as WorkflowStep & { name?: string }).name === "Verify Windows taskbar icon",
		);
		expect((verifyIconStep as (WorkflowStep & { if?: string }) | undefined)?.if).toBe("matrix.builder == 'win'");
		expect(verifyIconStep?.run).toContain("verify-windows-icon.mjs");
		expect(verifyIconStep?.run).toContain("--require-package");
		expect(verifyIconStep?.run).toContain("release/win-unpacked");
		expect(verifyIconStep?.run).toContain("release/win-arm64-unpacked");
	});
});
