/**
 * Workflow definition contract and zero-side-effect project discovery.
 *
 * Scans `.musepi/workflows/*.ts` using `@babel/parser` to extract `name`,
 * `description`, and `argsSchema` statically without executing module top-level
 * code. Modules are imported only when explicitly loaded for execution.
 */
import type { Dirent } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "@babel/parser";
import { isEnoent, isRecord } from "@musepi/pi-utils";
import { loadSandboxedWorkflowFromFile } from "./sandbox";
import { compileWorkflowSchema } from "./schema";
import type {
	WorkflowDefinition,
	WorkflowDiscoveryResult,
	WorkflowDiscoveryWarning,
	WorkflowJsonSchema,
	WorkflowMetadata,
	WorkflowSandboxMode,
} from "./types";

/** Workspace-relative directory scanned for reusable project dynamic workflows. */
export const WORKFLOWS_RELATIVE_DIR = path.join(".musepi", "workflows");

const WORKFLOW_DEFINITION_MARKER = Symbol.for("musepi.dynamicWorkflow.definition");

interface BrandedWorkflowDefinition<TArgs, TOutput> extends WorkflowDefinition<TArgs, TOutput> {
	readonly [WORKFLOW_DEFINITION_MARKER]: true;
}

/**
 * Define a reusable dynamic workflow with validated metadata and optional `argsSchema`.
 */
export function defineWorkflow<TArgs = Record<string, unknown>, TOutput = unknown>(
	definition: WorkflowDefinition<TArgs, TOutput>,
): WorkflowDefinition<TArgs, TOutput> {
	const name = definition.name?.trim();
	if (!name) {
		throw new Error("Workflow definition requires a non-empty `name`.");
	}
	if (typeof definition.run !== "function") {
		throw new Error(`Workflow "${name}" requires a \`run(ctx, args)\` function.`);
	}
	if (definition.argsSchema !== undefined) {
		compileWorkflowSchema(definition.argsSchema);
	}
	const normalized: BrandedWorkflowDefinition<TArgs, TOutput> = {
		[WORKFLOW_DEFINITION_MARKER]: true,
		name,
		description: definition.description?.trim() ?? "",
		...(definition.argsSchema !== undefined ? { argsSchema: definition.argsSchema } : {}),
		run: definition.run,
	};
	return Object.freeze(normalized);
}

/** Type guard checking whether an imported value matches the {@link WorkflowDefinition} contract. */
export function isWorkflowDefinition(value: unknown): value is WorkflowDefinition {
	if (!isRecord(value)) return false;
	if (typeof value.name !== "string" || value.name.trim() === "") return false;
	if (typeof value.run !== "function") return false;
	return true;
}

interface AstNode {
	type: string;
	[key: string]: unknown;
}

function unwrapTypeExpression(node: AstNode | null | undefined): AstNode | null {
	let current = node ?? null;
	while (
		current &&
		(current.type === "TSAsExpression" ||
			current.type === "TSSatisfiesExpression" ||
			current.type === "TSNonNullExpression" ||
			current.type === "TypeCastExpression" ||
			current.type === "ParenthesizedExpression")
	) {
		current = (current.expression as AstNode | undefined) ?? null;
	}
	return current;
}

function readPropertyKey(key: AstNode | null | undefined, computed: boolean): string | undefined {
	if (!key || computed) return undefined;
	if (key.type === "Identifier" && typeof key.name === "string") return key.name;
	if (key.type === "StringLiteral" && typeof key.value === "string") return key.value;
	if (key.type === "NumericLiteral" && typeof key.value === "number") return String(key.value);
	return undefined;
}

/**
 * Evaluate a pure JSON literal AST node without executing any code.
 * Returns `{ ok: false }` for expressions that depend on runtime evaluation.
 */
