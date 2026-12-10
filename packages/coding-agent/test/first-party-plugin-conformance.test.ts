/**
 * Track A entry contract: every bundled plugin package ships a **named Cordis
 * entry** — `export const name` plus `apply(ctx)` (or a `Service` subclass) —
 * and registers through the `ctx.*` service namespaces rather than the flat
 * `pi.register*` aliases a facade used to provide.
 *
 * The shape is pinned by test instead of review: a drift fails at load with
 * "exports nothing loadable" and the feature disappears silently, while a flat
 * alias fails only when the code path runs.
 */
import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

const PLUGINS_DIR = path.join(import.meta.dir, "..", "src", "plugins");
/** A flat registration call, including one reached through a `pi` alias. */
const FLAT_REGISTRATION = /(?:^|[^\w.>])(?:pi|ctx)\.register[A-Z]\w*\s*\(/m;
const REMOVED_STATE = /(?:^|[^\w.>])ctx\.state\b/m;
/** The Track B compatibility seam: a Track A plugin must not read or inject it. */
const COMPAT_SEAM = /ctx\.compat\b|from\s*["'][^"']*(?:services\/compat-service|plugins\/compat\/|plugins\/dsh\/)["']/m;
const COMPAT_INJECT = /export const inject = \[([^\]]*)\]/m;

/** Drop comments so prose about an old spelling is not a code finding. */
function stripComments(source: string): string {
	return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/** Every package below `src/plugins`; the category folders are just folders. */
function packageDirs(): string[] {
	const out: string[] = [];
	const walk = (dir: string): void => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			if (!entry.isDirectory() || entry.name === "node_modules" || entry.name === "lib") continue;
			const full = path.join(dir, entry.name);
			if (fs.existsSync(path.join(full, "package.json"))) out.push(full);
			walk(full);
		}
	};
	walk(PLUGINS_DIR);
	return out.sort();
}

interface Manifest {
	musepi?: { extensions?: unknown; components?: unknown };
}

function manifestOf(dir: string): Manifest {
	return JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as Manifest;
}

function declaredEntries(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function typescriptFiles(dir: string, out: string[] = []): string[] {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			if (entry.name !== "node_modules" && entry.name !== "lib") typescriptFiles(full, out);
		} else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
			out.push(full);
		}
	}
	return out;
}

describe("bundled plugin conformance", () => {
	it("covers every package below the category folders", () => {
		// Guards the walk itself: the old version looked one level down, found no
		// package, and passed without checking anything.
		expect(packageDirs().length).toBeGreaterThan(50);
	});

	it("exports a named Cordis entry from every package", () => {
		const offenders: string[] = [];
		for (const dir of packageDirs()) {
			const rel = path.relative(PLUGINS_DIR, dir);
			const manifest = manifestOf(dir);
			const entries = declaredEntries(manifest.musepi?.extensions);
			if (entries.length === 0) {
				offenders.push(`${rel}: manifest declares no plugin entry`);
				continue;
			}
			for (const relEntry of entries) {
				const entryPath = path.resolve(dir, relEntry);
				const file = `${rel}/${relEntry}`;
				if (!fs.existsSync(entryPath)) {
					offenders.push(`${file}: entry file is missing`);
					continue;
				}
				const source = fs.readFileSync(entryPath, "utf8");
				if (!/^export const name = /m.test(source)) offenders.push(`${file}: missing export const name`);
				const hasApply = /^export (async )?function apply\s*\(/m.test(source);
				const hasService = /class\s+\w+\s+extends\s+Service\b/.test(source);
				if (!hasApply && !hasService) offenders.push(`${file}: neither apply(ctx) nor a Service subclass`);
				if (hasApply && !/^export const inject = /m.test(source)) {
					offenders.push(`${file}: missing export const inject`);
				}
				if (hasService && !/^\s*static inject = /m.test(source)) {
					offenders.push(`${file}: Service entry missing static inject`);
				}
				if (/^export default function\b/m.test(source)) {
					offenders.push(`${file}: a default-exported factory is not a Cordis entry`);
				}
			}
			for (const relComponent of declaredEntries(manifest.musepi?.components)) {
				if (!fs.existsSync(path.resolve(dir, relComponent))) {
					offenders.push(`${rel}/${relComponent}: component entry is missing`);
				}
			}
		}
		expect(offenders).toEqual([]);
	});

	it("registers only through the ctx services, never a flat alias", () => {
		const offenders: string[] = [];
		for (const file of typescriptFiles(PLUGINS_DIR)) {
			const code = stripComments(fs.readFileSync(file, "utf8"));
			const where = path.relative(PLUGINS_DIR, file);
			if (FLAT_REGISTRATION.test(code)) offenders.push(`${where}: uses a flat register* alias`);
			if (REMOVED_STATE.test(code)) offenders.push(`${where}: uses ctx.state, which Track A does not expose`);
		}
		expect(offenders).toEqual([]);
	});

	it("never depends on the Track B compat seam", () => {
		// Track A aligns with dsh's cordis plugin system; compat exists to read
		// other hosts' declarations and is read by host diagnostics only. A
		// bundled plugin reaching into it would blur the boundary in the one
		// direction that is supposed to stay closed — and the mount gate already
		// refuses the injection, so the drift would surface at runtime instead of
		// at review.
		const offenders: string[] = [];
		for (const file of typescriptFiles(PLUGINS_DIR)) {
			const code = stripComments(fs.readFileSync(file, "utf8"));
			const where = path.relative(PLUGINS_DIR, file);
			if (COMPAT_SEAM.test(code)) offenders.push(`${where}: reads the compat seam`);
			const injected = COMPAT_INJECT.exec(code)?.[1];
			if (injected?.includes('"compat"')) offenders.push(`${where}: injects compat`);
		}
		expect(offenders).toEqual([]);
	});
});
