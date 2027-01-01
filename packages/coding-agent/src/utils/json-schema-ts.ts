/**
 * Pure JSON Schema to TypeScript type literal renderer.
 *
 * Descriptions are ignored; malformed/unsupported/hostile shapes degrade to
 * `unknown` without throwing. Local `#/$defs` and `#/definitions` references
 * are inlined with cycle and depth guards.
 */

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** Schema nesting depth at which a subtree degrades to `unknown`. */
export const RUN_CODE_SCHEMA_MAX_DEPTH = 5;
/** Above this many enum values the union degrades to the broad type. */
const MAX_ENUM_VALUES = 24;

interface SchemaRenderContext {
	root: unknown;
	maxDepth: number;
	refStack: Set<string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pad(indent: number): string {
	return "  ".repeat(indent);
}

/** Render an object key or tool name: bare when a valid identifier, quoted otherwise. */
export function renderTypeScriptKey(name: string): string {
	return IDENTIFIER.test(name) ? name : JSON.stringify(name);
}

function renderLiteral(value: unknown): string {
	if (typeof value === "string") return JSON.stringify(value);
	if (typeof value === "number" || typeof value === "boolean" || value === null) return String(value);
	return "unknown";
}

function joinUnion(parts: readonly string[]): string {
	const nonNever = parts.filter(part => part !== "never");
	if (nonNever.includes("unknown")) return "unknown";
	const unique: string[] = [];
	const seen = new Set<string>();
	for (const part of nonNever) {
		if (seen.has(part)) continue;
		seen.add(part);
		unique.push(part);
	}
	if (unique.length === 0) return parts.length > 0 ? "never" : "unknown";
	return unique.join(" | ");
}

function hasTopLevelUnionOrIntersection(type: string): boolean {
	let depth = 0;
	for (let index = 0; index < type.length; index++) {
		const ch = type[index];
		if (ch === "{" || ch === "(" || ch === "[" || ch === "<") depth++;
		else if (ch === "}" || ch === ")" || ch === "]" || ch === ">") depth--;
		else if (depth === 0 && (ch === "|" || ch === "&")) return true;
	}
	return false;
}

function decodePointerSegment(segment: string): string {
	try {
		return decodeURIComponent(segment).replaceAll("~1", "/").replaceAll("~0", "~");
	} catch {
		return segment.replaceAll("~1", "/").replaceAll("~0", "~");
	}
}

function resolveLocalRef(ref: string, root: unknown): unknown {
	if (ref === "#") return root;
	if (!ref.startsWith("#/")) return undefined;
	let current: unknown = root;
	for (const rawSegment of ref.slice(2).split("/")) {
		const segment = decodePointerSegment(rawSegment);
		if (Array.isArray(current)) {
			const index = Number(segment);
			if (!Number.isInteger(index) || index < 0 || index >= current.length) return undefined;
			current = current[index];
		} else if (isRecord(current) && Object.hasOwn(current, segment)) {
			current = current[segment];
		} else {
			return undefined;
		}
	}
	return current;
}

function renderArrayType(
	node: Record<string, unknown>,
	depth: number,
	ctx: SchemaRenderContext,
	indent: number,
): string {
	if (Array.isArray(node.prefixItems)) {
		return `[${node.prefixItems.map(item => renderSchemaType(item, depth + 1, ctx, indent + 1)).join(", ")}]`;
	}
	const items = node.items;
	if (items === undefined || items === true) return "unknown[]";
	if (items === false) return "never[]";
	const inner = renderSchemaType(items, depth + 1, ctx, indent + 1);
	if (inner.includes("\n") || hasTopLevelUnionOrIntersection(inner) || inner.length > 40) {
		return `Array<${inner}>`;
	}
	return `${inner}[]`;
}

function renderObjectType(
	node: Record<string, unknown>,
	depth: number,
	ctx: SchemaRenderContext,
	indent: number,
): string {
	const properties = isRecord(node.properties) ? node.properties : undefined;
	const required = new Set(
		Array.isArray(node.required) ? node.required.filter((key): key is string => typeof key === "string") : [],
	);
	const body: string[] = [];
	if (properties) {
		for (const key of Object.keys(properties)) {
			const schema = properties[key];
			const rendered = renderSchemaType(schema, depth + 1, ctx, indent + 1);
			const hasDefault = isRecord(schema) && Object.hasOwn(schema, "default");
			const optional = !required.has(key) || hasDefault;
			body.push(`${pad(indent + 1)}${renderTypeScriptKey(key)}${optional ? "?" : ""}: ${rendered};`);
		}
	}
	const additional = node.additionalProperties;
	if (body.length === 0) {
		if (additional === false) return "{}";
		if (isRecord(additional)) {
			return `Record<string, ${renderSchemaType(additional, depth + 1, ctx, indent)}>`;
		}
		return "Record<string, unknown>";
	}
	const declared = `{\n${body.join("\n")}\n${pad(indent)}}`;
	if (isRecord(additional)) {
		return `${declared} & Record<string, ${renderSchemaType(additional, depth + 1, ctx, indent)}>`;
	}
	if (additional === true) return `${declared} & Record<string, unknown>`;
	return declared;
}

function renderTypeName(
	type: string,
	node: Record<string, unknown>,
	depth: number,
	ctx: SchemaRenderContext,
	indent: number,
): string {
	switch (type) {
		case "string":
			return "string";
		case "integer":
		case "number":
			return "number";
		case "boolean":
			return "boolean";
		case "null":
			return "null";
		case "array":
			return renderArrayType(node, depth, ctx, indent);
		case "object":
			return renderObjectType(node, depth, ctx, indent);
		case "any":
		case "unknown":
			return "unknown";
		default:
			return "unknown";
	}
}

function renderNodeBody(
	node: Record<string, unknown>,
	depth: number,
	ctx: SchemaRenderContext,
	indent: number,
): string {
	if (depth > ctx.maxDepth) return "unknown";

	const ref = node.$ref;
	if (typeof ref === "string") {
		const resolved = resolveLocalRef(ref, ctx.root);
		if (resolved !== undefined && !ctx.refStack.has(ref) && depth <= ctx.maxDepth) {
			ctx.refStack.add(ref);
			try {
				return renderSchemaType(resolved, depth + 1, ctx, indent);
			} finally {
				ctx.refStack.delete(ref);
			}
		}
		return "unknown";
	}

	if (Object.hasOwn(node, "const")) {
		const value = node.const;
		if (typeof value === "string" || typeof value === "number" || typeof value === "boolean" || value === null) {
			return renderLiteral(value);
		}
		return "unknown";
	}

	if (Array.isArray(node.enum)) {
		if (node.enum.length === 0) return "never";
		if (node.enum.length <= MAX_ENUM_VALUES) {
			const literals: string[] = [];
			for (const value of node.enum) {
				const rendered = renderLiteral(value);
				if (rendered === "unknown") return renderByType(node, depth, ctx, indent);
				literals.push(rendered);
			}
			return joinUnion(literals);
		}
		return renderByType(node, depth, ctx, indent);
	}

	const union = Array.isArray(node.anyOf) ? node.anyOf : Array.isArray(node.oneOf) ? node.oneOf : undefined;
	if (union) {
		if (union.length === 0) return "unknown";
		return joinUnion(union.map(variant => renderSchemaType(variant, depth + 1, ctx, indent)));
	}

	if (Array.isArray(node.allOf)) {
		if (node.allOf.length === 0) return "unknown";
		const parts = node.allOf.map(variant => renderSchemaType(variant, depth + 1, ctx, indent));
		const unique = [...new Set(parts)];
		return unique.join(" & ");
	}

	return renderByType(node, depth, ctx, indent);
}

function renderByType(node: Record<string, unknown>, depth: number, ctx: SchemaRenderContext, indent: number): string {
	const type = node.type;
	let rendered: string;
	if (Array.isArray(type)) {
		rendered = joinUnion(type.map(entry => renderTypeName(String(entry), node, depth, ctx, indent)));
	} else if (typeof type === "string") {
		rendered = renderTypeName(type, node, depth, ctx, indent);
	} else if (isRecord(node.properties)) {
		rendered = renderObjectType(node, depth, ctx, indent);
	} else if (node.items !== undefined || Array.isArray(node.prefixItems)) {
		rendered = renderArrayType(node, depth, ctx, indent);
	} else {
		rendered = "unknown";
	}
	if (node.nullable === true && rendered !== "null" && !rendered.split(" | ").includes("null")) {
		rendered = rendered === "unknown" ? "unknown" : `${rendered} | null`;
	}
	return rendered;
}

function renderSchemaType(schema: unknown, depth: number, ctx: SchemaRenderContext, indent: number): string {
	if (schema === true) return "unknown";
	if (schema === false) return "never";
	if (!isRecord(schema)) return "unknown";
	return renderNodeBody(schema, depth, ctx, indent);
}

/**
 * Render one JSON Schema node as a TypeScript type literal. Descriptions are
 * ignored; malformed/unsupported/hostile shapes degrade to `unknown` without
 * throwing. Local `#/$defs` and `#/definitions` references are inlined with
 * cycle and depth guards.
 */
export function jsonSchemaToTsType(schema: unknown, options?: { maxDepth?: number; indent?: number }): string {
	const maxDepth = options?.maxDepth ?? RUN_CODE_SCHEMA_MAX_DEPTH;
	const ctx: SchemaRenderContext = {
		root: schema,
		maxDepth,
		refStack: new Set(),
	};
	return renderSchemaType(schema, 0, ctx, options?.indent ?? 0);
}
