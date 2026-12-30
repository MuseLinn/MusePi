#!/usr/bin/env bun
/**
 * Publish the public workspace packages and publishable first-party plugins to npm.
 *
 * Intended for `.github/workflows/npm-publish.yml`, which triggers on a stable
 * GitHub release (`release: published`, non-prerelease) or manually with an
 * explicit tag. The run is gated and idempotent:
 *
 *   - The tag must be a stable version tag of a released family
 *     (`v<X.Y.Z>` for the product line, `tui-v<X.Y.Z>` for the renderer line).
 *     Pre-release tags are refused: beta builds never reach npm by default.
 *   - Every package the tag selects must carry exactly the version the tag
 *     names, and the tree's version families must agree; otherwise the run is
 *     refused before anything is built or published.
 *   - Each package is looked up in the npm registry first (`npm view
 *     <name>@<version> version`); an exact version already on the registry is
 *     skipped. A package published concurrently after the preflight is skipped
 *     through npm's E409/EPUBLISHCONFLICT response instead of failing the run.
 *   - Private packages are skipped.
 *
 * For each public TypeScript package we:
 *   1. Emit `.d.ts` declarations into `dist/types/` so consumers get stable
 *      types regardless of their tsconfig `lib`.
 *   2. Rewrite `package.json` in place — every `types`/`exports[*].types` that
 *      points at `./src/*.ts(x)` is repointed to `./dist/types/*.d.ts`,
 *      `dist/types` (plus `dist/client` for `stats`) is added to `files`, and
 *      packages with a `publishBin` override get their `bin` swapped to the
 *      prepack bundle (coding-agent: `dist/cli.ts` → `dist/cli.js`). The
 *      manifest is restored after packing, so the on-repo manifest keeps
 *      pointing at source.
 *   3. Pack with `bun pm pack` (resolves the `catalog:`/`workspace:` protocols
 *      npm cannot, runs each package's `prepack` lifecycle, and bakes generated
 *      sources into the tarball), then publish the resolved tarball with
 *      `npm publish --access public --provenance`.
 *
 * Publishable plugins are ordinary npm packages with a `musepi` manifest block.
 * Their `lib/` (compiled from the root `index.ts`) must exist in the tarball:
 * the script builds `lib/` with `tsgo -b` before packing and verifies that the
 * packed manifest is public, has no unresolved `workspace:`/`catalog:`
 * specifier, and ships every `musepi.extensions` entry and `main`.
 *
 * Platform native leaves (`@musepi/pi-natives-<tag>`) are generated from the
 * `.node` artifacts present in `packages/natives/native/` and published before
 * the `@musepi/pi-natives` core loader package.
 *
 * Usage:
 *   bun scripts/npm-publish.ts --dry-run [--tag v<X.Y.Z> | --version <X.Y.Z>]
 *   bun scripts/npm-publish.ts [--tag v<X.Y.Z> | --version <X.Y.Z>] [--no-provenance]
 *   bun scripts/npm-publish.ts --native-leaf <tag> [--dry-run]
 *
 * Local real publishes need `--no-provenance` (provenance requires GitHub
 * Actions OIDC); CI always publishes with provenance.
 */

import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { $, Glob } from "bun";
import {
	type GeneratedLeafPackage,
	generateNpmPackages,
	LEAF_TARGETS,
} from "../packages/natives/scripts/gen-npm-packages.ts";
import { releaseChannelForVersion } from "../packages/utils/src/version.ts";
import { fixDtsExtensions } from "./fix-dts-extensions.ts";
import { familyVersion, findVersionViolations, VERSION_FAMILIES } from "./version-families.ts";

export type PublishKind = "typescript" | "native" | "plugin";

export interface PublishPackage {
	dir: string;
	kind: PublishKind;
	/** Extra build steps before manifest rewrite (e.g. esbuild bundles). */
	preBuild?: readonly (readonly string[])[];
	/** Extra entries to splice into `files`. */
	extraFiles?: readonly string[];
	/** Extra tsgo invocations beyond `tsconfig.publish.json`. */
	extraTypeConfigs?: readonly string[];
	/**
	 * `bin` map for the published manifest. The on-repo manifest points `bin`
	 * at TS source so source installs (`bun link`, `install.sh --source`) work
	 * without a build; publish swaps in the `prepack` bundle.
	 */
	publishBin?: Readonly<Record<string, string>>;
}

type JsonValue = string | number | boolean | null | JsonObject | JsonValue[];
interface JsonObject {
	[key: string]: JsonValue;
}
interface PackageManifest {
	[key: string]: JsonValue | undefined;
	name?: string;
	version?: string;
	private?: boolean;
	files?: JsonValue[];
	optionalDependencies?: JsonObject;
	peerDependencies?: JsonObject;
	main?: string;
	exports?: JsonValue;
	musepi?: JsonObject;
}

const repoRoot = path.join(import.meta.dir, "..");
/** GNU tar needs `--force-local` for Windows drive paths; bsdtar (Windows) rejects the flag. */
const TAR_FORCE_LOCAL = process.platform === "win32" ? [] : ["--force-local"];

