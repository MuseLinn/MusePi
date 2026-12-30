/**
 * Fast static preflight for `run_code` scripts:
 * - parses leading `// @script: {...}` directive without shifting line numbers;
 * - validates JS/TS syntax before spinning up a worker;
 * - rejects statically known `tools.<name>()` / `tools["name"]()` calls outside
 *   the callable set (including `tool.*` alias, internal bridges, `run_code`,
 *   and `wait_for_script`) with closest-name and `Expected signature:` hints.
 *
 * Dynamic computed keys (`tools[expr]`) and shadowed local `tools`/`tool`
 * bindings are skipped so valid code never triggers false positives.
 */

import type * as BabelParser from "@babel/parser";
import type { BotCodeMode } from "../bots/store";
import { EVAL_INTERNAL_BRIDGE_NAMES } from "../eval/bridge-names";
import { isRunCodeToolNameAllowed, RUN_CODE_TOOL_ALLOWLIST } from "./run-code-callable";

const DIRECTIVE_LINE_RE = /^\/\/[ \t]*@script:[ \t]*(.*)$/;

export interface ScriptDirectiveResult {
	ok: boolean;
	code: string;
	startInBackground: boolean;
	error?: string;
}

/**
 * Extract an optional leading `// @script: {"startInBackground": true}` comment
 * directive. Only empty lines may precede the directive. The directive comment
 * text is erased while keeping its trailing newline intact so subsequent line
 * numbers never shift.
 */
export function parseScriptDirective(rawCode: string): ScriptDirectiveResult {
	let pos = 0;
	while (pos < rawCode.length) {
		const nlIdx = rawCode.indexOf("\n", pos);
		const lineEnd = nlIdx === -1 ? rawCode.length : nlIdx;
		const rawLine = rawCode.slice(pos, lineEnd);
		const trimmed = rawLine.trim();
		if (trimmed.length === 0) {
			if (nlIdx === -1) break;
			pos = nlIdx + 1;
			continue;
		}
		const match = DIRECTIVE_LINE_RE.exec(trimmed);
		if (!match) break;
		const payloadText = match[1]?.trim() ?? "";
		let parsed: unknown;
		try {
			parsed = JSON.parse(payloadText);
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			return {
				ok: false,
				code: rawCode,
				startInBackground: false,
				error: `Invalid @script directive JSON on line ${countLine(rawCode, pos)}: ${msg}`,
			};
		}
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			return {
				ok: false,
				code: rawCode,
				startInBackground: false,
				error: `Invalid @script directive on line ${countLine(rawCode, pos)}: expected a JSON object.`,
			};
		}
		const record = parsed as Record<string, unknown>;
		if (record.startInBackground !== undefined && typeof record.startInBackground !== "boolean") {
			return {
				ok: false,
				code: rawCode,
				startInBackground: false,
				error: `Invalid @script directive on line ${countLine(rawCode, pos)}: "startInBackground" must be a boolean.`,
			};
		}
		// Erase comment text only; keep any trailing \r and \n so line numbers never shift.
		const keepTrailingCr = rawLine.endsWith("\r") ? "\r" : "";
		const stripped = rawCode.slice(0, pos) + keepTrailingCr + rawCode.slice(lineEnd);
		return {
			ok: true,
			code: stripped,
			startInBackground: record.startInBackground === true,
		};
	}
	return { ok: true, code: rawCode, startInBackground: false };
}

function countLine(text: string, offset: number): number {
	let line = 1;
	for (let i = 0; i < offset; i++) {
		if (text.charCodeAt(i) === 10) line++;
	}
	return line;
}

export interface RunCodePreflightOptions {
	mode: BotCodeMode;
	callableNames?: ReadonlySet<string>;
	/** Return a compact TS argument type string for a candidate tool name, if available. */
	getSignature?: (name: string) => string | undefined;
}

export type RunCodePreflightResult =
	| { ok: true; code: string; startInBackground: boolean }
	| { ok: false; code: string; startInBackground: boolean; error: string };

let babelParser: typeof BabelParser | undefined;

async function loadBabelParser(): Promise<typeof BabelParser> {
	if (!babelParser) {
		babelParser = await import("@babel/parser");
	}
	return babelParser;
}

interface AstLoc {
	start?: { line: number; column: number };
}

interface AstNode {
	type: string;
	loc?: AstLoc;
	[key: string]: unknown;
}

