/**
 * Zero-dependency single-pass TS/JS lexical scanner for plugin slot and UI module declarations.
 *
 * Unlike naive regular expressions, this tokenizer strips line/block/JSDoc comments,
 * preserves string/template/regex boundaries (including nested `${...}` depth),
 * skips TypeScript `type` / `interface` declarations, and only extracts literal
 * slot names from actual registration call sites.
 */

import * as fs from "node:fs";
import * as path from "node:path";

export interface SlotScanResult {
	/** Deduplicated literal slot names found at real registration call sites. */
	readonly slots: string[];
	/** Deduplicated local `moduleUrl` values extracted from slot / tool-view registrations. */
	readonly uiModules: string[];
	/** Count of matched registration calls whose slot expression was non-literal / dynamic. */
	readonly dynamicSlotCalls: number;
}

type TokenKind = "ident" | "string" | "template_head" | "template_plain" | "number" | "punct" | "regex";

interface Token {
	readonly kind: TokenKind;
	readonly value: string;
}

const REGEX_PRECEDERS = new Set([
	"(",
	"[",
	"{",
	",",
	";",
	":",
	"=",
	"!",
	"?",
	"&",
	"|",
	"^",
	"~",
	"+",
	"-",
	"*",
	"%",
	"<",
	">",
	"return",
	"throw",
	"case",
	"in",
	"of",
	"typeof",
	"void",
	"delete",
	"new",
	"await",
	"yield",
]);

function isIdentStart(ch: string): boolean {
	const c = ch.charCodeAt(0);
	return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
}

function isIdentPart(ch: string): boolean {
	const c = ch.charCodeAt(0);
	return isIdentStart(ch) || (c >= 48 && c <= 57);
}

function canStartRegex(prev: Token | undefined): boolean {
	if (!prev) return true;
	if (prev.kind === "punct") return REGEX_PRECEDERS.has(prev.value);
	if (prev.kind === "ident") return REGEX_PRECEDERS.has(prev.value);
	return false;
}

function tokenize(source: string): Token[] {
	const tokens: Token[] = [];
	const len = source.length;
	let i = 0;
	const templateBraceStack: number[] = [];
	let braceDepth = 0;

	while (i < len) {
		const ch = source[i]!;

		// Whitespace
		if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "\f" || ch === "\v") {
			i++;
			continue;
		}

		// Comments
		if (ch === "/" && source[i + 1] === "/") {
			i += 2;
			while (i < len && source[i] !== "\n") i++;
			continue;
		}
		if (ch === "/" && source[i + 1] === "*") {
			i += 2;
			while (i < len && !(source[i] === "*" && source[i + 1] === "/")) i++;
			i += 2;
			continue;
		}

		// Template literal continuation when closing `${...}`
		if (
			ch === "}" &&
			templateBraceStack.length > 0 &&
			braceDepth === templateBraceStack[templateBraceStack.length - 1]
		) {
			templateBraceStack.pop();
			braceDepth--;
			i++; // consume `}`
			let content = "";
			let hasExpr = false;
			while (i < len) {
				const tc = source[i]!;
				if (tc === "\\") {
					content += source[i + 1] ?? "";
					i += 2;
					continue;
				}
				if (tc === "`") {
					i++;
					break;
				}
				if (tc === "$" && source[i + 1] === "{") {
					hasExpr = true;
					i += 2;
					braceDepth++;
					templateBraceStack.push(braceDepth);
					break;
				}
				content += tc;
				i++;
			}
			if (hasExpr) tokens.push({ kind: "template_head", value: content });
			else tokens.push({ kind: "ident", value: "__tpl__" });
			continue;
		}

		// String literals
		if (ch === "'" || ch === '"') {
			const quote = ch;
			i++;
			let value = "";
			while (i < len) {
				const sc = source[i]!;
				if (sc === "\\") {
					const next = source[i + 1] ?? "";
					if (next === "n") value += "\n";
					else if (next === "r") value += "\r";
					else if (next === "t") value += "\t";
					else value += next;
					i += 2;
					continue;
				}
				if (sc === quote) {
					i++;
					break;
				}
				value += sc;
				i++;
			}
			tokens.push({ kind: "string", value });
			continue;
		}

		// Template literals
		if (ch === "`") {
			i++;
			let value = "";
			let hasExpr = false;
			while (i < len) {
				const tc = source[i]!;
				if (tc === "\\") {
					value += source[i + 1] ?? "";
					i += 2;
					continue;
				}
				if (tc === "`") {
					i++;
					break;
				}
				if (tc === "$" && source[i + 1] === "{") {
					hasExpr = true;
					i += 2;
					braceDepth++;
					templateBraceStack.push(braceDepth);
					break;
				}
				value += tc;
				i++;
			}
			tokens.push({ kind: hasExpr ? "template_head" : "template_plain", value });
			continue;
		}

		// Regex literal heuristic
		if (ch === "/" && canStartRegex(tokens[tokens.length - 1])) {
			i++;
			let inCharClass = false;
			while (i < len) {
				const rc = source[i]!;
				if (rc === "\\") {
					i += 2;
					continue;
				}
				if (rc === "[") inCharClass = true;
				else if (rc === "]") inCharClass = false;
				else if (rc === "/" && !inCharClass) {
					i++;
					while (i < len && isIdentStart(source[i]!)) i++;
					break;
				} else if (rc === "\n") {
					break;
				}
				i++;
			}
			tokens.push({ kind: "regex", value: "/" });
			continue;
		}

		// Identifiers
		if (isIdentStart(ch)) {
			const start = i;
			i++;
			while (i < len && isIdentPart(source[i]!)) i++;
			tokens.push({ kind: "ident", value: source.slice(start, i) });
			continue;
		}

		// Numbers
		if (ch >= "0" && ch <= "9") {
			const start = i;
			i++;
			while (i < len && (isIdentPart(source[i]!) || source[i] === ".")) i++;
			tokens.push({ kind: "number", value: source.slice(start, i) });
			continue;
		}

		// Optional chaining `?.`
		if (ch === "?" && source[i + 1] === ".") {
			tokens.push({ kind: "punct", value: "?." });
			i += 2;
			continue;
		}

		if (ch === "{") braceDepth++;
		else if (ch === "}" && braceDepth > 0) braceDepth--;

		tokens.push({ kind: "punct", value: ch });
		i++;
	}

	return tokens;
}

