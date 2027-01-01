/**
 * Dynamic TypeScript SDK declarations for `run_code` scripts.
 *
 * The model in code-only mode sees only `run_code`'s own schema, so the
 * callable inner tools' parameter shapes are rendered into that tool's
 * description as a `declare const tools` block: one property per callable
 * tool, each a function from its argument object to a Promise. The
 * generator is pure and bounded:
 * - only parameter names, types, optionality, enums/literals and nesting are
 *   emitted — tool descriptions are never copied in;
 * - deep or oversized parameter schemas fall back to
 *   `Record<string, unknown>` while keeping the tool name;
 * - a total character budget degrades lower-priority tools first and never
 *   drops a callable tool name.
 */

import { jsonSchemaToTsType, renderTypeScriptKey, RUN_CODE_SCHEMA_MAX_DEPTH } from "../utils/json-schema-ts";
import { RUN_CODE_ALLOWLIST_SET } from "./run-code-callable";

export { jsonSchemaToTsType, renderTypeScriptKey, RUN_CODE_SCHEMA_MAX_DEPTH };

/** Total declaration budget in characters (names always stay present). */
export const RUN_CODE_DECLARATION_MAX_CHARS = 12_000;
/** Per-tool argument type budget before that tool falls back to a record. */
export const RUN_CODE_TOOL_SIGNATURE_MAX_CHARS = 1_600;

const TOOL_RESULT_TYPE =
	"type ToolCallResult = string | { text: string; details?: unknown; images?: { mimeType: string; data: string }[]; hasError?: boolean };";
const DEGRADED_COMMENT =
	"// Some tool signatures are simplified to Record<string, unknown> to stay within the signature budget; every callable tool is still listed.";

export interface RunCodeToolSignatureSource {
	name: string;
	/** Tool parameters (ArkType/TypeBox/JSON Schema; normalized by the caller or here via JSON Schema shape). */
	parameters?: unknown;
}

export interface RunCodeDeclarationOptions {
	maxChars?: number;
	maxDepth?: number;
	perToolMaxChars?: number;
}

const HIGH_PRIORITY_RUN_CODE_TOOLS = new Set([
	"present",
	"generate_image",
	"inspect_image",
	"widget",
	"generate_video",
	"agnes_video_gen",
]);

function toolPriority(name: string): number {
	if (RUN_CODE_ALLOWLIST_SET.has(name) || HIGH_PRIORITY_RUN_CODE_TOOLS.has(name)) return 0;
	if (name.startsWith("mcp__")) return 2;
	return 1;
}

function renderFallbackEntry(name: string): string {
	return `  ${renderTypeScriptKey(name)}(args: Record<string, unknown>): Promise<ToolCallResult>;`;
}

function renderDetailedEntry(name: string, argsType: string): string {
	return `  ${renderTypeScriptKey(name)}(args: ${argsType}): Promise<ToolCallResult>;`;
}

function assembleDeclaration(entries: readonly string[], degraded: boolean): string {
	const parts = [TOOL_RESULT_TYPE, ""];
	if (degraded) parts.push(DEGRADED_COMMENT, "");
	parts.push("declare const tools: {", ...entries, "};");
	return parts.join("\n");
}

interface ToolRenderState {
	name: string;
	fallback: string;
	detailed: string | undefined;
	argsType: string | undefined;
}

/**
 * Render the `declare const tools` block for the given callable tools.
 * Tools are emitted in lexicographic name order regardless of input order;
 * every input tool appears at least as a `Record<string, unknown>` fallback.
 * The result is bounded by `maxChars` whenever the bare name list fits.
 */
export function renderRunCodeToolsDeclaration(
	tools: readonly RunCodeToolSignatureSource[],
	options: RunCodeDeclarationOptions = {},
): string {
	const maxChars = options.maxChars ?? RUN_CODE_DECLARATION_MAX_CHARS;
	const maxDepth = options.maxDepth ?? RUN_CODE_SCHEMA_MAX_DEPTH;
	const perToolMaxChars = options.perToolMaxChars ?? RUN_CODE_TOOL_SIGNATURE_MAX_CHARS;
	if (tools.length === 0) return "";

	const byName = new Map<string, RunCodeToolSignatureSource>();
	for (const tool of tools) {
		if (!byName.has(tool.name)) byName.set(tool.name, tool);
	}
	const sortedNames = [...byName.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
	const states: ToolRenderState[] = sortedNames.map(name => {
		const source = byName.get(name);
		const fallback = renderFallbackEntry(name);
		let argsType: string | undefined;
		try {
			const rendered = jsonSchemaToTsType(source?.parameters, { maxDepth, indent: 1 });
			if (rendered !== "unknown" && rendered.length <= perToolMaxChars) {
				argsType = rendered;
			}
		} catch {
			argsType = undefined;
		}
		const detailed = argsType !== undefined ? renderDetailedEntry(name, argsType) : undefined;
		return { name, fallback, detailed, argsType };
	});

	// Reserve the degraded comment length up front so enabling it cannot push
	// the total past the budget. The bare fallback list is the floor: names
	// are never dropped even if it alone exceeds maxChars.
	const baseWithoutEntries = assembleDeclaration([], true).length;
	const fallbackTotal =
		baseWithoutEntries + sortedNames.length + states.reduce((sum, state) => sum + state.fallback.length, 0);
	let remaining = Math.max(0, maxChars - fallbackTotal);

	const chosen = new Map<string, string>();
	let degraded = false;
	for (const state of states) chosen.set(state.name, state.fallback);

	const candidates = [...states]
		.filter(state => state.detailed !== undefined && state.detailed !== state.fallback)
		.sort((a, b) => {
			const priority = toolPriority(a.name) - toolPriority(b.name);
			if (priority !== 0) return priority;
			return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
		});
	for (const state of candidates) {
		const detailed = state.detailed;
		if (detailed === undefined) continue;
		const delta = detailed.length - state.fallback.length;
		if (delta <= remaining) {
			chosen.set(state.name, detailed);
			remaining -= Math.max(0, delta);
		} else {
			degraded = true;
		}
	}

	const lines = sortedNames.map(name => chosen.get(name) ?? renderFallbackEntry(name));
	return assembleDeclaration(lines, degraded);
}