/**
 * Every package this repository publishes, in dependency order. `packages/tui`
 * belongs to the separate `tui` version family; every other entry follows the
 * `product` family and is published on `v<version>` releases.
 */
export const packages: PublishPackage[] = [
	{ dir: "packages/utils", kind: "typescript" },
	{ dir: "packages/wire", kind: "typescript" },
	{ dir: "packages/musepi-type", kind: "typescript" },
	{ dir: "packages/catalog", kind: "typescript" },
	{ dir: "packages/ai", kind: "typescript" },
	{ dir: "packages/hashline", kind: "typescript" },
	{ dir: "packages/mnemopi", kind: "typescript" },
	{ dir: "packages/snapcompact", kind: "typescript" },
	{ dir: "packages/library", kind: "typescript" },
	{
		dir: "packages/stats",
		kind: "typescript",
		preBuild: [["bun", "run", "build"]],
		extraFiles: ["dist/client"],
		extraTypeConfigs: ["tsconfig.publish.client.json"],
	},
	{ dir: "packages/sdk", kind: "typescript" },
	{ dir: "packages/sandbox", kind: "typescript" },
	{ dir: "packages/win32-process", kind: "typescript" },
	{ dir: "packages/sandbox-windows-acl", kind: "typescript" },
	{ dir: "packages/sandbox-local", kind: "typescript" },
	{ dir: "packages/sandbox-policy", kind: "typescript" },
	{ dir: "packages/collab-proto", kind: "typescript" },
	{ dir: "packages/tool-select", kind: "typescript" },
	{ dir: "packages/tui", kind: "typescript" },
	{ dir: "packages/agent", kind: "typescript" },
	{ dir: "packages/natives", kind: "native" },
	{
		dir: "packages/coding-agent",
		kind: "typescript",
		preBuild: [["bun", "run", "build:plugins"]],
		publishBin: { musepi: "dist/cli.js" },
	},
	{
		dir: "packages/coding-agent/src/plugins/prompt/memory-musemem",
		kind: "plugin",
	},
];

const STABLE_SEMVER = /^\d+\.\d+\.\d+$/;
const ANY_SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export interface ParsedReleaseTag {
	readonly tag: string;
	readonly familyId: string;
	readonly version: string;
}

/**
 * Parse a stable release tag into the version family it releases.
 *
 * Only stable tags are accepted; a pre-release tag (`v0.9.0-beta.1`) is
 * rejected so the beta channel cannot leak onto npm `latest`.
 */
export function parseReleaseTag(tag: string): ParsedReleaseTag {
	const trimmed = tag.trim();
	const families = VERSION_FAMILIES.filter(family => family.released).toSorted(
		(left, right) => right.tagPrefix.length - left.tagPrefix.length,
	);
	for (const family of families) {
		if (!trimmed.startsWith(family.tagPrefix)) continue;
		const version = trimmed.slice(family.tagPrefix.length);
		if (STABLE_SEMVER.test(version)) return { tag: trimmed, familyId: family.id, version };
		if (ANY_SEMVER.test(version)) {
			throw new Error(`tag ${trimmed} is a pre-release; npm publishing only runs for stable releases`);
		}
		throw new Error(`tag ${trimmed} is not a stable <prefix><major>.<minor>.<patch> release tag`);
	}
	throw new Error(`tag ${trimmed} is not a release tag for any version family`);
}

/** The version family a manifest path belongs to, or null when it belongs to none. */
export function familyForManifest(relativeManifestPath: string): string | null {
	const rel = relativeManifestPath.replaceAll("\\", "/");
	for (const family of VERSION_FAMILIES) {
		if (family.excludes?.includes(rel)) continue;
		for (const pattern of family.patterns) {
			if (new Glob(pattern).match(rel)) return family.id;
		}
	}
	return null;
}

export type RegistryState = "published" | "absent" | "unknown";
export type RegistryProbe = (name: string, version: string) => Promise<RegistryState>;

/** Ask the registry whether an exact package version already exists. */
export async function defaultRegistryProbe(name: string, version: string): Promise<RegistryState> {
	const proc = Bun.spawn(["npm", "view", `${name}@${version}`, "version"], {
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
		windowsHide: true,
	});
	const [exitCode, stdout, stderr] = await Promise.all([
		proc.exited,
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
	]);
	if (exitCode === 0 && stdout.trim().length > 0) return "published";
	if (/E404|404 Not Found|No match found for version|is not in this registry/i.test(stderr)) return "absent";
	return "unknown";
}

export type PlanStatus = "publish" | "skip-existing" | "skip-private";

export interface PlannedPackage {
	readonly dir: string;
	readonly name: string;
	readonly version: string;
	readonly kind: PublishKind | "native-leaf";
	readonly family: string;
	readonly status: PlanStatus;
	/** Native leaf target tag when `kind` is `native-leaf`. */
	readonly leafTag?: string;
}

export interface PublishPlan {
	readonly tag: string;
	readonly family: string;
	readonly version: string;
	readonly entries: PlannedPackage[];
	readonly errors: string[];
}

/**
 * Decide what a release run would publish.
 *
 * Reads each selected package manifest, compares its version with the tag,
 * skips private packages, probes the registry for the remaining exact
 * versions, and expands the `@musepi/pi-natives` core into its platform leaf
 * packages (leaves publish before the core). Version mismatches are collected
 * in `errors`; callers must refuse to publish when any exist.
 */