function isDot(tok: Token | undefined): boolean {
	return tok?.kind === "punct" && (tok.value === "." || tok.value === "?.");
}

function findMatchingClose(tokens: readonly Token[], openIdx: number, openChar: string, closeChar: string): number {
	let depth = 0;
	for (let i = openIdx; i < tokens.length; i++) {
		const t = tokens[i]!;
		if (t.kind === "punct") {
			if (t.value === openChar) depth++;
			else if (t.value === closeChar) {
				depth--;
				if (depth === 0) return i;
			}
		}
	}
	return -1;
}

/**
 * Split top-level comma-separated argument ranges inside `tokens[openParen+1 .. closeParen-1]`.
 */
function splitTopLevelArgs(tokens: readonly Token[], startIdx: number, endIdx: number): Array<[number, number]> {
	const ranges: Array<[number, number]> = [];
	let paren = 0;
	let brace = 0;
	let bracket = 0;
	let argStart = startIdx;

	for (let i = startIdx; i < endIdx; i++) {
		const t = tokens[i]!;
		if (t.kind === "punct") {
			if (t.value === "(") paren++;
			else if (t.value === ")") paren--;
			else if (t.value === "{") brace++;
			else if (t.value === "}") brace--;
			else if (t.value === "[") bracket++;
			else if (t.value === "]") bracket--;
			else if (t.value === "," && paren === 0 && brace === 0 && bracket === 0) {
				if (i > argStart) ranges.push([argStart, i]);
				argStart = i + 1;
			}
		}
	}
	if (endIdx > argStart) ranges.push([argStart, endIdx]);
	return ranges;
}

/**
 * Extract top-level property values for given keys inside an object literal `{ ... }`.
 */
