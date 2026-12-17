#!/usr/bin/env bun
/**
 * Workspace packages the tarball install smoke packs as ordinary npm tarballs.
 *
 * The smoke installs a throwaway app from locally packed tarballs with no
 * registry fallback for workspace packages. Every `workspace:*`/`catalog:`
 * dependency inside those tarballs packs as its lockstep version, so a missing
 * override asks the public registry for an unpublished package and fails with
 * a 404. Deriving the pack set from the workspace dependency closure instead
 * of a hand-maintained list keeps a new package (such as `@musepi/library`)
 * from being forgotten here.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { Glob } from "bun";

export interface TarballSmokePackage {
	/** Repository-relative POSIX directory. */
	readonly dir: string;
	readonly name: string;
	readonly version: string;
	readonly private: boolean;
}

interface WorkspaceManifest {
	readonly name?: unknown;
	readonly version?: unknown;
	readonly private?: unknown;
	readonly dependencies?: unknown;
	readonly peerDependencies?: unknown;
	readonly optionalDependencies?: unknown;
}

export interface WorkspaceEntry {
	readonly dir: string;
	readonly manifest: WorkspaceManifest;
}

/**
 * Packages whose tarballs the smoke prepares with a publish-shaped manifest
 * (`@musepi/pi-natives` plus its platform leaf, and `@musepi/pi-coding-agent`),
 * rather than packing the on-repo manifest as-is.
 */
export const SPECIAL_SMOKE_PACKAGES: readonly string[] = ["packages/coding-agent", "packages/natives"];

/** App roots whose tarballs the smoke installs. */
const SMOKE_ROOT_PACKAGES: readonly string[] = ["packages/coding-agent", "packages/client-core"];

const DEPENDENCY_FIELDS = ["dependencies", "peerDependencies", "optionalDependencies"] as const;

function toPosix(value: string): string {
	return value.replaceAll("\\", "/");
}

/** Read every workspace package manifest selected by the root `workspaces`. */
export async function readWorkspacePackages(root: string): Promise<Map<string, WorkspaceEntry>> {
	const rootManifest = JSON.parse(await Bun.file(path.join(root, "package.json")).text()) as {
		workspaces?: unknown;
	};
	const workspaces = rootManifest.workspaces;
	const patterns: unknown[] = Array.isArray(workspaces)
		? workspaces
		: workspaces && typeof workspaces === "object" && Array.isArray((workspaces as { packages?: unknown }).packages)
			? (workspaces as { packages: unknown[] }).packages
			: [];
	const packages = new Map<string, WorkspaceEntry>();
	for (const pattern of patterns) {
		if (typeof pattern !== "string" || pattern.length === 0) continue;
		const manifestPattern = `${pattern.replace(/\/+$/, "")}/package.json`;
		for await (const match of new Glob(manifestPattern).scan(root)) {
			const relative = toPosix(match);
			const dir = path.posix.dirname(relative);
			if (dir === "." || packages.has(dir)) continue;
			const manifestPath = path.join(root, dir, "package.json");
			if (!fs.existsSync(manifestPath)) continue;
			const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as WorkspaceManifest;
			packages.set(dir, { dir, manifest });
		}
	}
	return packages;
}

function dependencyNames(manifest: WorkspaceManifest): string[] {
	const names: string[] = [];
	for (const field of DEPENDENCY_FIELDS) {
		const deps = manifest[field];
		if (!deps || typeof deps !== "object" || Array.isArray(deps)) continue;
		names.push(...Object.keys(deps));
	}
	return names;
}

/**
 * The ordered list of workspace packages to pack normally: the transitive
 * workspace dependency closure of the smoke's app roots (dependencies before
 * dependents), plus every `packages/client/*` subpackage so the private
 * client shell packages' prepack output stays exercised even when the closure
 * does not currently select one.
 */
export async function tarballSmokePackages(root: string): Promise<TarballSmokePackage[]> {
	const workspace = await readWorkspacePackages(root);
	const byName = new Map<string, string>();
	for (const [dir, entry] of workspace) {
		if (typeof entry.manifest.name === "string") byName.set(entry.manifest.name, dir);
	}

	const ordered: TarballSmokePackage[] = [];
	const visited = new Set<string>();
	// Workspace packages can depend on each other circularly (private client
	// packages and client-core both list each other), so this is a plain
	// post-order walk that tolerates back-edges rather than a strict sort.
	const visit = (dir: string): void => {
		if (visited.has(dir)) return;
		const entry = workspace.get(dir);
		if (!entry) throw new Error(`tarball smoke: workspace package not found: ${dir}`);
		visited.add(dir);
		for (const name of dependencyNames(entry.manifest)) {
			const dependencyDir = byName.get(name);
			if (dependencyDir !== undefined) visit(dependencyDir);
		}
		if (SPECIAL_SMOKE_PACKAGES.includes(dir)) return;
		ordered.push({
			dir,
			name: typeof entry.manifest.name === "string" ? entry.manifest.name : dir,
			version: typeof entry.manifest.version === "string" ? entry.manifest.version : "",
			private: entry.manifest.private === true,
		});
	};

	for (const rootDir of SMOKE_ROOT_PACKAGES) visit(rootDir);
	const clientSubpackages = [...workspace.keys()].filter(dir => dir.startsWith("packages/client/")).sort();
	for (const dir of clientSubpackages) visit(dir);
	return ordered;
}

if (import.meta.main) {
	const root = path.resolve(import.meta.dir, "..", "..");
	const packages = await tarballSmokePackages(root);
	for (const pkg of packages) console.log(pkg.dir);
}
