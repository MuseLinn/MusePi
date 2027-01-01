/**
 * `tools` as a Cordis service.
 *
 * Plugins reach `ctx.tools.register(…)` on the Cordis context: a registration
 * belongs to the fiber that made it, so `ctx.effect` reclaims it when that
 * plugin unloads, and a registration cannot outlive the plugin that made it.
 *
 * Supports both native MusePi `ToolDefinition` entries and portable canonical
 * tool definitions (`{ name, description, parameters, output: { schema, render }, execute(args, exec), guidance? }`).
 *
 * **One instance serves every plugin.** Cordis binds `this.ctx` to the RESOLVING fiber when a
 * service is injected, so `this.ctx` names the caller.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import type { ImageContent, TextContent, TSchema } from "@musepi/pi-ai";
import type { ExtensionPromptSection, ToolDefinition } from "../../extensions/types";
import { pluginOf } from "./plugin-carrier";
import { type PromptSectionOrderName, resolvePromptSectionOrder } from "./system-prompt-service";

/** Provider registration body a tool definition carries. */
export interface ToolDefinitionLike {
	readonly name: string;
}

/** Execution context supplied to a portable canonical tool body. */
export interface CanonicalToolRunContext {
	readonly callId: string;
	readonly signal?: AbortSignal;
	readonly cwd?: string;
}

/** Content block emitted by a canonical tool's `output.render()`. */
export type CanonicalContentBlock =
	| { readonly type: "text"; readonly text: string }
	| { readonly type: "image"; readonly data: string; readonly mimeType: string }
	| { readonly type: string; readonly [key: string]: unknown };

/** Output schema & renderer contract for a portable canonical tool. */
export interface CanonicalToolOutputDefinition {
	readonly schema: Record<string, unknown>;
	render(args: unknown, value: unknown): readonly CanonicalContentBlock[];
	presentationMeta?(args: unknown, value: unknown): unknown;
}

/** Optional system-prompt guidance coupled to a portable canonical tool. */
export interface CanonicalToolGuidance {
	readonly section?: string;
	readonly order: PromptSectionOrderName | number;
	readonly text: string | ((available: readonly string[]) => string);
	readonly retirement?: string;
}

/** Portable canonical tool definition bridged into MusePi's native tool registry. */
export interface CanonicalToolDefinition {
	readonly name: string;
	readonly label?: string;
	readonly description: string;
	readonly parameters: Record<string, unknown>;
	readonly output: CanonicalToolOutputDefinition;
	readonly guidance?: CanonicalToolGuidance;
	readonly timeoutMs?: number;
	execute(args: unknown, exec: CanonicalToolRunContext): Promise<unknown>;
}

/** Whether `tool` follows the portable canonical tool contract (`output.render` + 2-arg `execute`). */
export function isCanonicalToolDefinition(tool: unknown): tool is CanonicalToolDefinition {
	if (typeof tool !== "object" || tool === null) return false;
	const candidate = tool as Partial<CanonicalToolDefinition>;
	return (
		typeof candidate.name === "string" &&
		typeof candidate.execute === "function" &&
		typeof candidate.output === "object" &&
		candidate.output !== null &&
		typeof candidate.output.render === "function"
	);
}

function normalizeRenderedBlocks(blocks: readonly CanonicalContentBlock[]): Array<TextContent | ImageContent> {
	const out: Array<TextContent | ImageContent> = [];
	for (const block of blocks) {
		if (block.type === "text" && typeof block.text === "string") {
			out.push({ type: "text", text: block.text });
		} else if (block.type === "image" && typeof block.data === "string" && typeof block.mimeType === "string") {
			out.push({ type: "image", data: block.data, mimeType: block.mimeType });
		} else {
			out.push({ type: "text", text: JSON.stringify(block) });
		}
	}
	return out;
}

/**
 * Normalize portable canonical tool parameter schemas to standard JSON Schema.
 *
 * Accepts either a full JSON Schema object (`{ type: "object", properties: { ... } }`)
 * or a property-map shorthand (`{ query: { type: "string", required: true } }` / `{}`).
 */
export function normalizeCanonicalParameters(raw: Record<string, unknown>): Record<string, unknown> {
	if (raw.type === "object" && typeof raw.properties === "object" && raw.properties !== null) {
		return raw;
	}
	const keys = Object.keys(raw);
	if (keys.length === 0) {
		return { type: "object", properties: {} };
	}
	const properties: Record<string, unknown> = {};
	const required: string[] = [];
	for (const [key, value] of Object.entries(raw)) {
		if (typeof value === "object" && value !== null && !Array.isArray(value)) {
			const spec = { ...(value as Record<string, unknown>) };
			if (spec.required === true) {
				required.push(key);
			}
			delete spec.required;
			properties[key] = spec;
		} else {
			properties[key] = value;
		}
	}
	return {
		type: "object",
		properties,
		...(required.length > 0 ? { required } : {}),
	};
}