function extractObjectProps(
	tokens: readonly Token[],
	openBraceIdx: number,
	closeBraceIdx: number,
	keys: ReadonlySet<string>,
): Map<string, { literal: string | null; rawToken?: Token }> {
	const found = new Map<string, { literal: string | null; rawToken?: Token }>();
	const props = splitTopLevelArgs(tokens, openBraceIdx + 1, closeBraceIdx);
	for (const [start, end] of props) {
		if (end - start < 3) continue;
		const keyTok = tokens[start]!;
		const colonTok = tokens[start + 1]!;
		if (colonTok.kind !== "punct" || colonTok.value !== ":") continue;
		const keyName = keyTok.kind === "ident" || keyTok.kind === "string" ? keyTok.value : null;
		if (!keyName || !keys.has(keyName)) continue;

		const valStart = start + 2;
		const valTok = tokens[valStart]!;
		const singleToken = end - valStart === 1;
		if (singleToken && (valTok.kind === "string" || valTok.kind === "template_plain")) {
			found.set(keyName, { literal: valTok.value, rawToken: valTok });
		} else {
			found.set(keyName, { literal: null, rawToken: valTok });
		}
	}
	return found;
}

/**
 * Mark indices belonging to top-level TS `type` / `interface` declarations so they are skipped.
 */
function computeSkippedTypeRanges(tokens: readonly Token[]): Set<number> {
	const skipped = new Set<number>();
	let braceDepth = 0;
	for (let i = 0; i < tokens.length; i++) {
		const t = tokens[i]!;
		if (t.kind === "punct") {
			if (t.value === "{") braceDepth++;
			else if (t.value === "}" && braceDepth > 0) braceDepth--;
			continue;
		}
		if (braceDepth > 0) continue;
		const prev = tokens[i - 1];
		const atDeclStart =
			!prev ||
			(prev.kind === "punct" && (prev.value === ";" || prev.value === "}")) ||
			(prev.kind === "ident" && prev.value === "export");
		if (!atDeclStart || t.kind !== "ident") continue;

		if (t.value === "interface" && tokens[i + 1]?.kind === "ident") {
			// Skip until matching closing brace
			let j = i + 2;
			while (j < tokens.length && !(tokens[j]!.kind === "punct" && tokens[j]!.value === "{")) j++;
			if (j < tokens.length) {
				const close = findMatchingClose(tokens, j, "{", "}");
				if (close > j) {
					for (let k = i; k <= close; k++) skipped.add(k);
					i = close;
				}
			}
		} else if (t.value === "type" && tokens[i + 1]?.kind === "ident") {
			// Ensure it is a TS `type Name = ...` alias (not a variable named `type`).
			let j = i + 2;
			// Skip optional generic params `<...>`
			if (tokens[j]?.kind === "punct" && tokens[j]!.value === "<") {
				const closeG = findMatchingClose(tokens, j, "<", ">");
				if (closeG > j) j = closeG + 1;
			}
			if (tokens[j]?.kind === "punct" && tokens[j]!.value === "=") {
				let p = 0;
				let b = 0;
				let k = j + 1;
				while (k < tokens.length) {
					const kt = tokens[k]!;
					if (kt.kind === "punct") {
						if (kt.value === "(") p++;
						else if (kt.value === ")") p--;
						else if (kt.value === "{") b++;
						else if (kt.value === "}") {
							if (b === 0) break;
							b--;
						} else if (kt.value === ";" && p === 0 && b === 0) {
							break;
						}
					}
					k++;
				}
				for (let m = i; m <= k && m < tokens.length; m++) skipped.add(m);
				i = k;
			}
		}
	}
	return skipped;
}

function collectRelativeImports(tokens: readonly Token[]): string[] {
	const out = new Set<string>();
	for (let i = 0; i < tokens.length; i++) {
		const t = tokens[i]!;
		if (t.kind === "ident" && (t.value === "import" || t.value === "export")) {
			// Look ahead for `from "./..."` within next 64 tokens before `;`
			for (let j = i + 1; j < Math.min(tokens.length, i + 64); j++) {
				const jt = tokens[j]!;
				if (jt.kind === "punct" && jt.value === ";") break;
				if (jt.kind === "ident" && jt.value === "from") {
					const spec = tokens[j + 1];
					if (spec?.kind === "string" && (spec.value.startsWith("./") || spec.value.startsWith("../"))) {
						out.add(spec.value);
					}
					break;
				}
				// Side-effect import `import "./x"`
				if (j === i + 1 && jt.kind === "string" && (jt.value.startsWith("./") || jt.value.startsWith("../"))) {
					out.add(jt.value);
					break;
				}
			}
		}
	}
	return [...out];
}