function evalStaticLiteral(
	rawNode: AstNode | null | undefined,
	constants: ReadonlyMap<string, unknown>,
): { ok: true; value: unknown } | { ok: false } {
	const node = unwrapTypeExpression(rawNode);
	if (!node) return { ok: false };

	switch (node.type) {
		case "StringLiteral":
		case "NumericLiteral":
		case "BooleanLiteral":
			return { ok: true, value: node.value };
		case "NullLiteral":
			return { ok: true, value: null };
		case "Identifier": {
			const name = node.name as string;
			if (constants.has(name)) {
				return { ok: true, value: constants.get(name) };
			}
			return { ok: false };
		}
		case "TemplateLiteral": {
			const expressions = node.expressions as AstNode[] | undefined;
			const quasis = node.quasis as Array<{ value?: { cooked?: string | null; raw?: string } }> | undefined;
			if (expressions && expressions.length > 0) return { ok: false };
			const cooked = quasis?.[0]?.value?.cooked ?? quasis?.[0]?.value?.raw ?? "";
			return { ok: true, value: cooked };
		}
		case "UnaryExpression": {
			const op = node.operator;
			const arg = evalStaticLiteral(node.argument as AstNode, constants);
			if (!arg.ok || typeof arg.value !== "number") return { ok: false };
			if (op === "-") return { ok: true, value: -arg.value };
			if (op === "+") return { ok: true, value: +arg.value };
			return { ok: false };
		}
		case "ArrayExpression": {
			const elements = (node.elements as Array<AstNode | null> | undefined) ?? [];
			const out: unknown[] = [];
			for (const el of elements) {
				if (!el || el.type === "SpreadElement") return { ok: false };
				const evaluated = evalStaticLiteral(el, constants);
				if (!evaluated.ok) return { ok: false };
				out.push(evaluated.value);
			}
			return { ok: true, value: out };
		}
		case "ObjectExpression": {
			const properties = (node.properties as AstNode[] | undefined) ?? [];
			const out: Record<string, unknown> = {};
			for (const prop of properties) {
				if (prop.type !== "ObjectProperty") return { ok: false };
				const key = readPropertyKey(prop.key as AstNode, prop.computed === true);
				if (key === undefined) return { ok: false };
				const evaluated = evalStaticLiteral(prop.value as AstNode, constants);
				if (!evaluated.ok) return { ok: false };
				out[key] = evaluated.value;
			}
			return { ok: true, value: out };
		}
		default:
			return { ok: false };
	}
}

function extractDefinitionObject(
	rawExpr: AstNode | null | undefined,
	constants: ReadonlyMap<string, unknown>,
	objectNodes: ReadonlyMap<string, AstNode>,
): AstNode | null {
	const expr = unwrapTypeExpression(rawExpr);
	if (!expr) return null;
	if (expr.type === "ObjectExpression") return expr;
	if (expr.type === "Identifier" && typeof expr.name === "string") {
		return objectNodes.get(expr.name) ?? null;
	}
	if (expr.type === "CallExpression") {
		const callee = unwrapTypeExpression(expr.callee as AstNode);
		const isDefineCall =
			(callee?.type === "Identifier" && callee.name === "defineWorkflow") ||
			(callee?.type === "MemberExpression" &&
				callee.computed !== true &&
				(callee.property as AstNode | undefined)?.type === "Identifier" &&
				(callee.property as AstNode).name === "defineWorkflow");
		if (isDefineCall) {
			const args = (expr.arguments as AstNode[] | undefined) ?? [];
			return extractDefinitionObject(args[0], constants, objectNodes);
		}
	}
	return null;
}

function extractMetadataFromObjectNode(
	obj: AstNode,
	constants: ReadonlyMap<string, unknown>,
): { name?: string; description?: string; argsSchema?: WorkflowJsonSchema } {
	const properties = (obj.properties as AstNode[] | undefined) ?? [];
	let name: string | undefined;
	let description: string | undefined;
	let argsSchema: WorkflowJsonSchema | undefined;

	for (const prop of properties) {
		if (prop.type !== "ObjectProperty") continue;
		const key = readPropertyKey(prop.key as AstNode, prop.computed === true);
		if (!key) continue;
		if (key === "name") {
			const evaluated = evalStaticLiteral(prop.value as AstNode, constants);
			if (evaluated.ok && typeof evaluated.value === "string") name = evaluated.value.trim();
		} else if (key === "description") {
			const evaluated = evalStaticLiteral(prop.value as AstNode, constants);
			if (evaluated.ok && typeof evaluated.value === "string") description = evaluated.value.trim();
		} else if (key === "argsSchema") {
			const evaluated = evalStaticLiteral(prop.value as AstNode, constants);
			if (evaluated.ok && (typeof evaluated.value === "boolean" || isRecord(evaluated.value))) {
				argsSchema = evaluated.value as WorkflowJsonSchema;
			}
		}
	}

	return { name, description, argsSchema };
}