function collectPatternBindings(pattern: unknown, out: Set<string>): void {
	if (!pattern || typeof pattern !== "object") return;
	const node = pattern as AstNode;
	switch (node.type) {
		case "Identifier":
			if (node.name === "tools" || node.name === "tool") out.add(node.name);
			return;
		case "ObjectPattern":
			if (Array.isArray(node.properties)) {
				for (const prop of node.properties) collectPatternBindings(prop, out);
			}
			return;
		case "ObjectProperty":
		case "Property":
			collectPatternBindings(node.value, out);
			return;
		case "ArrayPattern":
			if (Array.isArray(node.elements)) {
				for (const el of node.elements) collectPatternBindings(el, out);
			}
			return;
		case "AssignmentPattern":
			collectPatternBindings(node.left, out);
			return;
		case "RestElement":
			collectPatternBindings(node.argument, out);
			return;
		case "TSParameterProperty":
			collectPatternBindings(node.parameter, out);
			return;
	}
}

function collectDirectBlockBindings(statements: unknown[]): Set<string> {
	const out = new Set<string>();
	for (const raw of statements) {
		if (!raw || typeof raw !== "object") continue;
		const stmt = raw as AstNode;
		if (stmt.type === "VariableDeclaration" && Array.isArray(stmt.declarations)) {
			if (stmt.kind === "let" || stmt.kind === "const") {
				for (const decl of stmt.declarations) {
					if (decl && typeof decl === "object") collectPatternBindings((decl as AstNode).id, out);
				}
			}
		} else if (stmt.type === "FunctionDeclaration" || stmt.type === "ClassDeclaration") {
			collectPatternBindings(stmt.id, out);
		}
	}
	return out;
}

function collectHoistedVarBindings(root: unknown, out: Set<string>): void {
	if (!root || typeof root !== "object") return;
	if (Array.isArray(root)) {
		for (const item of root) collectHoistedVarBindings(item, out);
		return;
	}
	const node = root as AstNode;
	if (
		node.type === "FunctionDeclaration" ||
		node.type === "FunctionExpression" ||
		node.type === "ArrowFunctionExpression" ||
		node.type === "ObjectMethod" ||
		node.type === "ClassMethod" ||
		node.type === "ClassPrivateMethod"
	) {
		return;
	}
	if (node.type === "VariableDeclaration" && node.kind === "var" && Array.isArray(node.declarations)) {
		for (const decl of node.declarations) {
			if (decl && typeof decl === "object") collectPatternBindings((decl as AstNode).id, out);
		}
		return;
	}
	for (const key in node) {
		if (key === "loc" || key === "extra" || key === "range") continue;
		if (key === "leadingComments" || key === "trailingComments" || key === "innerComments") continue;
		const val = node[key];
		if (val && typeof val === "object") collectHoistedVarBindings(val, out);
	}
}

function extractStaticToolCall(node: AstNode): { name: string; loc?: AstLoc } | null {
	if (node.type !== "CallExpression" && node.type !== "OptionalCallExpression") return null;
	const callee = node.callee;
	if (!callee || typeof callee !== "object") return null;
	const member = callee as AstNode;
	if (member.type !== "MemberExpression" && member.type !== "OptionalMemberExpression") return null;
	const obj = member.object;
	if (!obj || typeof obj !== "object") return null;
	const objNode = obj as AstNode;
	if (objNode.type !== "Identifier" || (objNode.name !== "tools" && objNode.name !== "tool")) return null;
	const prop = member.property;
	if (!prop || typeof prop !== "object") return null;
	const propNode = prop as AstNode;
	if (member.computed !== true) {
		if (propNode.type === "Identifier" && typeof propNode.name === "string") {
			return { name: propNode.name, loc: member.loc ?? node.loc };
		}
		return null;
	}
	if (propNode.type === "StringLiteral" && typeof propNode.value === "string") {
		return { name: propNode.value, loc: member.loc ?? node.loc };
	}
	if (
		propNode.type === "TemplateLiteral" &&
		Array.isArray(propNode.expressions) &&
		propNode.expressions.length === 0 &&
		Array.isArray(propNode.quasis) &&
		propNode.quasis.length === 1
	) {
		const quasi = propNode.quasis[0] as { value?: { cooked?: string | null } } | undefined;
		if (typeof quasi?.value?.cooked === "string") {
			return { name: quasi.value.cooked, loc: member.loc ?? node.loc };
		}
	}
	// Dynamic computed key (`tools[expr]`): never flag statically.
	return null;
}

