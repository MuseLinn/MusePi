#!/usr/bin/env bun

/**
 * Gate: keep plugin/host shared modules on one contract.
 *
 * Checks three invariants:
 * 1. Every key in `EXTENSION_HOST_MODULES` is unique and (except self-bound
 *    `slot-host` / `composer`) bound in `apps/desktop/src/lib/host-modules.ts`.
 * 2. Shipped `client-core/src/lib/*` and `apps/desktop/src/plugins/*` code does
 *    not bypass the host module table with `globalThis["__musepi_*"]` or
 *    `Symbol.for("musepi.*")` singletons.
 * 3. Plugin code does not import an unregistered stateful
 *    `client-core/src/lib/*.ts` singleton store (top-level `Map`/`Set` +
 *    `subscribe(` / `listeners`). Register shared stores in
 *    `EXTENSION_HOST_MODULES` instead of bundling duplicate copies.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { EXTENSION_HOST_MODULES } from "../packages/collab-proto/src/extension-host-modules";

const ROOT = join(import.meta.dir, "..");
const SELF_REGISTERED_KEYS = new Set(["slot-host", "composer"]);
const BYPASS_PATTERN = /globalThis\s*\[\s*["']__musepi_|__musepi_[a-z0-9_]+_v\d+__|Symbol\.for\(\s*["']musepi\./;
const STATEFUL_STORE_ALLOWLIST = new Set<string>([
	// Factory module (createRootSelectionStore) — no singleton cross-plugin store.
	"workspace-roots",
]);

function toPosix(value: string): string {
	return value.split(sep).join("/");
}

function walkSources(dir: string, out: string[] = []): string[] {
	if (!existsSync(dir)) return out;
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "test") continue;
		const full = join(dir, entry.name);
		if (entry.isDirectory()) walkSources(full, out);
		else if (/\.(ts|tsx|mts|mjs)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
			out.push(full);
		}
	}
	return out;
}

function main(): void {
	const errors: string[] = [];

	// 1. Contract uniqueness + host binding coverage.
	const seenKeys = new Set<string>();
	const regPaths = new Set<string>();
	const regSpecs = new Set<string>();
	for (const entry of EXTENSION_HOST_MODULES) {
		if (seenKeys.has(entry.key)) {
			errors.push(`duplicate EXTENSION_HOST_MODULES key: "${entry.key}"`);
		}
		seenKeys.add(entry.key);
		if ("path" in entry && entry.path) regPaths.add(entry.path);
		if ("specifier" in entry && entry.specifier) regSpecs.add(entry.specifier);
	}

	const hostModulesFile = join(ROOT, "apps", "desktop", "src", "lib", "host-modules.ts");
	const hostModulesSource = readFileSync(hostModulesFile, "utf8");
	for (const key of seenKeys) {
		if (SELF_REGISTERED_KEYS.has(key)) continue;
		const quoted = new RegExp(`["']${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']\\s*:`);
		const bare = new RegExp(`\\b${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
		if (!quoted.test(hostModulesSource) && !bare.test(hostModulesSource)) {
			errors.push(`host module key "${key}" is not bound in apps/desktop/src/lib/host-modules.ts`);
		}
	}

	// 2. Ban globalThis / Symbol.for singleton bypasses in client-core/lib and desktop plugins.
	const clientCoreLib = join(ROOT, "packages", "client-core", "src", "lib");
	const desktopPlugins = join(ROOT, "apps", "desktop", "src", "plugins");
	for (const file of [...walkSources(clientCoreLib), ...walkSources(desktopPlugins)]) {
		const source = readFileSync(file, "utf8");
		if (BYPASS_PATTERN.test(source)) {
			errors.push(`banned globalThis/Symbol.for singleton bypass in ${toPosix(relative(ROOT, file))}`);
		}
	}

	// 3. Catch plugin imports of unregistered stateful client-core/src/lib/* stores.
	const pluginDirs = [desktopPlugins];
	const clientDir = join(ROOT, "packages", "client");
	if (existsSync(clientDir)) {
		for (const entry of readdirSync(clientDir, { withFileTypes: true })) {
			if (!entry.isDirectory()) continue;
			const pkgJson = join(clientDir, entry.name, "package.json");
			if (!existsSync(pkgJson)) continue;
			try {
				const parsed = JSON.parse(readFileSync(pkgJson, "utf8")) as { musepi?: unknown };
				if (parsed.musepi) pluginDirs.push(join(clientDir, entry.name, "src"));
			} catch {
				// Ignore unreadable package manifests.
			}
		}
	}

	const importedLibs = new Map<string, Set<string>>();
	for (const dir of pluginDirs) {
		for (const file of walkSources(dir)) {
			const source = readFileSync(file, "utf8");
			for (const match of source.matchAll(/from\s+["']([^"']*(?:client-core\/src\/lib\/|\.\.\/lib\/)[^"']+)["']/g)) {
				const spec = match[1].replace(/\.(?:tsx?|m?js)$/, "");
				const libMatch = spec.match(/(?:client-core\/src\/lib\/|\.\.\/lib\/)([^/]+)$/);
				if (!libMatch) continue;
				const libName = libMatch[1];
				if (STATEFUL_STORE_ALLOWLIST.has(libName)) continue;
				if (regSpecs.has(`@musepi/client-core/src/lib/${libName}`) || regPaths.has(`lib/${libName}`)) continue;
				let users = importedLibs.get(libName);
				if (!users) {
					users = new Set<string>();
					importedLibs.set(libName, users);
				}
				users.add(toPosix(relative(ROOT, file)));
			}
		}
	}

	for (const [libName, users] of [...importedLibs.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
		const target = [`${libName}.ts`, `${libName}.tsx`].map(f => join(clientCoreLib, f)).find(existsSync);
		if (!target) continue;
		const code = readFileSync(target, "utf8");
		const looksLikeSharedStore =
			(/^(?:export\s+)?const\s+listeners\s*=\s*new\s+Set\b/m.test(code) || /subscribe\s*\(/.test(code)) &&
			/^(?:export\s+)?(?:const|let)\s+\w+\s*=\s*new\s+(?:Map|Set)\b/m.test(code);
		if (looksLikeSharedStore) {
			errors.push(
				`unregistered stateful client-core lib "${libName}" imported by plugins (${[...users].slice(0, 3).join(", ")})`,
			);
		}
	}

	if (errors.length > 0) {
		for (const err of errors) console.error(`error: ${err}`);
		process.exit(1);
	}
	console.log(`extension host modules ok (${seenKeys.size} keys, 0 bypasses)`);
}

main();
