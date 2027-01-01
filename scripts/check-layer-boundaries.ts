#!/usr/bin/env bun

/**
 * Gate: enforce one-way runtime layer boundaries inside `packages/coding-agent/src`
 * (`L3 -> L2 -> L1 -> L0`), preventing lower-layer orchestration and execution
 * primitives from introducing new reverse runtime imports into `tools/`, `daemon/`,
 * or `slash-commands/`.
 *
 * Pure `import type` / `export type` statements are erased at runtime and are
 * intentionally ignored. Existing reverse runtime imports are recorded in
 * `scripts/layer-boundaries-baseline.json` per file so the codebase can be
 * cleaned incrementally with zero new regressions.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const DEFAULT_ROOT = join(import.meta.dir, "..");
const SRC_ROOT_REL = "packages/coding-agent/src";
const BASELINE_REL = "scripts/layer-boundaries-baseline.json";
const SOURCE_FILE = /\.(ts|tsx|mts|cts)$/;
const TEST_FILE = /\.(test|spec)\.(ts|tsx|mts|cts)$/;
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "lib", ".git"]);

const LOWER_LAYER_DIRS = new Set(["eval", "irc", "task", "workflow", "utils", "bots"]);
const L0_PURE_FILES = new Set([
	"eval/js/quickjs-core.ts",
	"task/budget-guard.ts",
	"bots/record-id.ts",
	"irc/shared-board.ts",
	"utils/tool-errors.ts",
	"utils/jtd-utils.ts",
	"utils/jtd-to-json-schema.ts",
	"utils/output-schema-validator.ts",
]);

type LayerBoundaryRule = "reverse-to-daemon" | "reverse-to-slash-commands" | "reverse-to-tools" | "l0-core-purity";

interface LayerViolation {
	rule: LayerBoundaryRule;
	file: string;
	specifier: string;
	target: string;
}

type LayerBaseline = Record<string, Record<string, number>>;

function toPosix(value: string): string {
	return value.split(sep).join("/");
}

function* walkSources(dir: string): Generator<string> {
	let entries: string[];
	try {
		entries = readdirSync(dir);
	} catch {
		return;
	}
	for (const name of entries) {
		if (SKIP_DIRS.has(name)) continue;
		const full = join(dir, name);
		if (statSync(full).isDirectory()) {
			yield* walkSources(full);
		} else if (SOURCE_FILE.test(name) && !TEST_FILE.test(name) && !name.endsWith(".d.ts")) {
			yield full;
		}
	}
}

/**
 * Extract relative runtime (value) import/export specifiers from TypeScript source.
 * Ignores `import type ...` and `export type ...` statements as well as imports
 * where every named specifier is prefixed with `type `.
 */
export function extractRuntimeRelativeSpecifiers(source: string): string[] {
	const specifiers = new Set<string>();
	// Strip block comments and line comments to avoid matching examples in JSDoc
	const cleaned = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
	const statements = cleaned.matchAll(/^\s*(?:import|export)\s+(?!type\b)(?:[\s\S]*?\bfrom\s*)?["'](\.[^"']+)["']/gm);
	for (const match of statements) {
		const full = match[0].trim();
		const spec = match[1];
		if (!spec) continue;
		// Skip `import { type Foo, type Bar } from "..."` where every named binding is type-only
		const braceMatch = full.match(/\{([\s\S]*?)\}/);
		if (braceMatch && !/^import\s+[A-Za-z0-9_$*]+\s*,/.test(full)) {
			const items = braceMatch[1]!
				.split(",")
				.map(item => item.trim())
				.filter(Boolean);
			if (items.length > 0 && items.every(item => /^type\s+/.test(item))) {
				continue;
			}
		}
		specifiers.add(spec);
	}
	// Also capture dynamic `import("./...")` and `require("./...")`
	for (const match of cleaned.matchAll(/\b(?:import|require)\(\s*["'](\.[^"']+)["']\s*\)/g)) {
		if (match[1]) specifiers.add(match[1]);
	}
	return [...specifiers];
}

function resolveTargetRel(fileAbs: string, specifier: string, srcRootAbs: string): string | null {
	const resolved = resolve(dirname(fileAbs), specifier);
	const rel = toPosix(relative(srcRootAbs, resolved));
	if (rel.startsWith("..")) return null;
	return rel;
}