/**
 * Statically parse TypeScript workflow source to read exported `name`, `description`,
 * and `argsSchema` without evaluating any top-level code.
 */
export function extractWorkflowMetadataFromSource(source: string, filePath: string, stem: string): WorkflowMetadata {
	const ast = parse(source, {
		sourceType: "module",
		plugins: ["typescript"],
		errorRecovery: false,
	});
	const body = (ast.program.body as unknown as AstNode[]) ?? [];
	const constants = new Map<string, unknown>();
	const objectNodes = new Map<string, AstNode>();
	let exportedName: string | undefined;
	let exportedDescription: string | undefined;
	let exportedArgsSchema: WorkflowJsonSchema | undefined;
	let definitionObj: AstNode | null = null;

	const recordDeclaration = (decl: AstNode, isExported: boolean): void => {
		if (decl.type !== "VariableDeclaration") return;
		const declarations = (decl.declarations as AstNode[] | undefined) ?? [];
		for (const item of declarations) {
			const id = item.id as AstNode | undefined;
			if (id?.type !== "Identifier" || typeof id.name !== "string") continue;
			const init = item.init as AstNode | undefined;
			const literal = evalStaticLiteral(init, constants);
			if (literal.ok) {
				constants.set(id.name, literal.value);
				if (isExported) {
					if (id.name === "name" && typeof literal.value === "string") exportedName = literal.value.trim();
					if (id.name === "description" && typeof literal.value === "string") {
						exportedDescription = literal.value.trim();
					}
					if (id.name === "argsSchema" && (typeof literal.value === "boolean" || isRecord(literal.value))) {
						exportedArgsSchema = literal.value as WorkflowJsonSchema;
					}
				}
			}
			const candidateObj = extractDefinitionObject(init, constants, objectNodes);
			if (candidateObj) {
				objectNodes.set(id.name, candidateObj);
				if (isExported && id.name === "workflow" && !definitionObj) {
					definitionObj = candidateObj;
				}
			}
		}
	};

	for (const stmt of body) {
		if (stmt.type === "VariableDeclaration") {
			recordDeclaration(stmt, false);
		} else if (stmt.type === "ExportNamedDeclaration" && stmt.declaration) {
			recordDeclaration(stmt.declaration as AstNode, true);
		} else if (stmt.type === "ExportDefaultDeclaration") {
			const candidate = extractDefinitionObject(stmt.declaration as AstNode, constants, objectNodes);
			if (candidate) {
				definitionObj = candidate;
			}
		}
	}

	const fromObj = definitionObj ? extractMetadataFromObjectNode(definitionObj, constants) : {};
	return {
		name: fromObj.name || exportedName || stem,
		description: fromObj.description ?? exportedDescription ?? "",
		...(fromObj.argsSchema !== undefined
			? { argsSchema: fromObj.argsSchema }
			: exportedArgsSchema !== undefined
				? { argsSchema: exportedArgsSchema }
				: {}),
		filePath,
		stem,
	};
}

function isWorkflowSourceFile(fileName: string): boolean {
	if (!fileName.endsWith(".ts")) return false;
	if (fileName.startsWith("_")) return false;
	if (fileName.endsWith(".d.ts") || fileName.endsWith(".test.ts") || fileName.endsWith(".spec.ts")) return false;
	return true;
}

/**
 * Discover reusable project workflows under `<cwd>/.musepi/workflows/*.ts`
 * without executing any user workflow code.
 */
