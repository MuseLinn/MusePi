#!/usr/bin/env bun
/**
 * Unified tool-card carrier & style-debt ratchet gate.
 *
 * Enforces the canonical tool-card carrier contract (documented in
 * `docs/gui/components.md` / `docs/gui/components.zh-CN.md`) across both
 * built-in tool renderers (`packages/client-core/src/tool-render/tools/*.tsx`)
 * and extension tool views (`packages/coding-agent/src/plugins/**\/ui/tool-view.tsx`).
 *
 * Rules (parsed via TypeScript's AST so comments and non-style literals never
 * trigger false positives):
 *
 *   1. `host-boundary-leak`   — tool renderers must stay host-agnostic (no
 *      `node:*`, `@musepi/pi-coding-agent`, or `apps/desktop` imports).
 *   2. `inline-style-chrome`  — JSX `style={{ ... }}` may only carry dynamic
 *      CSS custom properties (`--*`) or `aspectRatio`; layout, spacing, font,
 *      and colour chrome belong in `tool-render.css` (`.tv-*` / `.tr-*`).
 *   3. `hardcoded-color`      — no literal hex / rgb() / hsl() colours in JSX
 *      style values or colour constants; resolve through `--tv-*` tokens.
 *   4. `raw-pre-output`       — built-in renderers must use `<Output>`,
 *      `<CodeBlock>`, or `<ResultText>` from `parts.tsx`; extension tool views
 *      may use `<pre>` only with a `.tv-*` class and no inline `style`.
 *   5. `raw-json-dump`        — no `JSON.stringify(...)` inside tool renderers;
 *      parse structured `details` / text into `KvGrid`, `Row`, `Badges`, `Note`,
 *      or `ResultText` (unknown tools fall back to `generic.tsx`).
 *   6. `non-canonical-class`  — static `className` tokens in tool renderers
 *      must use the `tv-` or `tr-` namespace.
 *   7. `summary-block-element`— `Summary` renders inside `<button class="tv-head">`,
 *      so block-level HTML tags (`div`, `pre`, `p`, `ul`, `ol`, `li`, `table`,
 *      `section`, `article`, `header`, `footer`, `h1`–`h6`) are forbidden.
 *
 * Ratchet-down baseline: existing debt is recorded per file & per rule in
 * `scripts/tool-card-carriers-baseline.json`. The gate fails on ANY new
 * violation or count growth, stays green as debt is paid down, and prompts
 * to tighten the baseline via `--write` when counts shrink.
 *
 *   bun scripts/check-tool-card-carriers.ts            # fail on growth
 *   bun scripts/check-tool-card-carriers.ts --write    # re-record baseline
 *   bun scripts/check-tool-card-carriers.ts --report   # list every site
 *   bun scripts/check-tool-card-carriers.ts --strict   # fail on any violation
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { ts } from "ts-morph";

const ROOT = path.resolve(import.meta.dir, "..");
const BASELINE_PATH = "scripts/tool-card-carriers-baseline.json";

export type CarrierRule =
	| "host-boundary-leak"
	| "inline-style-chrome"
	| "hardcoded-color"
	| "raw-pre-output"
	| "raw-json-dump"
	| "non-canonical-class"
	| "summary-block-element";

export interface CarrierViolation {
	file: string;
	line: number;
	rule: CarrierRule;
	detail: string;
}

export type RuleCounts = Partial<Record<CarrierRule, number>>;
export type FileRuleCounts = Record<string, RuleCounts>;

export interface CarrierBaseline {
	counts: FileRuleCounts;
}

export interface RatchetGrowth {
	file: string;
	rule: CarrierRule;
	count: number;
	allowed: number;
}

export interface RatchetAudit {
	growth: RatchetGrowth[];
	shrinkTotal: number;
	staleEntries: Array<{ file: string; rule: CarrierRule; allowed: number }>;
}

const HOST_LEAK_RE = /^(?:node:|@musepi\/pi-coding-agent(?:$|\/)|(?:\.\.\/)*apps\/desktop(?:$|\/))/;
const CSS_COLOR_LONG_RE = /^(?:#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|(?:rgba?|hsla?)\([^)]*\))$/i;
const CSS_COLOR_SHORT_HEX_RE = /^#[0-9a-fA-F]{3,4}$/i;
const COLOR_VAR_NAME_RE = /(?:color|colour|tint|hex|fill|stroke|accent|bg|fg|border|palette|shade)/i;
const CSS_COLOR_INLINE_RE =
	/(?:#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b|(?:rgba?|hsla?)\([^)]*\))/i;
const ALLOWED_INLINE_STYLE_PROPS = new Set(["aspectRatio"]);
const SUMMARY_BLOCK_TAGS = new Set([
	"div",
	"pre",
	"p",
	"ul",
	"ol",
	"li",
	"table",
	"section",
	"article",
	"header",
	"footer",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6",
]);

function toPosix(value: string): string {
	return value.split(path.sep).join("/");
}

function lineOf(sf: ts.SourceFile, node: ts.Node): number {
	return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function isExtensionToolView(file: string): boolean {
	return /(?:^|\/)packages\/coding-agent\/src\/(?:plugins|extensions)\/.*\/tool-view\.tsx$/.test(file);
}

function isAllowedStylePropertyName(rawName: string): boolean {
	return rawName.startsWith("--") || ALLOWED_INLINE_STYLE_PROPS.has(rawName);
}

function extractPropertyName(prop: ts.ObjectLiteralElementLike, sf: ts.SourceFile): string | null {
	if (ts.isShorthandPropertyAssignment(prop)) {
		return prop.name.text;
	}
	if (!ts.isPropertyAssignment(prop)) return null;
	const name = prop.name;
	if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
		return name.text;
	}
	if (ts.isComputedPropertyName(name)) {
		const expr = unwrapExpression(name.expression);
		if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
			return expr.text;
		}
		return name.expression.getText(sf);
	}
	return null;
}

function unwrapExpression(expr: ts.Expression): ts.Expression {
	let current = expr;
	while (
		ts.isParenthesizedExpression(current) ||
		ts.isAsExpression(current) ||
		ts.isSatisfiesExpression(current) ||
		ts.isNonNullExpression(current)
	) {
		current = current.expression;
	}
	return current;
}

function getJsxAttribute(attrs: ts.JsxAttributes, name: string): ts.JsxAttribute | undefined {
	for (const prop of attrs.properties) {
		if (ts.isJsxAttribute(prop) && ts.isIdentifier(prop.name) && prop.name.text === name) {
			return prop;
		}
	}
	return undefined;
}

function extractStaticStringsFromJsxAttr(attr: ts.JsxAttribute): string[] {
	const init = attr.initializer;
	if (!init) return [];
	if (ts.isStringLiteral(init)) return [init.text];
	if (!ts.isJsxExpression(init) || !init.expression) return [];
	const out: string[] = [];
	const visit = (node: ts.Node): void => {
		if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
			out.push(node.text);
			return;
		}
		if (ts.isTemplateExpression(node)) {
			out.push(node.head.text);
			for (const span of node.templateSpans) {
				out.push(span.literal.text);
				visit(span.expression);
			}
			return;
		}
		ts.forEachChild(node, visit);
	};
	visit(init.expression);
	return out;
}

function hasTvClass(attrs: ts.JsxAttributes): boolean {
	const classAttr = getJsxAttribute(attrs, "className");
	if (!classAttr) return false;
	const parts = extractStaticStringsFromJsxAttr(classAttr)
		.flatMap(s => s.split(/\s+/))
		.filter(Boolean);
	return parts.some(token => token.startsWith("tv-") || token.startsWith("tr-"));
}

function checkHostSpecifier(
	specifier: string,
	sf: ts.SourceFile,
	node: ts.Node,
	file: string,
	violations: CarrierViolation[],
): void {
	if (HOST_LEAK_RE.test(specifier)) {
		violations.push({
			file,
			line: lineOf(sf, node),
			rule: "host-boundary-leak",
			detail: `host-specific import "${specifier}"`,
		});
	}
}

/**
 * Parse a single tool-card renderer file and return all carrier/style violations.
 */