function resolveContainedPath(baseDir: string, fromFile: string, specifier: string): string | null {
	const root = path.resolve(baseDir);
	const candidateBase = path.resolve(path.dirname(fromFile), specifier);
	const rel = path.relative(root, candidateBase);
	if (rel.startsWith("..") || path.isAbsolute(rel)) return null;
	if (rel.split(/[\\/]/).includes("node_modules")) return null;

	const suffixes = [
		"",
		".ts",
		".tsx",
		".js",
		".jsx",
		".mjs",
		`${path.sep}index.ts`,
		`${path.sep}index.js`,
		`${path.sep}index.mjs`,
	];
	for (const suffix of suffixes) {
		const full = candidateBase + suffix;
		try {
			if (fs.existsSync(full) && fs.statSync(full).isFile()) {
				const fullRel = path.relative(root, full);
				if (
					!fullRel.startsWith("..") &&
					!path.isAbsolute(fullRel) &&
					!fullRel.split(/[\\/]/).includes("node_modules")
				) {
					return full;
				}
			}
		} catch {
			// Skip unreadable candidates.
		}
	}
	return null;
}

const SLOT_KEYS = new Set(["slot", "name", "moduleUrl"]);
const VIEW_KEYS = new Set(["moduleUrl"]);

function scanSingleSource(source: string): {
	slots: Set<string>;
	uiModules: Set<string>;
	dynamicSlotCalls: number;
	imports: string[];
} {
	const tokens = tokenize(source);
	const skipped = computeSkippedTypeRanges(tokens);
	const slots = new Set<string>();
	const uiModules = new Set<string>();
	let dynamicSlotCalls = 0;

	const recordSlotProp = (openBrace: number) => {
		const closeBrace = findMatchingClose(tokens, openBrace, "{", "}");
		if (closeBrace < 0) return;
		const props = extractObjectProps(tokens, openBrace, closeBrace, SLOT_KEYS);
		const slotEntry = props.get("slot") ?? props.get("name");
		if (slotEntry) {
			if (slotEntry.literal !== null && slotEntry.literal.trim() !== "") {
				slots.add(slotEntry.literal.trim());
			} else {
				dynamicSlotCalls++;
			}
		} else {
			dynamicSlotCalls++;
		}
		const mod = props.get("moduleUrl");
		if (mod?.literal && mod.literal.trim() !== "") {
			uiModules.add(mod.literal.trim());
		}
	};

	const recordViewObject = (openBrace: number) => {
		const closeBrace = findMatchingClose(tokens, openBrace, "{", "}");
		if (closeBrace < 0) return;
		const props = extractObjectProps(tokens, openBrace, closeBrace, VIEW_KEYS);
		const mod = props.get("moduleUrl");
		if (mod?.literal && mod.literal.trim() !== "") {
			uiModules.add(mod.literal.trim());
		}
	};

	for (let i = 0; i < tokens.length; i++) {
		if (skipped.has(i)) continue;
		const t = tokens[i]!;

		// Pattern 1: `<obj>.slots.register(...)` / `<obj>.slots.inject(...)`
		if (
			isDot(t) &&
			tokens[i + 1]?.kind === "ident" &&
			tokens[i + 1]!.value === "slots" &&
			isDot(tokens[i + 2]) &&
			tokens[i + 3]?.kind === "ident" &&
			(tokens[i + 3]!.value === "register" || tokens[i + 3]!.value === "inject") &&
			tokens[i + 4]?.kind === "punct" &&
			tokens[i + 4]!.value === "("
		) {
			const method = tokens[i + 3]!.value;
			const openParen = i + 4;
			const closeParen = findMatchingClose(tokens, openParen, "(", ")");
			if (closeParen < 0) continue;
			const args = splitTopLevelArgs(tokens, openParen + 1, closeParen);
			if (args.length === 0) continue;
			const [aStart, aEnd] = args[0]!;
			const first = tokens[aStart]!;
			if (method === "register" && first.kind === "punct" && first.value === "{") {
				recordSlotProp(aStart);
			} else if (aEnd - aStart === 1 && (first.kind === "string" || first.kind === "template_plain")) {
				if (first.value.trim() !== "") slots.add(first.value.trim());
			} else {
				dynamicSlotCalls++;
			}
			i = openParen;
			continue;
		}

		// Pattern 2: `<obj>.registerComponent(...)`
		if (
			isDot(t) &&
			tokens[i + 1]?.kind === "ident" &&
			tokens[i + 1]!.value === "registerComponent" &&
			tokens[i + 2]?.kind === "punct" &&
			tokens[i + 2]!.value === "("
		) {
			const openParen = i + 2;
			const closeParen = findMatchingClose(tokens, openParen, "(", ")");
			if (closeParen < 0) continue;
			const args = splitTopLevelArgs(tokens, openParen + 1, closeParen);
			if (args.length === 0) continue;
			const [aStart] = args[0]!;
			if (tokens[aStart]?.kind === "punct" && tokens[aStart]!.value === "{") {
				recordSlotProp(aStart);
			} else {
				dynamicSlotCalls++;
			}
			i = openParen;
			continue;
		}

		// Pattern 3: `<obj>.tools.registerView("...", { moduleUrl: "..." })`
		if (
			isDot(t) &&
			tokens[i + 1]?.kind === "ident" &&
			tokens[i + 1]!.value === "tools" &&
			isDot(tokens[i + 2]) &&
			tokens[i + 3]?.kind === "ident" &&
			tokens[i + 3]!.value === "registerView" &&
			tokens[i + 4]?.kind === "punct" &&
			tokens[i + 4]!.value === "("
		) {
			const openParen = i + 4;
			const closeParen = findMatchingClose(tokens, openParen, "(", ")");
			if (closeParen < 0) continue;
			const args = splitTopLevelArgs(tokens, openParen + 1, closeParen);
			for (const [aStart] of args) {
				if (tokens[aStart]?.kind === "punct" && tokens[aStart]!.value === "{") {
					recordViewObject(aStart);
				}
			}
			i = openParen;
			continue;
		}

		// Pattern 4: `<obj>.registerToolView(...)`
		if (
			isDot(t) &&
			tokens[i + 1]?.kind === "ident" &&
			tokens[i + 1]!.value === "registerToolView" &&
			tokens[i + 2]?.kind === "punct" &&
			tokens[i + 2]!.value === "("
		) {
			const openParen = i + 2;
			const closeParen = findMatchingClose(tokens, openParen, "(", ")");
			if (closeParen < 0) continue;
			const args = splitTopLevelArgs(tokens, openParen + 1, closeParen);
			for (const [aStart] of args) {
				if (tokens[aStart]?.kind === "punct" && tokens[aStart]!.value === "{") {
					recordViewObject(aStart);
				}
			}
			i = openParen;
		}
	}

	return { slots, uiModules, dynamicSlotCalls, imports: collectRelativeImports(tokens) };
}