export async function planPublish(options: {
	root: string;
	tag: string;
	packages?: readonly PublishPackage[];
	probe?: RegistryProbe;
}): Promise<PublishPlan> {
	const parsed = parseReleaseTag(options.tag);
	const probe = options.probe ?? defaultRegistryProbe;
	const errors: string[] = [];
	const packageList = options.packages ?? packages;

	interface LoadedPackage {
		readonly pkg: PublishPackage;
		readonly manifest: PackageManifest;
		readonly family: string | null;
		readonly name: string;
		readonly version: string;
	}

	const loadedByDir = new Map<string, LoadedPackage>();
	const loadedByName = new Map<string, LoadedPackage>();
	const primaryDirs = new Set<string>();
	const loadErrorByDir = new Map<string, string>();

	for (const pkg of packageList) {
		const family = familyForManifest(`${pkg.dir}/package.json`);
		const manifestPath = path.join(options.root, pkg.dir, "package.json");
		let manifest: PackageManifest;
		try {
			manifest = (await Bun.file(manifestPath).json()) as PackageManifest;
		} catch (err) {
			const message = `${pkg.dir}: cannot read package.json: ${err instanceof Error ? err.message : String(err)}`;
			loadErrorByDir.set(pkg.dir, message);
			if (family === parsed.familyId) errors.push(message);
			continue;
		}
		const name = typeof manifest.name === "string" ? manifest.name : pkg.dir;
		const version = typeof manifest.version === "string" ? manifest.version : "";
		const loaded: LoadedPackage = { pkg, manifest, family, name, version };
		loadedByDir.set(pkg.dir, loaded);
		if (typeof manifest.name === "string") loadedByName.set(manifest.name, loaded);

		if (family !== parsed.familyId) continue;
		if (version !== parsed.version) {
			errors.push(
				`${name}: package.json says ${version || "(missing version)"} but tag ${parsed.tag} names ${parsed.version}`,
			);
			continue;
		}
		primaryDirs.add(pkg.dir);
	}

	// Collect cross-family workspace dependencies transitively required by
	// non-private primary packages (e.g. `@musepi/pi-coding-agent` -> `@musepi/pi-tui`).
	const crossFamilyDirs = new Set<string>();
	const visitedDirs = new Set<string>();
	const walkQueue: LoadedPackage[] = [];
	for (const dir of primaryDirs) {
		const loaded = loadedByDir.get(dir);
		if (!loaded || loaded.manifest.private === true) continue;
		visitedDirs.add(dir);
		walkQueue.push(loaded);
	}
	for (let i = 0; i < walkQueue.length; i++) {
		const current = walkQueue[i]!;
		for (const field of ["dependencies", "peerDependencies", "optionalDependencies"] as const) {
			const deps = current.manifest[field];
			if (!deps || typeof deps !== "object" || Array.isArray(deps)) continue;
			for (const depName of Object.keys(deps)) {
				const dep = loadedByName.get(depName);
				if (!dep || visitedDirs.has(dep.pkg.dir)) continue;
				visitedDirs.add(dep.pkg.dir);
				if (dep.family !== parsed.familyId) {
					if (dep.manifest.private === true) {
						errors.push(
							`${dep.name}: required by ${current.name} but package.json is marked private and cannot be published`,
						);
						continue;
					}
					if (!STABLE_SEMVER.test(dep.version)) {
						errors.push(
							`${dep.name}: required by ${current.name} but package.json version ${dep.version || "(missing)"} is not a stable semver`,
						);
						continue;
					}
					crossFamilyDirs.add(dep.pkg.dir);
				}
				walkQueue.push(dep);
			}
		}
	}

	interface PendingEntry extends Omit<PlannedPackage, "status"> {
		readonly status?: PlanStatus;
		readonly probeVersion: string;
	}
	const pending: PendingEntry[] = [];

	for (const pkg of packageList) {
		if (!primaryDirs.has(pkg.dir) && !crossFamilyDirs.has(pkg.dir)) continue;
		const loaded = loadedByDir.get(pkg.dir);
		if (!loaded) {
			const readErr = loadErrorByDir.get(pkg.dir);
			if (readErr && !errors.includes(readErr)) errors.push(readErr);
			continue;
		}
		const { manifest, name, version, family } = loaded;
		const resolvedFamily = family ?? parsed.familyId;
		if (manifest.private === true) {
			pending.push({
				dir: pkg.dir,
				name,
				version,
				kind: pkg.kind,
				family: resolvedFamily,
				status: "skip-private",
				probeVersion: version,
			});
			continue;
		}
		if (pkg.kind === "native" && resolvedFamily === "product") {
			for (const target of LEAF_TARGETS) {
				const leafName = `@musepi/pi-natives-${target.tag}`;
				pending.push({
					dir: `${pkg.dir}/npm/${target.tag}`,
					name: leafName,
					version,
					kind: "native-leaf",
					family: resolvedFamily,
					leafTag: target.tag,
					probeVersion: version,
				});
			}
		}
		pending.push({
			dir: pkg.dir,
			name,
			version,
			kind: pkg.kind,
			family: resolvedFamily,
			probeVersion: version,
		});
	}

	const entries = await Promise.all(
		pending.map(async entry => {
			const status =
				entry.status ??
				((await probe(entry.name, entry.probeVersion)) === "published" ? "skip-existing" : "publish");
			const { probeVersion: _probeVersion, ...rest } = entry;
			return { ...rest, status } satisfies PlannedPackage;
		}),
	);

	return { tag: parsed.tag, family: parsed.familyId, version: parsed.version, entries, errors };
}

