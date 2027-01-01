#!/usr/bin/env bun
/**
 * Cordis boundary & Context isolation gate (ADR 0001 + browser host):
 *
 * 1. Core domain & wire packages (`agent`, `ai`, `wire`, `collab-proto`, `sdk`,
 *    `catalog`) and leaf client packages (`packages/client/*`) must not import
 *    `cordis` (`@deepseek-ai/cordis`, `cordis`, etc.). Browser-side Cordis host
 *    wiring lives solely in `packages/client-core`.
 * 2. None of those guarded packages may declare a `declare module "...cordis..."`
 *    augmentation (such as Host-side `interface Context` merges), which would
 *    silently leak Cordis declarations into shared domain/wire types or leaf
 *    client packages.
 *
 * Uses TypeScript's AST parser so comments and fixture strings never trigger
 * false positives while static imports, `export ... from`, dynamic `import()`,
 * `require()`, `import("...").Type`, and `declare module` are all caught.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { ts } from "ts-morph";

const DEFAULT_ROOT = join(import.meta.dir, "..");
const GUARDED_TOP_PACKAGES = ["agent", "ai", "wire", "collab-proto", "sdk", "catalog"];
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "coverage", ".git"]);
const SOURCE_FILE = /\.(ts|tsx|mts|cts)$/;
const CORDIS_SPECIFIER = /(?:^|\/)cordis(?:$|\/)|@deepseek-ai\/cordis(?:$|\/)|@cordisjs\//i;

export interface CordisViolation {
	rule: "cordis-import" | "cordis-context-augmentation";
	file: string;
	line: number;
	specifier: string;
	detail: string;
}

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
		const path = join(dir, name);
		if (statSync(path).isDirectory()) {
			yield* walkSources(path);
		} else if (SOURCE_FILE.test(name)) {
			yield path;
		}
	}
}

function collectGuardedDirs(root: string): string[] {
	const dirs: string[] = [];
	for (const pkg of GUARDED_TOP_PACKAGES) {
		const dir = join(root, "packages", pkg);
		if (existsSync(dir) && statSync(dir).isDirectory()) dirs.push(dir);
	}
	const clientGroup = join(root, "packages", "client");
	if (existsSync(clientGroup) && statSync(clientGroup).isDirectory()) {
		for (const name of readdirSync(clientGroup)) {
			const dir = join(clientGroup, name);
			if (statSync(dir).isDirectory() && existsSync(join(dir, "package.json"))) {
				dirs.push(dir);
			}
		}
	}
	return dirs.sort();
}

function isCordisSpecifier(specifier: string): boolean {
	return CORDIS_SPECIFIER.test(specifier);
}

/** Parse one TS/TSX source file and return all Cordis import or augmentation violations. */
export function extractCordisViolations(file: string, source: string): CordisViolation[] {
	if (!/cordis/i.test(source)) return [];
	const scriptKind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
	const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, scriptKind);
	const violations: CordisViolation[] = [];

	const lineOf = (node: ts.Node): number => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

	const recordImport = (node: ts.Node, specifier: string): void => {
		if (!isCordisSpecifier(specifier)) return;
		violations.push({
			rule: "cordis-import",
			file,
			line: lineOf(node),
			specifier,
			detail: "domain, wire, and client packages must not import cordis",
		});
	};

	const visit = (node: ts.Node): void => {
		if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
			recordImport(node, node.moduleSpecifier.text);
		} else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
			recordImport(node, node.moduleSpecifier.text);
		} else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
			const expr = node.moduleReference.expression;
			if (ts.isStringLiteral(expr)) recordImport(node, expr.text);
		} else if (ts.isImportTypeNode(node)) {
			const arg = node.argument;
			if (ts.isLiteralTypeNode(arg) && ts.isStringLiteral(arg.literal)) {
				recordImport(node, arg.literal.text);
			}
		} else if (ts.isCallExpression(node) && node.arguments.length >= 1) {
			const first = node.arguments[0];
			const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
			const isRequire = ts.isIdentifier(node.expression) && node.expression.text === "require";
			if ((isDynamicImport || isRequire) && first && ts.isStringLiteral(first)) {
				recordImport(node, first.text);
			}
		} else if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name)) {
			const target = node.name.text;
			if (isCordisSpecifier(target)) {
				violations.push({
					rule: "cordis-context-augmentation",
					file,
					line: lineOf(node),
					specifier: target,
					detail: "Host Cordis Context module augmentation must not live in domain, wire, or client packages",
				});
			}
		}
		ts.forEachChild(node, visit);
	};

	visit(sf);
	return violations;
}

/** Scan every guarded package under `root`. */
function findCordisViolations(root: string = DEFAULT_ROOT): {
	guardedCount: number;
	violations: CordisViolation[];
} {
	const dirs = collectGuardedDirs(root);
	const violations: CordisViolation[] = [];
	for (const dir of dirs) {
		for (const absolute of walkSources(dir)) {
			const rel = toPosix(relative(root, absolute));
			const source = readFileSync(absolute, "utf8");
			violations.push(...extractCordisViolations(rel, source));
		}
	}
	return { guardedCount: dirs.length, violations };
}

function main(): number {
	const root = process.env.CORDIS_BOUNDARY_ROOT ?? DEFAULT_ROOT;
	const { guardedCount, violations } = findCordisViolations(root);
	if (violations.length === 0) {
		console.log(`cordis boundary ok (${guardedCount} guarded packages, 0 cordis imports/augmentations)`);
		return 0;
	}
	console.error(`cordis boundary violations (${violations.length}):`);
	for (const v of violations) {
		console.error(`  [${v.rule}] ${v.file}:${v.line}: ${v.specifier} — ${v.detail}`);
	}
	return 1;
}

if (import.meta.main) process.exit(main());