/**
 * Scan a plugin entry source string directly (no filesystem I/O).
 */
export function scanSlotSource(source: string): SlotScanResult {
	const result = scanSingleSource(source);
	return {
		slots: [...result.slots],
		uiModules: [...result.uiModules],
		dynamicSlotCalls: result.dynamicSlotCalls,
	};
}

/**
 * Scan an entry file plus up to 1 hop of contained relative imports (max 8 extra files).
 */
export async function scanPluginSlots(entryPath: string, packageRoot?: string): Promise<SlotScanResult> {
	const slots = new Set<string>();
	const uiModules = new Set<string>();
	let dynamicSlotCalls = 0;

	let entrySource = "";
	try {
		entrySource = await Bun.file(entryPath).text();
	} catch {
		return { slots: [], uiModules: [], dynamicSlotCalls: 0 };
	}

	const first = scanSingleSource(entrySource);
	for (const s of first.slots) slots.add(s);
	for (const m of first.uiModules) uiModules.add(m);
	dynamicSlotCalls += first.dynamicSlotCalls;

	const root = packageRoot ?? path.dirname(entryPath);
	const visited = new Set<string>([path.resolve(entryPath)]);
	let hopsFollowed = 0;
	for (const spec of first.imports) {
		if (hopsFollowed >= 8) break;
		const resolved = resolveContainedPath(root, entryPath, spec);
		if (!resolved || visited.has(path.resolve(resolved))) continue;
		visited.add(path.resolve(resolved));
		hopsFollowed++;
		try {
			const subSource = await Bun.file(resolved).text();
			const sub = scanSingleSource(subSource);
			for (const s of sub.slots) slots.add(s);
			for (const m of sub.uiModules) uiModules.add(m);
			dynamicSlotCalls += sub.dynamicSlotCalls;
		} catch {
			// Skip unreadable relative module.
		}
	}

	return {
		slots: [...slots],
		uiModules: [...uiModules],
		dynamicSlotCalls,
	};
}