export interface VerifyPublishedResult {
	readonly ok: boolean;
	readonly missing: PlannedPackage[];
	readonly plan: PublishPlan;
}

/**
 * Verify that every non-private package selected for `tag` (including any
 * cross-family workspace dependencies) is visible on the npm registry.
 */
export async function verifyPublishedPlan(options: {
	root: string;
	tag: string;
	packages?: readonly PublishPackage[];
	probe?: RegistryProbe;
	attempts?: number;
	delayMs?: number;
	maxDelayMs?: number;
	sleep?: (ms: number) => Promise<void>;
	onRetry?: (info: { attempt: number; attempts: number; remaining: PlannedPackage[]; waitMs: number }) => void;
}): Promise<VerifyPublishedResult> {
	const attempts = Math.max(1, options.attempts ?? 1);
	const delayMs = Math.max(0, options.delayMs ?? 5_000);
	const maxDelayMs = Math.max(delayMs, options.maxDelayMs ?? delayMs);
	const sleep = options.sleep ?? Bun.sleep;
	const probe = options.probe ?? defaultRegistryProbe;
	const plan = await planPublish({
		root: options.root,
		tag: options.tag,
		packages: options.packages,
		probe,
	});
	if (plan.errors.length > 0 || plan.entries.length === 0) {
		return { ok: false, missing: [], plan };
	}
	const entries = [...plan.entries];
	let missingIndices = entries.map((entry, idx) => (entry.status === "publish" ? idx : -1)).filter(idx => idx !== -1);
	if (missingIndices.length === 0) {
		return { ok: true, missing: [], plan: { ...plan, entries } };
	}
	for (let attempt = 1; attempt < attempts; attempt++) {
		const remaining = missingIndices.map(idx => entries[idx]!);
		const waitMs = delayMs <= 0 ? 0 : Math.min(maxDelayMs, Math.round(delayMs * 1.5 ** (attempt - 1)));
		options.onRetry?.({ attempt, attempts, remaining, waitMs });
		if (waitMs > 0) await sleep(waitMs);
		const results = await Promise.all(
			missingIndices.map(async idx => {
				const entry = entries[idx]!;
				return { idx, state: await probe(entry.name, entry.version) };
			}),
		);
		for (const { idx, state } of results) {
			if (state === "published") entries[idx] = { ...entries[idx]!, status: "skip-existing" };
		}
		missingIndices = missingIndices.filter(idx => entries[idx]!.status === "publish");
		if (missingIndices.length === 0) {
			return { ok: true, missing: [], plan: { ...plan, entries } };
		}
	}
	return { ok: false, missing: missingIndices.map(idx => entries[idx]!), plan: { ...plan, entries } };
}

/** Human-readable plan for logs and dry runs. */
export function formatPlan(plan: PublishPlan): string {
	const lines: string[] = [`npm publish plan for ${plan.tag} (family ${plan.family}, version ${plan.version}):`];
	let toPublish = 0;
	let already = 0;
	let privateCount = 0;
	for (const entry of plan.entries) {
		const label =
			entry.status === "publish"
				? "publish"
				: entry.status === "skip-existing"
					? "skip (already published)"
					: "skip (private)";
		if (entry.status === "publish") toPublish++;
		else if (entry.status === "skip-existing") already++;
		else privateCount++;
		lines.push(`  ${label}: ${entry.name}@${entry.version}  [${entry.dir}]`);
	}
	lines.push(`${toPublish} to publish, ${already} already published, ${privateCount} skipped (private)`);
	return lines.join("\n");
}

export interface CliOptions {
	readonly dryRun: boolean;
	readonly verify: boolean;
	readonly tag?: string;
	readonly version?: string;
	readonly nativeLeaf?: string;
	readonly provenance: boolean;
}

export function parseCliArgs(argv: readonly string[]): CliOptions {
	let dryRun = false;
	let verify = false;
	let tag: string | undefined;
	let version: string | undefined;
	let nativeLeaf: string | undefined;
	let provenance = true;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		switch (arg) {
			case "--dry-run":
				dryRun = true;
				break;
			case "--verify":
				verify = true;
				break;
			case "--no-provenance":
				provenance = false;
				break;
			case "--tag": {
				const value = argv[++i];
				if (!value) throw new Error("--tag requires a value");
				tag = value;
				break;
			}
			case "--version": {
				const value = argv[++i];
				if (!value) throw new Error("--version requires a value");
				version = value;
				break;
			}
			case "--native-leaf": {
				const value = argv[++i];
				if (!value) throw new Error("--native-leaf requires a native target tag");
				nativeLeaf = value;
				break;
			}
			default:
				if (arg?.startsWith("--tag=")) tag = arg.slice("--tag=".length);
				else if (arg?.startsWith("--version=")) version = arg.slice("--version=".length);
				else if (arg?.startsWith("--native-leaf=")) nativeLeaf = arg.slice("--native-leaf=".length);
				else throw new Error(`Unknown argument: ${arg}`);
		}
	}
	return { dryRun, verify, tag, version, nativeLeaf, provenance };
}