function isShadowed(scopes: ReadonlyArray<ReadonlySet<string>>, name: string): boolean {
	for (let i = scopes.length - 1; i >= 0; i--) {
		if (scopes[i]?.has(name)) return true;
	}
	return false;
}

function levenshtein(a: string, b: string): number {
	if (a === b) return 0;
	if (a.length === 0) return b.length;
	if (b.length === 0) return a.length;
	let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		const curr = [i];
		for (let j = 1; j <= b.length; j++) {
			const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
			curr.push(Math.min(curr[j - 1]! + 1, prev[j]! + 1, prev[j - 1]! + cost));
		}
		prev = curr;
	}
	return prev[b.length]!;
}

function findClosestToolName(target: string, candidates: Iterable<string>): string | undefined {
	const lower = target.toLowerCase();
	let bestName: string | undefined;
	let bestDist = Infinity;
	const maxDist = Math.max(2, Math.floor(target.length * 0.45));
	for (const candidate of candidates) {
		const dist = levenshtein(lower, candidate.toLowerCase());
		if (dist < bestDist && dist <= maxDist) {
			bestDist = dist;
			bestName = candidate;
		}
	}
	if (bestName) return bestName;
	for (const candidate of candidates) {
		if (candidate.toLowerCase().includes(lower) || lower.includes(candidate.toLowerCase())) {
			return candidate;
		}
	}
	return undefined;
}

function formatLoc(loc: AstLoc | undefined): string {
	const start = loc?.start;
	if (!start) return "";
	return ` at line ${start.line}:${start.column + 1}`;
}

function buildInvalidToolMessage(name: string, loc: AstLoc | undefined, options: RunCodePreflightOptions): string {
	const where = formatLoc(loc);
	if (EVAL_INTERNAL_BRIDGE_NAMES.has(name)) {
		return `Invalid tool call "tools.${name}()"${where}: "${name}" is eval-internal machinery and is not callable inside run_code. Expected signature: call the underlying session tool name declared on tools.`;
	}
	if (name === "run_code") {
		return `Invalid tool call "tools.run_code()"${where}: "run_code" cannot be called recursively inside run_code.`;
	}
	if (name === "wait_for_script") {
		return `Invalid tool call "tools.wait_for_script()"${where}: call wait_for_script directly instead of inside run_code.`;
	}
	const candidates = options.callableNames ? [...options.callableNames] : [...RUN_CODE_TOOL_ALLOWLIST];
	const closest = findClosestToolName(name, candidates);
	const parts: string[] = [`Invalid tool call "tools.${name}()"${where}: not callable in ${options.mode} mode.`];
	if (closest) {
		parts.push(`Did you mean "tools.${closest}"?`);
		const sig = options.getSignature?.(closest);
		if (sig) {
			parts.push(`Expected signature: tools.${closest}(args: ${sig})`);
		} else {
			parts.push(`Expected signature: check tools.${closest} in the declared tools block.`);
		}
	} else {
		const sample = candidates.slice(0, 12).join(", ");
		const suffix = candidates.length > 12 ? `, … (${candidates.length} total)` : "";
		parts.push(`Expected signature: call one of ${sample}${suffix} from the declared tools block.`);
	}
	return parts.join(" ");
}

