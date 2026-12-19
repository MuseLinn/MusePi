import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { readWorkspacePackages, SPECIAL_SMOKE_PACKAGES, tarballSmokePackages } from "./tarball-packages";

const repoRoot = path.resolve(import.meta.dir, "../..");
const temporaryRoots: string[] = [];

afterEach(async () => {
	await Promise.all(temporaryRoots.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
});

async function writePackage(root: string, dir: string, manifest: Record<string, unknown>): Promise<void> {
	await fs.mkdir(path.join(root, dir), { recursive: true });
	await Bun.write(path.join(root, dir, "package.json"), JSON.stringify(manifest));
}

async function workspaceFixture(): Promise<string> {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-tarball-packages-"));
	temporaryRoots.push(root);
	await Bun.write(
		path.join(root, "package.json"),
		JSON.stringify({ workspaces: ["packages/*", "packages/client/*"] }),
	);
	await writePackage(root, "packages/coding-agent", {
		name: "@w/coding-agent",
		version: "1.0.0",
		dependencies: { "@w/base": "workspace:*", "@w/natives": "workspace:*" },
	});
	await writePackage(root, "packages/client-core", {
		name: "@w/client-core",
		version: "1.0.0",
		private: true,
		dependencies: { "@w/ui": "workspace:*", "@w/base": "workspace:*" },
	});
	await writePackage(root, "packages/base", {
		name: "@w/base",
		version: "1.0.0",
		dependencies: { "@w/util": "workspace:*" },
	});
	await writePackage(root, "packages/util", { name: "@w/util", version: "1.0.0" });
	await writePackage(root, "packages/client/ui", {
		name: "@w/ui",
		version: "1.0.0",
		private: true,
		dependencies: { "@w/client-core": "workspace:*" },
	});
	await writePackage(root, "packages/client/standalone", {
		name: "@w/standalone",
		version: "1.0.0",
		private: true,
	});
	await writePackage(root, "packages/unused", { name: "@w/unused", version: "1.0.0" });
	await writePackage(root, "packages/natives", {
		name: "@w/natives",
		version: "1.0.0",
		dependencies: { "@w/util": "workspace:*" },
	});
	return root;
}

describe("tarball install smoke package discovery", () => {
	it("covers the repo's full smoke closure, including @musepi/library", async () => {
		const packages = await tarballSmokePackages(repoRoot);
		const dirs = packages.map(pkg => pkg.dir);
		const library = packages.find(pkg => pkg.dir === "packages/library");
		const libraryManifest = (await Bun.file(path.join(repoRoot, "packages/library/package.json")).json()) as {
			version: string;
		};
		expect(library).toEqual({
			dir: "packages/library",
			name: "@musepi/library",
			version: libraryManifest.version,
			private: false,
		});
		expect(dirs).not.toContain("packages/coding-agent");
		expect(dirs).not.toContain("packages/natives");
		expect(dirs).not.toContain("packages/scope");
		expect(dirs).not.toContain("packages/musepi-git");
		// Packed even though today's dependency closure does not select it.
		expect(dirs).toContain("packages/client/session-info");

		const workspace = await readWorkspacePackages(repoRoot);
		const byName = new Map<string, string>();
		for (const entry of workspace.values()) {
			if (typeof entry.manifest.name === "string") byName.set(entry.manifest.name, entry.dir);
		}
		const present = new Set(dirs);
		for (const pkg of packages) {
			const entry = workspace.get(pkg.dir);
			expect(entry, pkg.dir).toBeDefined();
			for (const field of ["dependencies", "peerDependencies", "optionalDependencies"] as const) {
				const deps = entry?.manifest[field];
				if (!deps || typeof deps !== "object" || Array.isArray(deps)) continue;
				for (const name of Object.keys(deps)) {
					const dependencyDir = byName.get(name);
					if (!dependencyDir || dependencyDir === pkg.dir) continue;
					if (SPECIAL_SMOKE_PACKAGES.includes(dependencyDir)) continue;
					expect(present.has(dependencyDir), `${pkg.dir} → ${dependencyDir}`).toBe(true);
				}
			}
		}

		// Dependency-first order for the packages that are not part of a cycle.
		const indexOf = new Map(dirs.map((dir, index) => [dir, index]));
		expect(indexOf.get("packages/utils")!).toBeLessThan(indexOf.get("packages/library")!);
		expect(indexOf.get("packages/library")!).toBeLessThan(indexOf.get("packages/client-core")!);
	});

	it("walks the dependency closure, tolerates workspace cycles, and skips special packages", async () => {
		const root = await workspaceFixture();
		const dirs = (await tarballSmokePackages(root)).map(pkg => pkg.dir);
		expect(dirs).toEqual([
			"packages/util",
			"packages/base",
			"packages/client/ui",
			"packages/client-core",
			"packages/client/standalone",
		]);
	});

	it("drives run-ci.sh from the discovered closure instead of a hand list", async () => {
		const script = await Bun.file(path.join(repoRoot, "scripts/install-tests/run-ci.sh")).text();
		expect(script).toContain("scripts/install-tests/tarball-packages.ts");
		expect(script).toContain("tarball-overrides.json");
		expect(script).not.toContain("for pkg in utils wire");
		expect(script).not.toContain("find_tarball");
	});
});