function scanLayerViolations(rootDir: string = DEFAULT_ROOT): LayerViolation[] {
	const srcRootAbs = join(rootDir, SRC_ROOT_REL);
	const violations: LayerViolation[] = [];

	for (const fileAbs of walkSources(srcRootAbs)) {
		const fileRel = toPosix(relative(srcRootAbs, fileAbs));
		const topDir = fileRel.split("/")[0] ?? "";
		if (!LOWER_LAYER_DIRS.has(topDir)) continue;

		const source = readFileSync(fileAbs, "utf8");
		const specifiers = extractRuntimeRelativeSpecifiers(source);
		const isL0Pure = L0_PURE_FILES.has(fileRel);

		for (const specifier of specifiers) {
			const targetRel = resolveTargetRel(fileAbs, specifier, srcRootAbs);
			if (!targetRel) continue;
			const targetTop = targetRel.split("/")[0] ?? "";

			if (
				isL0Pure &&
				(targetTop === "tools" ||
					targetTop === "daemon" ||
					targetTop === "workflow" ||
					targetTop === "slash-commands" ||
					targetTop === "session")
			) {
				violations.push({ rule: "l0-core-purity", file: fileRel, specifier, target: targetRel });
				continue;
			}
			if (targetTop === "daemon") {
				violations.push({ rule: "reverse-to-daemon", file: fileRel, specifier, target: targetRel });
			} else if (targetTop === "slash-commands") {
				violations.push({ rule: "reverse-to-slash-commands", file: fileRel, specifier, target: targetRel });
			} else if (targetTop === "tools") {
				violations.push({ rule: "reverse-to-tools", file: fileRel, specifier, target: targetRel });
			}
		}
	}

	return violations.sort(
		(a, b) => a.rule.localeCompare(b.rule) || a.file.localeCompare(b.file) || a.specifier.localeCompare(b.specifier),
	);
}

export function buildBaseline(violations: readonly LayerViolation[]): LayerBaseline {
	const baseline: LayerBaseline = {};
	for (const v of violations) {
		baseline[v.rule] ??= {};
		baseline[v.rule]![v.file] = (baseline[v.rule]![v.file] ?? 0) + 1;
	}
	return baseline;
}

export function checkLayerBoundaries(
	rootDir: string = DEFAULT_ROOT,
	baselineOverride?: LayerBaseline,
): { violations: LayerViolation[]; regressions: LayerViolation[]; totalBaseline: number } {
	const violations = scanLayerViolations(rootDir);
	const baselinePath = join(rootDir, BASELINE_REL);
	const baseline: LayerBaseline =
		baselineOverride ??
		(existsSync(baselinePath) ? (JSON.parse(readFileSync(baselinePath, "utf8")) as LayerBaseline) : {});

	const countsByRuleFile = new Map<string, number>();
	for (const v of violations) {
		const key = `${v.rule}::${v.file}`;
		countsByRuleFile.set(key, (countsByRuleFile.get(key) ?? 0) + 1);
	}

	const regressions: LayerViolation[] = [];
	const seenExceeded = new Set<string>();
	for (const v of violations) {
		const allowed = baseline[v.rule]?.[v.file] ?? 0;
		const actual = countsByRuleFile.get(`${v.rule}::${v.file}`) ?? 0;
		if (actual > allowed && !seenExceeded.has(`${v.rule}::${v.file}::${v.specifier}`)) {
			seenExceeded.add(`${v.rule}::${v.file}::${v.specifier}`);
			regressions.push(v);
		}
	}

	let totalBaseline = 0;
	for (const ruleMap of Object.values(baseline)) {
		for (const count of Object.values(ruleMap)) totalBaseline += count;
	}
	return { violations, regressions, totalBaseline };
}

if (import.meta.main) {
	const writeBaseline = process.argv.includes("--write-baseline");
	const report = process.argv.includes("--report");
	const violations = scanLayerViolations(DEFAULT_ROOT);

	if (writeBaseline) {
		const baseline = buildBaseline(violations);
		writeFileSync(join(DEFAULT_ROOT, BASELINE_REL), `${JSON.stringify(baseline, null, "\t")}\n`, "utf8");
		console.log(`Wrote ${violations.length} baseline entries to ${BASELINE_REL}.`);
		process.exit(0);
	}

	if (report) {
		console.log(`Found ${violations.length} reverse-layer runtime imports across ${SRC_ROOT_REL}:`);
		for (const v of violations) {
			console.log(`  [${v.rule}] ${v.file} -> ${v.specifier} (${v.target})`);
		}
		process.exit(0);
	}

	const { regressions, totalBaseline } = checkLayerBoundaries(DEFAULT_ROOT);
	if (regressions.length > 0) {
		console.error(`Layer boundary check failed (${regressions.length} new reverse-layer runtime import(s)):`);
		for (const r of regressions) {
			console.error(`  - [${r.rule}] ${r.file} -> ${r.specifier} (${r.target})`);
		}
		console.error(
			"Break the cycle by extracting a zero-dependency L0 module or using `import type` / dependency injection.",
		);
		process.exit(1);
	}
	console.log(
		`OK: layer boundaries clean (${violations.length} grandfathered / ${totalBaseline} baseline, 0 new violations).`,
	);
}