export async function discoverWorkflows(cwd: string): Promise<WorkflowDiscoveryResult> {
	const dir = path.resolve(cwd, WORKFLOWS_RELATIVE_DIR);
	const workflows: WorkflowMetadata[] = [];
	const warnings: WorkflowDiscoveryWarning[] = [];

	let entries: Dirent[];
	try {
		entries = await fs.readdir(dir, { withFileTypes: true });
	} catch (error) {
		if (isEnoent(error)) {
			return { dir, workflows, warnings };
		}
		throw error;
	}

	for (const entry of entries) {
		if (!entry.isFile() || !isWorkflowSourceFile(entry.name)) continue;
		const filePath = path.join(dir, entry.name);
		const stem = entry.name.slice(0, -3);
		try {
			const source = await Bun.file(filePath).text();
			const metadata = extractWorkflowMetadataFromSource(source, filePath, stem);
			if (metadata.argsSchema !== undefined) {
				compileWorkflowSchema(metadata.argsSchema);
			}
			workflows.push(metadata);
		} catch (error) {
			warnings.push({
				filePath,
				message: error instanceof Error ? error.message : String(error),
			});
		}
	}

	workflows.sort((a, b) => a.name.localeCompare(b.name));
	return { dir, workflows, warnings };
}

/**
 * Dynamically import and validate a workflow module for execution.
 *
 * When `allowedRootDir` is provided, verifies via `fs.realpath` that the target
 * file resolves inside `allowedRootDir` so symlinks or traversal paths cannot
 * escape `.musepi/workflows/`.
 */
export interface LoadWorkflowOptions {
	/** Execution sandbox mode: `"quickjs"` runs inside QuickJS-ng WASM; `"host"` (default) uses native `import()`. */
	sandbox?: WorkflowSandboxMode;
}

export async function loadWorkflow(
	filePath: string,
	allowedRootDir?: string,
	options: LoadWorkflowOptions = {},
): Promise<WorkflowDefinition> {
	const resolvedPath = path.resolve(filePath);
	let importTarget = resolvedPath;
	if (allowedRootDir !== undefined) {
		const realRoot = await fs.realpath(path.resolve(allowedRootDir));
		const realFile = await fs.realpath(resolvedPath);
		const relative = path.relative(realRoot, realFile);
		if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
			throw new Error(
				`Refusing to load workflow outside allowed directory "${realRoot}": "${resolvedPath}" resolves to "${realFile}".`,
			);
		}
		importTarget = realFile;
	}
	const stat = await fs.stat(importTarget);
	const stem = path.basename(importTarget, path.extname(importTarget));

	if (options.sandbox === "quickjs") {
		const source = await Bun.file(importTarget).text();
		const metadata = extractWorkflowMetadataFromSource(source, importTarget, stem);
		return loadSandboxedWorkflowFromFile(importTarget, metadata);
	}

	const moduleUrl = `${pathToFileURL(importTarget).href}?mtime=${Math.trunc(stat.mtimeMs)}`;
	const loaded = (await import(moduleUrl)) as Record<string, unknown>;

	const candidate = loaded.default ?? loaded.workflow;
	if (isWorkflowDefinition(candidate)) {
		return defineWorkflow(candidate);
	}
	if (typeof loaded.run === "function") {
		const name = typeof loaded.name === "string" && loaded.name.trim() ? loaded.name.trim() : stem;
		const description = typeof loaded.description === "string" ? loaded.description.trim() : "";
		const argsSchema =
			typeof loaded.argsSchema === "boolean" || isRecord(loaded.argsSchema)
				? (loaded.argsSchema as WorkflowJsonSchema)
				: undefined;
		return defineWorkflow({
			name,
			description,
			...(argsSchema !== undefined ? { argsSchema } : {}),
			run: loaded.run as WorkflowDefinition["run"],
		});
	}

	throw new Error(
		`Workflow module "${importTarget}" must export a default defineWorkflow(...) or a named \`run(ctx, args)\` function.`,
	);
}

/**
 * Find and load a discovered project workflow by declared `name` or filename `stem`.
 */
export async function findWorkflowByName(
	cwd: string,
	name: string,
	options: LoadWorkflowOptions = {},
): Promise<WorkflowDefinition | undefined> {
	const target = name.trim();
	if (!target) return undefined;
	const { dir, workflows } = await discoverWorkflows(cwd);
	const matched = workflows.find(w => w.name === target) ?? workflows.find(w => w.stem === target);
	if (!matched) return undefined;
	return loadWorkflow(matched.filePath, dir, options);
}