function rewriteSrcPath(value: string): string {
	if (!value.startsWith("./src/")) return value;
	const rel = value.slice("./src/".length).replace(/\.tsx?$/, "");
	return `./dist/types/${rel}.d.ts`;
}

function rewriteExports(exportsValue: JsonValue): JsonValue {
	if (exportsValue === null || typeof exportsValue !== "object" || Array.isArray(exportsValue)) return exportsValue;
	const src = exportsValue as JsonObject;
	const out: JsonObject = {};
	for (const key in src) {
		const val = src[key];
		if (
			val !== null &&
			typeof val === "object" &&
			!Array.isArray(val) &&
			typeof (val as JsonObject).types === "string" &&
			((val as JsonObject).types as string).startsWith("./src/")
		) {
			const next: JsonObject = { ...(val as JsonObject) };
			next.types = rewriteSrcPath(next.types as string);
			out[key] = next;
		} else {
			out[key] = val;
		}
	}
	return out;
}

async function rewriteManifest(pkg: PublishPackage, root: string, write: boolean): Promise<PackageManifest> {
	const manifestPath = path.join(root, pkg.dir, "package.json");
	const manifest = (await Bun.file(manifestPath).json()) as PackageManifest;
	if (pkg.publishBin) manifest.bin = { ...pkg.publishBin };
	if (typeof manifest.types === "string" && manifest.types.startsWith("./src/")) {
		manifest.types = rewriteSrcPath(manifest.types);
	}
	if (manifest.exports !== undefined) manifest.exports = rewriteExports(manifest.exports);
	const files = Array.isArray(manifest.files) ? [...manifest.files] : [];
	const hasDist = files.includes("dist");
	if (!hasDist && !files.includes("dist/types")) files.push("dist/types");
	for (const extra of pkg.extraFiles ?? []) {
		if (!hasDist && !files.includes(extra)) files.push(extra);
	}
	manifest.files = files;
	if (write) await Bun.write(manifestPath, `${JSON.stringify(manifest, null, "\t")}\n`);
	return manifest;
}

export async function preparePackage(pkg: PublishPackage, root: string): Promise<PackageManifest> {
	const pkgDir = path.join(root, pkg.dir);
	for (const argv of pkg.preBuild ?? []) {
		await $`${argv}`.cwd(pkgDir);
	}
	await $`bun x tsgo -p tsconfig.publish.json`.cwd(pkgDir);
	for (const cfg of pkg.extraTypeConfigs ?? []) {
		await $`bun x tsgo -p ${cfg}`.cwd(pkgDir);
	}
	// The declaration emit runs under `moduleResolution: "Bundler"`, so relative
	// specifiers land extensionless — unresolvable for a `nodenext` consumer.
	// Rewrite them to explicit `.js` so the published types resolve everywhere.
	await fixDtsExtensions(path.join(pkgDir, "dist/types"));
	// Guard against incremental build caches leaking into `dist/types`.
	await fs.rm(path.join(pkgDir, "dist/types/.tsbuildinfo"), { force: true });
	return rewriteManifest(pkg, root, true);
}

/**
 * Apply only the published `bin` rewrite to a package's working-tree
 * manifest. Used by `scripts/install-tests/run-ci.sh` to pack the coding
 * agent with its published topology (bin → prepack bundle) without running
 * the type-emission steps; the caller backs up and restores the manifest.
 */
export async function applyPublishBin(pkgRelDir: string, write: boolean): Promise<PackageManifest> {
	const pkg = packages.find(entry => entry.dir === pkgRelDir);
	if (!pkg?.publishBin) throw new Error(`No publishBin override declared for ${pkgRelDir}`);
	const manifestPath = path.join(repoRoot, pkgRelDir, "package.json");
	const manifest = (await Bun.file(manifestPath).json()) as PackageManifest;
	manifest.bin = { ...pkg.publishBin };
	if (write) await Bun.write(manifestPath, `${JSON.stringify(manifest, null, "\t")}\n`);
	return manifest;
}

function buildNativeOptionalDependencies(version: string): JsonObject {
	const optionalDependencies: JsonObject = {};
	for (const target of LEAF_TARGETS) {
		optionalDependencies[`@musepi/pi-natives-${target.tag}`] = version;
	}
	return optionalDependencies;
}

export async function prepareNativeCorePackage(pkgDir: string, write: boolean): Promise<PackageManifest> {
	const manifestPath = path.join(pkgDir, "package.json");
	const manifest = (await Bun.file(manifestPath).json()) as PackageManifest;
	if (typeof manifest.version !== "string") throw new Error(`Missing version in ${manifestPath}`);
	manifest.optionalDependencies = buildNativeOptionalDependencies(manifest.version);
	manifest.files = [
		"native/index.js",
		"native/index.d.ts",
		"native/desktop.js",
		"native/desktop.d.ts",
		"native/clipboard.js",
		"native/clipboard.d.ts",
		"native/loader-state.js",
		"native/loader-state.d.ts",
		"native/embedded-addon.js",
		"README.md",
	];
	if (write) await Bun.write(manifestPath, `${JSON.stringify(manifest, null, "\t")}\n`);
	return manifest;
}