/** Adapt a portable canonical tool definition into a MusePi `ToolDefinition`. */
export function adaptCanonicalToolDefinition(tool: CanonicalToolDefinition): ToolDefinition<TSchema, unknown> {
	return {
		name: tool.name,
		label: tool.label ?? tool.name,
		description: tool.description,
		parameters: normalizeCanonicalParameters(tool.parameters) as unknown as TSchema,
		async execute(toolCallId, params, signal, _onUpdate, ctx) {
			const runCtx: CanonicalToolRunContext = {
				callId: toolCallId,
				...(signal ? { signal } : {}),
				...(ctx?.cwd ? { cwd: ctx.cwd } : {}),
			};
			const value = await tool.execute(params, runCtx);
			const rendered = tool.output.render(params, value);
			const content = normalizeRenderedBlocks(rendered);
			const presentationMeta = tool.output.presentationMeta?.(params, value);
			return {
				content,
				details: {
					canonicalValue: value,
					...(presentationMeta !== undefined ? { presentationMeta } : {}),
				},
			};
		},
	};
}

/** The `tools` service. */
export class PluginToolsService extends Service {
	constructor(ctx: Context) {
		super(ctx, "tools");
	}

	/**
	 * Register one tool for the calling plugin.
	 *
	 * Accepts either a native MusePi `ToolDefinition` or a portable
	 * `CanonicalToolDefinition`. Returns an idempotent disposer and binds
	 * cleanup to the calling fiber so unloading the plugin removes the tool
	 * (and any coupled `guidance` prompt section).
	 */
	register<TParams extends TSchema = TSchema, TDetails = unknown>(tool: ToolDefinition<TParams, TDetails>): () => void;
	register(tool: CanonicalToolDefinition): () => void;
	register(tool: ToolDefinition<TSchema, unknown> | CanonicalToolDefinition): () => void {
		const plugin = pluginOf(this.ctx, "tools");
		const canonical = isCanonicalToolDefinition(tool);
		const adapted = canonical ? adaptCanonicalToolDefinition(tool) : tool;
		const record = { definition: adapted, extensionPath: plugin.path } as never;
		plugin.tools.set(adapted.name, record);
		for (const listener of plugin.toolRegistrationListeners ?? []) listener(adapted.name);

		let guidanceSection: ExtensionPromptSection | undefined;
		if (canonical && tool.guidance !== undefined) {
			const guidance = tool.guidance;
			guidanceSection = {
				name: guidance.section ?? `tool:${tool.name}`,
				order: resolvePromptSectionOrder(guidance.order),
				text:
					typeof guidance.text === "function"
						? () => (guidance.text as (available: readonly string[]) => string)([tool.name])
						: guidance.text,
			};
			plugin.promptSections.push(guidanceSection);
		}

		let disposed = false;
		const cleanup = (): void => {
			if (disposed) return;
			disposed = true;
			if (plugin.tools.get(adapted.name) === record) {
				plugin.tools.delete(adapted.name);
			}
			if (guidanceSection !== undefined) {
				const idx = plugin.promptSections.indexOf(guidanceSection);
				if (idx >= 0) plugin.promptSections.splice(idx, 1);
			}
		};
		const release = this.ctx.effect(() => cleanup, `tools.register(${adapted.name})`);
		return () => {
			cleanup();
			release();
		};
	}

	/** Look up one registered tool on the calling plugin. */
	get(name: string): ToolDefinition | undefined {
		const plugin = pluginOf(this.ctx, "tools");
		return plugin.tools.get(name)?.definition as ToolDefinition | undefined;
	}

	/** Whether a tool with `name` is registered on the calling plugin. */
	has(name: string): boolean {
		const plugin = pluginOf(this.ctx, "tools");
		return plugin.tools.has(name);
	}

	/** All tools registered on the calling plugin. */
	getAll(): ToolDefinition[] {
		const plugin = pluginOf(this.ctx, "tools");
		return [...plugin.tools.values()].map(entry => entry.definition as ToolDefinition);
	}

	/** Register the view a tool's result renders with. */
	registerView(tool: string, options: { moduleUrl: string; label?: string }): void {
		if (typeof tool !== "string" || tool.length === 0) {
			throw new TypeError("registerView: tool name is required");
		}
		if (!options?.moduleUrl || typeof options.moduleUrl !== "string") {
			throw new TypeError(`registerView: moduleUrl required for tool "${tool}"`);
		}
		pluginOf(this.ctx, "tools").toolViews.push({
			tool,
			moduleUrl: options.moduleUrl,
			...(options.label ? { label: options.label } : {}),
		});
	}
}

export default PluginToolsService;