export function collectCarrierViolations(file: string, source: string): CarrierViolation[] {
	const posixFile = toPosix(file);
	const sf = ts.createSourceFile(posixFile, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
	const violations: CarrierViolation[] = [];
	const isExtension = isExtensionToolView(posixFile);

	const checkSummarySubtree = (node: ts.Node): void => {
		if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
			if (ts.isIdentifier(node.tagName)) {
				const tag = node.tagName.text;
				if (SUMMARY_BLOCK_TAGS.has(tag)) {
					violations.push({
						file: posixFile,
						line: lineOf(sf, node),
						rule: "summary-block-element",
						detail: `<${tag}> inside Summary (must stay inline)`,
					});
				}
			}
		}
		ts.forEachChild(node, checkSummarySubtree);
	};

	const visit = (node: ts.Node): void => {
		// 1. Host boundary leak checks (import / export-from / dynamic import / require)
		if (
			(ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
			node.moduleSpecifier &&
			ts.isStringLiteral(node.moduleSpecifier)
		) {
			checkHostSpecifier(node.moduleSpecifier.text, sf, node.moduleSpecifier, posixFile, violations);
		} else if (ts.isCallExpression(node)) {
			if (
				node.expression.kind === ts.SyntaxKind.ImportKeyword &&
				node.arguments.length > 0 &&
				ts.isStringLiteral(node.arguments[0]!)
			) {
				checkHostSpecifier(node.arguments[0]!.text, sf, node.arguments[0]!, posixFile, violations);
			} else if (
				ts.isIdentifier(node.expression) &&
				node.expression.text === "require" &&
				node.arguments.length > 0 &&
				ts.isStringLiteral(node.arguments[0]!)
			) {
				checkHostSpecifier(node.arguments[0]!.text, sf, node.arguments[0]!, posixFile, violations);
			}

			// 5. Raw JSON.stringify dump check
			if (
				ts.isPropertyAccessExpression(node.expression) &&
				ts.isIdentifier(node.expression.expression) &&
				node.expression.expression.text === "JSON" &&
				node.expression.name.text === "stringify"
			) {
				violations.push({
					file: posixFile,
					line: lineOf(sf, node),
					rule: "raw-json-dump",
					detail: "JSON.stringify(...) in tool renderer",
				});
			}
		}

		// 3a. Hardcoded colour constant declarations: `const FOO = "#8a8f98"` / `rgb(...)`
		// Short 3/4-digit hex (e.g. "#123") is only flagged when the binding name is colour-related,
		// so issue/PR numbers like `const issueRef = "#123"` do not false-positive.
		if (ts.isVariableDeclaration(node) && node.initializer) {
			const init = unwrapExpression(node.initializer);
			if (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init)) {
				const raw = init.text.trim();
				const varName = ts.isIdentifier(node.name) ? node.name.text : "";
				const isColorConst =
					CSS_COLOR_LONG_RE.test(raw) || (CSS_COLOR_SHORT_HEX_RE.test(raw) && COLOR_VAR_NAME_RE.test(varName));
				if (isColorConst) {
					violations.push({
						file: posixFile,
						line: lineOf(sf, init),
						rule: "hardcoded-color",
						detail: `literal colour ${JSON.stringify(raw)}`,
					});
				}
			}
		}

		// 7. Summary block-element check
		if (ts.isFunctionDeclaration(node) && node.name?.text === "Summary" && node.body) {
			checkSummarySubtree(node.body);
		} else if (
			ts.isVariableDeclaration(node) &&
			ts.isIdentifier(node.name) &&
			node.name.text === "Summary" &&
			node.initializer &&
			(ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
		) {
			checkSummarySubtree(node.initializer.body);
		} else if (
			ts.isPropertyAssignment(node) &&
			ts.isIdentifier(node.name) &&
			node.name.text === "Summary" &&
			(ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
		) {
			checkSummarySubtree(node.initializer.body);
		}

		// JSX element checks (2, 3b, 4, 6)
		if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
			const tagName = ts.isIdentifier(node.tagName) ? node.tagName.text : null;

			// 4. Raw <pre> output check
			if (tagName === "pre") {
				const styleAttr = getJsxAttribute(node.attributes, "style");
				const allowedExtensionPre = isExtension && hasTvClass(node.attributes) && !styleAttr;
				if (!allowedExtensionPre) {
					violations.push({
						file: posixFile,
						line: lineOf(sf, node),
						rule: "raw-pre-output",
						detail: isExtension
							? "<pre> without .tv-* class (or with inline style); use .tv-out-pre"
							: "raw <pre> in built-in renderer; use <Output>, <CodeBlock>, or <ResultText>",
					});
				}
			}

			// 2 & 3b. Inline style chrome + hardcoded colours inside style={{ ... }}
			const styleAttr = getJsxAttribute(node.attributes, "style");
			if (styleAttr?.initializer && ts.isJsxExpression(styleAttr.initializer) && styleAttr.initializer.expression) {
				const expr = unwrapExpression(styleAttr.initializer.expression);
				if (ts.isObjectLiteralExpression(expr)) {
					const disallowedProps: string[] = [];
					for (const prop of expr.properties) {
						if (ts.isSpreadAssignment(prop)) {
							disallowedProps.push("...spread");
							continue;
						}
						const propName = extractPropertyName(prop, sf);
						if (propName && !isAllowedStylePropertyName(propName)) {
							disallowedProps.push(propName);
						}
						if (ts.isPropertyAssignment(prop)) {
							const val = unwrapExpression(prop.initializer);
							if (
								(ts.isStringLiteral(val) || ts.isNoSubstitutionTemplateLiteral(val)) &&
								CSS_COLOR_INLINE_RE.test(val.text)
							) {
								violations.push({
									file: posixFile,
									line: lineOf(sf, val),
									rule: "hardcoded-color",
									detail: `hardcoded colour in style.${propName ?? "?"}: ${JSON.stringify(val.text)}`,
								});
							}
						}
					}
					if (disallowedProps.length > 0) {
						violations.push({
							file: posixFile,
							line: lineOf(sf, styleAttr),
							rule: "inline-style-chrome",
							detail: `style={{ ${disallowedProps.join(", ")} }}`,
						});
					}
				}
			}

			// 6. Non-canonical className tokens (must be tv-* or tr-*)
			const classAttr = getJsxAttribute(node.attributes, "className");
			if (classAttr?.initializer && ts.isStringLiteral(classAttr.initializer)) {
				const badTokens = classAttr.initializer.text
					.split(/\s+/)
					.filter(Boolean)
					.filter(token => !token.startsWith("tv-") && !token.startsWith("tr-"));
				if (badTokens.length > 0) {
					violations.push({
						file: posixFile,
						line: lineOf(sf, classAttr),
						rule: "non-canonical-class",
						detail: `non-tv/tr class(es): ${badTokens.join(", ")}`,
					});
				}
			}
		}

		ts.forEachChild(node, visit);
	};

	visit(sf);
	return violations;
}

/**
 * Enumerate all built-in tool renderers and extension tool views tracked or
 * newly added in git (respecting .gitignore so `dist/` is never scanned).
 */
export function toolCardSources(root = ROOT): string[] {
	const listed = Bun.spawnSync(
		[
			"git",
			"ls-files",
			"--cached",
			"--others",
			"--exclude-standard",
			"-z",
			"--",
			"packages/client-core/src/tool-render/tools",
			"packages/coding-agent/src/plugins",
			"packages/coding-agent/src/extensions",
		],
		{ cwd: root, stdout: "pipe", stderr: "pipe" },
	);
	return listed.stdout
		.toString()
		.split("\0")
		.map(entry => toPosix(entry.trim()))
		.filter(entry => entry.length > 0)
		.filter(entry => !/\.(test|spec)\.(ts|tsx)$/.test(entry))
		.filter(entry => {
			if (entry.startsWith("packages/client-core/src/tool-render/tools/") && entry.endsWith(".tsx")) {
				return true;
			}
			return isExtensionToolView(entry);
		})
		.filter(entry => fs.existsSync(path.join(root, entry)))
		.sort();
}

export function countByFileAndRule(violations: readonly CarrierViolation[]): FileRuleCounts {
	const counts: FileRuleCounts = {};
	for (const v of violations) {
		const entry = (counts[v.file] ??= {});
		entry[v.rule] = (entry[v.rule] ?? 0) + 1;
	}
	return sortFileRuleCounts(counts);
}

function sortFileRuleCounts(counts: FileRuleCounts): FileRuleCounts {
	const sorted: FileRuleCounts = {};
	for (const file of Object.keys(counts).sort()) {
		const rules = counts[file]!;
		const sortedRules: RuleCounts = {};
		for (const rule of Object.keys(rules).sort() as CarrierRule[]) {
			const n = rules[rule];
			if (typeof n === "number" && n > 0) sortedRules[rule] = n;
		}
		if (Object.keys(sortedRules).length > 0) sorted[file] = sortedRules;
	}
	return sorted;
}

/**
 * Compare live counts against the ratchet-down baseline.
 * - Any file/rule with `current > allowed` is a failure (`growth`).
 * - Any file/rule with `current < allowed` is debt paid down (`shrinkTotal`).
 * - Baseline entries whose file or rule dropped to 0 are listed in `staleEntries`.
 */
export function auditRatchet(counts: FileRuleCounts, baseline: FileRuleCounts): RatchetAudit {
	const growth: RatchetGrowth[] = [];
	const staleEntries: Array<{ file: string; rule: CarrierRule; allowed: number }> = [];
	let shrinkTotal = 0;

	for (const [file, rules] of Object.entries(counts)) {
		const baseRules = baseline[file] ?? {};
		for (const [ruleKey, count] of Object.entries(rules)) {
			const rule = ruleKey as CarrierRule;
			if (typeof count !== "number" || count <= 0) continue;
			const allowed = baseRules[rule] ?? 0;
			if (count > allowed) {
				growth.push({ file, rule, count, allowed });
			}
		}
	}

	for (const [file, baseRules] of Object.entries(baseline)) {
		const liveRules = counts[file] ?? {};
		for (const [ruleKey, allowed] of Object.entries(baseRules)) {
			const rule = ruleKey as CarrierRule;
			if (typeof allowed !== "number" || allowed <= 0) continue;
			const live = liveRules[rule] ?? 0;
			if (live < allowed) {
				shrinkTotal += allowed - live;
				if (live === 0) {
					staleEntries.push({ file, rule, allowed });
				}
			}
		}
	}

	growth.sort((a, b) => a.file.localeCompare(b.file) || a.rule.localeCompare(b.rule));
	staleEntries.sort((a, b) => a.file.localeCompare(b.file) || a.rule.localeCompare(b.rule));
	return { growth, shrinkTotal, staleEntries };
}

function readBaseline(root = ROOT): CarrierBaseline {
	try {
		return JSON.parse(fs.readFileSync(path.join(root, BASELINE_PATH), "utf8")) as CarrierBaseline;
	} catch {
		return { counts: {} };
	}
}

function totalViolations(counts: FileRuleCounts): number {
	let total = 0;
	for (const rules of Object.values(counts)) {
		for (const n of Object.values(rules)) {
			if (typeof n === "number") total += n;
		}
	}
	return total;
}

function main(): void {
	const argv = process.argv.slice(2);
	const write = argv.includes("--write");
	const report = argv.includes("--report");
	const strict = argv.includes("--strict");

	const files = toolCardSources(ROOT);
	const violations = files.flatMap(file =>
		collectCarrierViolations(file, fs.readFileSync(path.join(ROOT, file), "utf8")),
	);
	const counts = countByFileAndRule(violations);

	if (write) {
		const payload: CarrierBaseline = { counts };
		fs.writeFileSync(path.join(ROOT, BASELINE_PATH), `${JSON.stringify(payload, null, "\t")}\n`);
		console.log(
			`tool-card-carriers: recorded ${violations.length} debt site(s) across ${Object.keys(counts).length} file(s) (scanned ${files.length} tool renderer(s))`,
		);
		return;
	}

	if (report) {
		for (const v of violations) {
			console.log(`  ${v.file}:${v.line}  [${v.rule}]  ${v.detail}`);
		}
	}

	if (strict) {
		if (violations.length > 0) {
			console.error(
				`tool-card-carriers (--strict): ${violations.length} violation(s) across ${Object.keys(counts).length} file(s)`,
			);
			for (const v of violations) {
				console.error(`  ${v.file}:${v.line}  [${v.rule}]  ${v.detail}`);
			}
			process.exit(1);
		}
		console.log(`tool-card-carriers (--strict): OK — 0 violations across ${files.length} tool renderer(s)`);
		return;
	}

	const baseline = readBaseline(ROOT).counts;
	const audit = auditRatchet(counts, baseline);
	if (audit.growth.length > 0) {
		console.error(`tool-card-carriers: ${audit.growth.length} file/rule debt counter(s) exceeded baseline`);
		for (const item of audit.growth) {
			console.error(`  ${item.file} [${item.rule}]: ${item.count} site(s), baseline allows ${item.allowed}`);
			const matching = violations.filter(v => v.file === item.file && v.rule === item.rule);
			for (const site of matching.slice(item.allowed)) {
				console.error(`    ${site.file}:${site.line}  ${site.detail}`);
			}
		}
		console.error(
			"\nTool renderers must follow the unified tool-card carrier contract (docs/gui/components.md):" +
				"\n  - Use shared primitives in packages/client-core/src/tool-render/parts.tsx (built-ins) or .tv-* classes (extensions)." +
				"\n  - Avoid inline style={{ ... }} chrome (only --* CSS vars and aspectRatio), literal colours, raw <pre>, and JSON.stringify dumps." +
				"\n  - Keep Summary inline-only and tool renderers host-agnostic.",
		);
		process.exit(1);
	}

	const baselineTotal = totalViolations(baseline);
	const shrinkNote =
		audit.shrinkTotal > 0
			? ` — ${audit.shrinkTotal} debt site(s) cleared below baseline (${baselineTotal} -> ${violations.length}); tighten with \`bun scripts/check-tool-card-carriers.ts --write\``
			: "";
	console.log(
		`tool-card-carriers: OK — ${violations.length} recorded debt site(s) across ${Object.keys(counts).length}/${files.length} tool renderer(s), no growth${shrinkNote}`,
	);
	if (audit.staleEntries.length > 0) {
		for (const entry of audit.staleEntries) {
			console.log(`  cleared baseline entry: ${entry.file} [${entry.rule}] (was ${entry.allowed})`);
		}
	}
}

if (import.meta.main) main();