export interface PackedTarball {
	name: string;
	version: string;
	path: string;
}

/** Read the package identity npm will publish from the packed archive. */
export async function inspectPackedTarball(tarballPath: string): Promise<PackedTarball> {
	const extracted = await $`tar ${TAR_FORCE_LOCAL} -xOzf ${tarballPath} package/package.json`.quiet().nothrow();
	if (extracted.exitCode !== 0) {
		throw new Error(`Could not read packed manifest from ${tarballPath}: ${extracted.stderr.toString().trim()}`);
	}
	const manifest = JSON.parse(extracted.stdout.toString()) as PackageManifest;
	if (typeof manifest.name !== "string" || typeof manifest.version !== "string") {
		throw new Error(`Packed manifest is missing name/version: ${tarballPath}`);
	}
	return { name: manifest.name, version: manifest.version, path: tarballPath };
}

/**
 * Verify a packed plugin tarball is actually installable from npm:
 * it must not be private, its peer/dependency specs must be resolved (npm does
 * not understand `workspace:` / `catalog:`), and every entry its `musepi`
 * manifest declares plus its `main` must exist in the archive.
 */
export async function validatePackedPlugin(tarballPath: string): Promise<PackedTarball> {
	const packed = await inspectPackedTarball(tarballPath);
	const manifestProc = await $`tar ${TAR_FORCE_LOCAL} -xOzf ${tarballPath} package/package.json`.quiet().nothrow();
	if (manifestProc.exitCode !== 0) {
		throw new Error(`Could not read packed manifest from ${tarballPath}`);
	}
	const manifest = JSON.parse(manifestProc.stdout.toString()) as PackageManifest;
	if (manifest.private === true) {
		throw new Error(`Packed plugin ${packed.name} is still marked private`);
	}
	for (const field of ["dependencies", "peerDependencies", "optionalDependencies"] as const) {
		const deps = manifest[field];
		if (!deps || typeof deps !== "object" || Array.isArray(deps)) continue;
		for (const [dependency, spec] of Object.entries(deps)) {
			if (typeof spec === "string" && (spec.startsWith("workspace:") || spec.startsWith("catalog:"))) {
				throw new Error(`Packed plugin ${packed.name} left unresolved ${field}.${dependency}: ${spec}`);
			}
		}
	}
	const listingProc = await $`tar ${TAR_FORCE_LOCAL} -tzf ${tarballPath}`.quiet().nothrow();
	if (listingProc.exitCode !== 0) {
		throw new Error(`Could not list packed tarball ${tarballPath}`);
	}
	const files = new Set(
		listingProc.stdout
			.toString()
			.split(/\r?\n/)
			.map(line => line.trim())
			.filter(Boolean),
	);
	const declaredExtensions = manifest.musepi?.extensions;
	const extensionEntries = Array.isArray(declaredExtensions)
		? declaredExtensions.filter((entry): entry is string => typeof entry === "string")
		: [];
	const required = [manifest.main, ...extensionEntries].filter(
		(entry): entry is string => typeof entry === "string" && entry.length > 0,
	);
	for (const entry of required) {
		const normalized = path.posix.normalize(entry.replace(/^\.\//, ""));
		if (!files.has(`package/${normalized}`)) {
			throw new Error(`Packed plugin ${packed.name} is missing declared entry package/${normalized}`);
		}
	}
	return packed;
}

export function npmPublishDistTag(version: string): "latest" | "beta" {
	return releaseChannelForVersion(version) === "beta" ? "beta" : "latest";
}

/**
 * npm's existing-version machine codes across supported CLI generations, plus
 * npm 11's registry-precheck prose when it emits no machine code.
 */
export function isVersionAlreadyPublished(output: string): boolean {
	return (
		/npm (?:error|err!) code (E409|EPUBLISHCONFLICT)\b/i.test(output) ||
		/you cannot publish over (?:the )?previously published versions?\b/i.test(output)
	);
}

interface PackAndPublishOptions {
	provenance: boolean;
	validatePacked?: (tarballPath: string) => Promise<unknown>;
}

async function packAndPublish(dir: string, name: string, options: PackAndPublishOptions): Promise<void> {
	console.log(`Packing ${name}…`);
	const packDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-pack-"));
	try {
		const proc = Bun.spawn(["bun", "pm", "pack", "--quiet", "--destination", packDir], {
			cwd: dir,
			env: { ...process.env, MUSEPI_PUBLISH_PACK: "1" },
			stdin: "ignore",
			stdout: "pipe",
			stderr: "pipe",
			windowsHide: true,
		});
		const [exitCode, stdout, stderr] = await Promise.all([
			proc.exited,
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
		]);
		if (exitCode !== 0) {
			throw new Error(`bun pm pack failed for ${name}: ${`${stdout}${stderr}`.trim()}`);
		}
		const tarball = (await fs.readdir(packDir)).find(entry => entry.endsWith(".tgz"));
		if (!tarball) throw new Error(`bun pm pack produced no tarball for ${name} (${path.relative(repoRoot, dir)})`);
		const tarballPath = path.join(packDir, tarball);
		if (options.validatePacked) await options.validatePacked(tarballPath);
		const packedTarball = await inspectPackedTarball(tarballPath);
		// Preflight the exact packed version so reruns skip deterministically.
		// Fail open on lookup errors; only a confirmed published version may skip publishing.
		const state = await defaultRegistryProbe(packedTarball.name, packedTarball.version);
		if (state === "published") {
			console.log(`Skipping ${packedTarball.name} (${packedTarball.version} already published)`);
			return;
		}
		console.log(`Publishing ${packedTarball.name}@${packedTarball.version}…`);
		const publishArgs = [
			"publish",
			packedTarball.path,
			"--access",
			"public",
			"--tag",
			npmPublishDistTag(packedTarball.version),
		];
		if (options.provenance) publishArgs.push("--provenance");
		const publishProc = Bun.spawn(["npm", ...publishArgs], {
			stdin: "ignore",
			stdout: "pipe",
			stderr: "pipe",
			windowsHide: true,
		});
		const [publishCode, publishStdout, publishStderr] = await Promise.all([
			publishProc.exited,
			new Response(publishProc.stdout).text(),
			new Response(publishProc.stderr).text(),
		]);
		const output = `${publishStdout}${publishStderr}`.trim();
		if (output) console.log(output);
		if (publishCode !== 0) {
			// A concurrent publisher may win after the preflight.
			if (isVersionAlreadyPublished(output)) {
				console.log(`Skipping ${packedTarball.name} (${packedTarball.version} already published)`);
				return;
			}
			throw new Error(`npm publish failed for ${packedTarball.name} (exit ${publishCode})`);
		}
	} finally {
		await fs.rm(packDir, { recursive: true, force: true });
	}
}

async function publishTypeScriptPackage(pkg: PublishPackage, root: string, provenance: boolean): Promise<void> {
	const pkgDir = path.join(root, pkg.dir);
	const manifestPath = path.join(pkgDir, "package.json");
	const original = await Bun.file(manifestPath).text();
	try {
		const manifest = await preparePackage(pkg, root);
		await packAndPublish(pkgDir, manifest.name ?? path.basename(pkg.dir), { provenance });
	} finally {
		await Bun.write(manifestPath, original);
	}
}

async function publishNativeLeafPackage(
	tag: string,
	root: string,
	version: string,
	provenance: boolean,
): Promise<void> {
	const packageDir = path.join(root, "packages/natives");
	const leaves = await generateNpmPackages({ packageDir, dryRun: false, version, tags: [tag] });
	const leaf = leaves[0];
	if (!leaf) throw new Error(`No native leaf generated for ${tag}`);
	await publishGeneratedLeafPackage(leaf, provenance);
}

async function publishGeneratedLeafPackage(leaf: GeneratedLeafPackage, provenance: boolean): Promise<void> {
	await packAndPublish(leaf.dir, leaf.manifest.name, { provenance });
}

async function publishPluginPackage(pkg: PublishPackage, root: string, provenance: boolean): Promise<void> {
	const pkgDir = path.join(root, pkg.dir);
	const manifest = (await Bun.file(path.join(pkgDir, "package.json")).json()) as PackageManifest;
	if (manifest.private === true) {
		throw new Error(`Refusing to publish private plugin ${manifest.name ?? pkg.dir}`);
	}
	const build = await $`bun x tsgo -b .`.cwd(pkgDir).quiet().nothrow();
	if (build.exitCode !== 0) {
		throw new Error(
			`Plugin build failed for ${manifest.name ?? pkg.dir}: ${`${build.stdout.toString()}${build.stderr.toString()}`.trim()}`,
		);
	}
	await packAndPublish(pkgDir, manifest.name ?? path.basename(pkg.dir), {
		provenance,
		validatePacked: validatePackedPlugin,
	});
}

export async function runNativeLeafOnly(root: string, opts: CliOptions): Promise<void> {
	const tag = opts.nativeLeaf;
	if (!tag) throw new Error("--native-leaf requires a native target tag");
	if (!LEAF_TARGETS.some(target => target.tag === tag)) {
		const known = LEAF_TARGETS.map(target => target.tag).join(", ");
		throw new Error(`Unknown native leaf tag "${tag}". Known tags: ${known}`);
	}
	const packageDir = path.join(root, "packages/natives");
	const manifest = (await Bun.file(path.join(packageDir, "package.json")).json()) as PackageManifest;
	const version = typeof manifest.version === "string" ? manifest.version : "";
	if (!version) throw new Error("Missing version in packages/natives/package.json");
	if (opts.version !== undefined && opts.version !== version) {
		throw new Error(`--version ${opts.version} does not match packages/natives version ${version}`);
	}
	if (opts.tag !== undefined && parseReleaseTag(opts.tag).version !== version) {
		throw new Error(`tag ${opts.tag} does not match packages/natives version ${version}`);
	}
	if (opts.dryRun) {
		const leaves = await generateNpmPackages({ packageDir, dryRun: true, version, tags: [tag] });
		const leaf = leaves[0];
		if (leaf)
			console.log(`DRY RUN would publish ${leaf.manifest.name}@${version} from ${path.relative(root, leaf.dir)}`);
		return;
	}
	await publishNativeLeafPackage(tag, root, version, opts.provenance);
}

async function main(): Promise<void> {
	const opts = parseCliArgs(process.argv.slice(2));
	const root = repoRoot;
	if (opts.nativeLeaf !== undefined) {
		await runNativeLeafOnly(root, opts);
		return;
	}

	let tag = opts.tag;
	if (opts.version !== undefined && tag !== undefined) {
		const parsedTag = parseReleaseTag(tag);
		if (parsedTag.version !== opts.version) {
			throw new Error(`--tag ${tag} names ${parsedTag.version} but --version says ${opts.version}`);
		}
	}
	if (tag === undefined && opts.version !== undefined) tag = `v${opts.version}`;
	if (tag === undefined) tag = `v${await familyVersion(root, "product")}`;
	const parsed = parseReleaseTag(tag);
	if (opts.version !== undefined && parsed.version !== opts.version) {
		throw new Error(`--version ${opts.version} does not match tag ${tag}`);
	}

	const violations = await findVersionViolations(root);
	if (violations.length > 0) {
		console.error("version families disagree; refusing to publish:");
		for (const violation of violations) {
			console.error(
				`  ${violation.family}: ${violation.member.path} is ${violation.member.version} (expected ${violation.expected ?? "agreement"})`,
			);
		}
		process.exitCode = 1;
		return;
	}

	if (opts.verify) {
		const result = await verifyPublishedPlan({
			root,
			tag: parsed.tag,
			attempts: 25,
			delayMs: 10_000,
			maxDelayMs: 30_000,
			onRetry: ({ attempt, attempts, remaining, waitMs }) => {
				console.log(
					`Waiting ${Math.round(waitMs / 1000)}s for ${remaining.length} package(s) to finish npm indexing (attempt ${attempt}/${attempts}): ${remaining.map(entry => `${entry.name}@${entry.version}`).join(", ")}`,
				);
			},
		});
		if (result.plan.errors.length > 0) {
			console.error(`npm verify refused for ${parsed.tag}:`);
			for (const error of result.plan.errors) console.error(`  ${error}`);
			process.exitCode = 1;
			return;
		}
		if (result.plan.entries.length === 0) {
			console.error(
				`npm verify refused for ${parsed.tag}: no publishable packages belong to version family ${parsed.familyId}`,
			);
			process.exitCode = 1;
			return;
		}
		console.log(formatPlan(result.plan));
		if (!result.ok) {
			console.error(`\nnpm verify failed for ${parsed.tag}: missing package(s):`);
			for (const entry of result.missing) console.error(`  ${entry.name}@${entry.version}`);
			process.exitCode = 1;
			return;
		}
		console.log(`\nVerified all ${result.plan.entries.length} package(s) for ${parsed.tag} are published on npm.`);
		return;
	}

	const plan = await planPublish({ root, tag: parsed.tag });
	if (plan.errors.length > 0) {
		console.error(`npm publish refused for ${parsed.tag}:`);
		for (const error of plan.errors) console.error(`  ${error}`);
		process.exitCode = 1;
		return;
	}
	if (plan.entries.length === 0) {
		console.error(
			`npm publish refused for ${parsed.tag}: no publishable packages belong to version family ${parsed.familyId}`,
		);
		process.exitCode = 1;
		return;
	}
	console.log(formatPlan(plan));
	if (opts.dryRun) {
		console.log("\nDry run: nothing was built or published.");
		return;
	}
	const pending = plan.entries.filter(entry => entry.status === "publish");
	if (pending.length === 0) {
		console.log("\nNothing to publish: every package the tag selects is already on the registry.");
		return;
	}

	for (const entry of pending) {
		if (entry.kind === "native-leaf") {
			await publishNativeLeafPackage(entry.leafTag!, root, entry.version, opts.provenance);
			continue;
		}
		const pkg = packages.find(candidate => candidate.dir === entry.dir);
		if (!pkg) throw new Error(`No publish definition found for ${entry.dir}`);
		if (pkg.kind === "native") {
			const pkgDir = path.join(root, pkg.dir);
			const manifestPath = path.join(pkgDir, "package.json");
			const original = await Bun.file(manifestPath).text();
			try {
				const manifest = await prepareNativeCorePackage(pkgDir, true);
				await packAndPublish(pkgDir, manifest.name ?? path.basename(pkg.dir), { provenance: opts.provenance });
			} finally {
				await Bun.write(manifestPath, original);
			}
		} else if (pkg.kind === "plugin") {
			await publishPluginPackage(pkg, root, opts.provenance);
		} else {
			await publishTypeScriptPackage(pkg, root, opts.provenance);
		}
	}
	console.log(`\nPublished ${pending.length} package(s) for ${plan.tag}.`);
}

if (import.meta.main) {
	try {
		await main();
	} catch (error) {
		console.error(`npm-publish: ${error instanceof Error ? error.message : String(error)}`);
		process.exitCode = 1;
	}
}