function checkStaticCalls(ast: AstNode, options: RunCodePreflightOptions): string | undefined {
	const scopes: Set<string>[] = [];

	const isCallable = (name: string): boolean => {
		if (EVAL_INTERNAL_BRIDGE_NAMES.has(name)) return false;
		if (name === "run_code" || name === "wait_for_script") return false;
		if (options.callableNames) return options.callableNames.has(name);
		return isRunCodeToolNameAllowed(name, options.mode);
	};

	const visit = (value: unknown): string | undefined => {
		if (!value || typeof value !== "object") return undefined;
		if (Array.isArray(value)) {
			for (const item of value) {
				const err = visit(item);
				if (err) return err;
			}
			return undefined;
		}
		const node = value as AstNode;
		if (typeof node.type !== "string") return undefined;

		let pushedScope = false;
		if (node.type === "Program" && Array.isArray(node.body)) {
			const scope = new Set<string>();
			collectHoistedVarBindings(node.body, scope);
			for (const k of collectDirectBlockBindings(node.body)) scope.add(k);
			scopes.push(scope);
			pushedScope = true;
		} else if (
			node.type === "FunctionDeclaration" ||
			node.type === "FunctionExpression" ||
			node.type === "ArrowFunctionExpression" ||
			node.type === "ObjectMethod" ||
			node.type === "ClassMethod" ||
			node.type === "ClassPrivateMethod"
		) {
			const scope = new Set<string>();
			if (node.id) collectPatternBindings(node.id, scope);
			if (Array.isArray(node.params)) {
				for (const param of node.params) collectPatternBindings(param, scope);
			}
			if (node.body) collectHoistedVarBindings(node.body, scope);
			scopes.push(scope);
			pushedScope = true;
		} else if (node.type === "BlockStatement" && Array.isArray(node.body)) {
			scopes.push(collectDirectBlockBindings(node.body));
			pushedScope = true;
		} else if (node.type === "CatchClause") {
			const scope = new Set<string>();
			if (node.param) collectPatternBindings(node.param, scope);
			scopes.push(scope);
			pushedScope = true;
		} else if (
			(node.type === "ForStatement" || node.type === "ForInStatement" || node.type === "ForOfStatement") &&
			(node.init || node.left)
		) {
			const scope = new Set<string>();
			const header = (node.init ?? node.left) as AstNode;
			if (
				header.type === "VariableDeclaration" &&
				(header.kind === "let" || header.kind === "const") &&
				Array.isArray(header.declarations)
			) {
				for (const decl of header.declarations) {
					if (decl && typeof decl === "object") collectPatternBindings((decl as AstNode).id, scope);
				}
			}
			scopes.push(scope);
			pushedScope = true;
		}

		try {
			const call = extractStaticToolCall(node);
			if (call) {
				const objName = ((node.callee as AstNode).object as AstNode).name as string;
				if (!isShadowed(scopes, objName) && !isCallable(call.name)) {
					return buildInvalidToolMessage(call.name, call.loc, options);
				}
			}
			for (const key in node) {
				if (key === "loc" || key === "extra" || key === "range") continue;
				if (key === "leadingComments" || key === "trailingComments" || key === "innerComments") continue;
				// Type positions never invoke runtime tools.
				if (key === "typeAnnotation" || key === "typeParameters" || key === "returnType") continue;
				const val = node[key];
				if (val && typeof val === "object") {
					const err = visit(val);
					if (err) return err;
				}
			}
			return undefined;
		} finally {
			if (pushedScope) scopes.pop();
		}
	};

	return visit(ast);
}

/**
 * Validate a `run_code` script statically before spawning or dispatching to a
 * JS worker. Returns the directive-stripped source (line numbers preserved) and
 * whether background execution was requested.
 */
export async function preflightRunCode(
	rawCode: string,
	options: RunCodePreflightOptions,
): Promise<RunCodePreflightResult> {
	const directive = parseScriptDirective(rawCode);
	if (!directive.ok) {
		return {
			ok: false,
			code: directive.code,
			startInBackground: false,
			error: directive.error ?? "Invalid @script directive.",
		};
	}
	const { parse } = await loadBabelParser();
	let ast: AstNode;
	try {
		const parsed = parse(directive.code, {
			sourceType: "module",
			allowAwaitOutsideFunction: true,
			allowReturnOutsideFunction: true,
			allowImportExportEverywhere: true,
			allowNewTargetOutsideFunction: true,
			allowSuperOutsideMethod: true,
			allowUndeclaredExports: true,
			errorRecovery: false,
			plugins: ["typescript"],
		});
		ast = parsed.program as unknown as AstNode;
	} catch (error) {
		const loc = (error as { loc?: { line: number; column: number } }).loc;
		const where = loc ? ` at line ${loc.line}:${loc.column + 1}` : "";
		const msg = error instanceof Error ? error.message : String(error);
		return {
			ok: false,
			code: directive.code,
			startInBackground: directive.startInBackground,
			error: `Syntax error in run_code script${where}: ${msg}`,
		};
	}

	const callError = checkStaticCalls(ast, options);
	if (callError) {
		return {
			ok: false,
			code: directive.code,
			startInBackground: directive.startInBackground,
			error: callError,
		};
	}

	return {
		ok: true,
		code: directive.code,
		startInBackground: directive.startInBackground,
	};
}
