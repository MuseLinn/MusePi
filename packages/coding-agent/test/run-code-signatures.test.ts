import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { AuthStorage } from "@musepi/pi-ai";
import { getBundledModel } from "@musepi/pi-catalog/models";
import { ModelRegistry } from "@musepi/pi-coding-agent/config/model-registry";
import { Settings } from "@musepi/pi-coding-agent/config/settings";
import { callSessionTool } from "@musepi/pi-coding-agent/eval/js/tool-bridge";
import type { CustomTool } from "@musepi/pi-coding-agent/extensibility/custom-tools/types";
import { createAgentSession } from "@musepi/pi-coding-agent/sdk";
import type { AgentSession } from "@musepi/pi-coding-agent/session/agent-session";
import { SessionManager } from "@musepi/pi-coding-agent/session/session-manager";
import type { ToolSession } from "@musepi/pi-coding-agent/tools";
import { callableRunCodeToolNames, RUN_CODE_TOOL_ALLOWLIST } from "@musepi/pi-coding-agent/tools/run-code-callable";
import {
	jsonSchemaToTsType,
	renderRunCodeToolsDeclaration,
	RUN_CODE_DECLARATION_MAX_CHARS,
} from "@musepi/pi-coding-agent/tools/run-code-signatures";
import { removeSyncWithRetries, Snowflake } from "@musepi/pi-utils";

const INTERNAL_BRIDGE_NAMES = ["__agent__", "__completion__", "__budget__", "__concurrency__"];

function declaredToolNames(description: string): string[] {
	const start = description.indexOf("declare const tools: {");
	expect(start).toBeGreaterThanOrEqual(0);
	const lines = description.slice(start).split("\n").slice(1);
	const names: string[] = [];
	for (const line of lines) {
		if (line === "};") break;
		const match = line.match(/^ {2}("(?:[^"\\]|\\.)*"|[A-Za-z_$][A-Za-z0-9_$]*)\(args:/);
		if (!match?.[1]) continue;
		const token = match[1];
		names.push(token.startsWith('"') ? (JSON.parse(token) as string) : token);
	}
	return names.sort();
}

describe("run_code signature generator", () => {
	it("renders required/optional fields, primitives, enums, literals, null, defaults, arrays and records", () => {
		const type = jsonSchemaToTsType({
			type: "object",
			properties: {
				command: { type: "string" },
				timeout: { type: "number" },
				verbose: { type: "boolean" },
				mode: { type: "string", enum: ["fast", "full"] },
				exact: { const: "fixed" },
				nullable: { type: ["number", "null"] },
				flagged: { type: "boolean", default: false },
				tags: { type: "array", items: { type: "string" } },
				nested: {
					type: "object",
					properties: { a: { type: "string" }, "x-y": { type: "integer" } },
					required: ["a"],
					additionalProperties: false,
				},
				anything: {},
				record: { type: "object", additionalProperties: { type: "number" } },
				"weird-key": { type: "string" },
			},
			required: ["command", "exact", "flagged"],
			additionalProperties: false,
		});
		expect(type).toContain("command: string;");
		expect(type).toContain("timeout?: number;");
		expect(type).toContain("verbose?: boolean;");
		expect(type).toContain('mode?: "fast" | "full";');
		expect(type).toContain('exact: "fixed";');
		expect(type).toContain("nullable?: number | null;");
		// A schema `default` marks the field optional even when listed in `required`.
		expect(type).toContain("flagged?: boolean;");
		expect(type).toContain("tags?: string[];");
		expect(type).toContain('nested?: {\n    a: string;\n    "x-y"?: number;\n  };');
		expect(type).toContain("anything?: unknown;");
		expect(type).toContain("record?: Record<string, number>;");
		expect(type).toContain('"weird-key"?: string;');
	});

	it("renders anyOf/oneOf unions, allOf intersections and nullable schemas", () => {
		expect(jsonSchemaToTsType({ anyOf: [{ type: "string" }, { type: "number" }, { type: "null" }] })).toBe(
			"string | number | null",
		);
		expect(jsonSchemaToTsType({ oneOf: [{ const: "a" }, { const: "b" }] })).toBe('"a" | "b"');
		expect(jsonSchemaToTsType({ type: "string", nullable: true })).toBe("string | null");
		expect(
			jsonSchemaToTsType({
				allOf: [
					{ type: "object", properties: { a: { type: "string" } }, required: ["a"], additionalProperties: false },
					{ type: "object", properties: { b: { type: "number" } }, required: ["b"], additionalProperties: false },
				],
			}),
		).toContain("} & {");
	});

	it("inlines local $refs from $defs and definitions and survives cycles", () => {
		const refs = jsonSchemaToTsType({
			type: "object",
			properties: {
				item: { $ref: "#/$defs/Item" },
				legacy: { $ref: "#/definitions/Legacy" },
				missing: { $ref: "#/$defs/Nope" },
			},
			required: ["item"],
			additionalProperties: false,
			$defs: {
				Item: {
					type: "object",
					properties: { id: { type: "string" } },
					required: ["id"],
					additionalProperties: false,
				},
			},
			definitions: { Legacy: { type: "string", enum: ["a", "b"] } },
		});
		expect(refs).toContain("item: {\n    id: string;\n  };");
		expect(refs).toContain('legacy?: "a" | "b";');
		expect(refs).toContain("missing?: unknown;");

		const cyclic = jsonSchemaToTsType({
			$ref: "#/$defs/Node",
			$defs: {
				Node: {
					type: "object",
					properties: { name: { type: "string" }, next: { $ref: "#/$defs/Node" } },
					required: ["name"],
					additionalProperties: false,
				},
			},
		});
		expect(cyclic).toContain("name: string;");
		expect(cyclic).toContain("next?: unknown;");
	});

	it("degrades hostile, unknown and overly deep schemas without throwing", () => {
		expect(jsonSchemaToTsType(null)).toBe("unknown");
		expect(jsonSchemaToTsType(true)).toBe("unknown");
		expect(jsonSchemaToTsType({ type: "mystery" })).toBe("unknown");
		expect(jsonSchemaToTsType({ type: "string", enum: [] })).toBe("never");
		let deep: unknown = { type: "string" };
		for (let index = 0; index < 9; index++) {
			deep = {
				type: "object",
				properties: { x: deep },
				required: ["x"],
				additionalProperties: false,
			};
		}
		const rendered = jsonSchemaToTsType(deep);
		expect(rendered).toContain("unknown");
		expect(rendered.length).toBeLessThan(1000);
	});

	it("renders a deterministic declare const tools block with quoted exotic names", () => {
		const declaration = renderRunCodeToolsDeclaration([
			{
				name: "mcp__srv__do-thing",
				parameters: {
					type: "object",
					properties: { "x-y": { type: "string" }, ok: { type: "boolean" } },
					required: ["x-y"],
					additionalProperties: false,
				},
			},
			{
				name: "bash",
				parameters: {
					type: "object",
					properties: { command: { type: "string" }, timeout: { type: "number" } },
					required: ["command"],
					additionalProperties: false,
				},
			},
		]);
		expect(declaration).toContain("type ToolCallResult =");
		expect(declaration).toContain("declare const tools: {");
		expect(declaration).toContain("bash(args: {");
		expect(declaration).toContain("command: string;");
		expect(declaration).toContain("timeout?: number;");
		expect(declaration).toContain('"mcp__srv__do-thing"(args: {');
		expect(declaration).toContain('"x-y": string;');
		expect(declaration).toContain("ok?: boolean;");
		expect(declaration).toContain("Promise<ToolCallResult>;");
		expect(declaration.indexOf("bash(args")).toBeLessThan(declaration.indexOf('"mcp__srv__do-thing"'));
		expect(renderRunCodeToolsDeclaration([])).toBe("");
	});

	it("bounds the block by degrading lower-priority schemas while keeping every tool name", () => {
		const tools = Array.from({ length: 40 }, (_, index) => ({
			name: `mcp__bulk__tool_${index}`,
			parameters: {
				type: "object",
				properties: Object.fromEntries(
					Array.from({ length: 12 }, (__, field) => [
						`field_${field}`,
						field % 2 === 0
							? { type: "string" }
							: { type: "object", properties: { v: { type: "number" } }, required: ["v"] },
					]),
				),
				required: ["field_0"],
				additionalProperties: false,
			},
		}));
		tools.push({
			name: "bash",
			parameters: {
				type: "object",
				properties: { command: { type: "string" } },
				required: ["command"],
				additionalProperties: false,
			},
		});
		const declaration = renderRunCodeToolsDeclaration(tools, { maxChars: 5000 });
		expect(declaration.length).toBeLessThanOrEqual(5000);
		expect(declaration).toContain("simplified to Record<string, unknown>");
		expect(declaration).toContain("bash(args: {\n    command: string;\n  }): Promise<ToolCallResult>;");
		for (const tool of tools) expect(declaration).toContain(tool.name);
		expect(declaration).toContain("(args: Record<string, unknown>): Promise<ToolCallResult>;");
	});

	it("preserves built-in tool signatures like present alongside many MCP tools under default budget", () => {
		const tools = [
			...Array.from({ length: 80 }, (_, index) => ({
				name: `mcp__connector_${index % 8}__action_${index}`,
				parameters: {
					type: "object",
					properties: { id: { type: "string" }, payload: { type: "string" } },
					required: ["id"],
					additionalProperties: false,
				},
			})),
			{
				name: "present",
				parameters: {
					type: "object",
					properties: {
						files: {
							type: "array",
							items: {
								type: "object",
								properties: {
									path: { type: "string" },
									description: { type: "string" },
								},
								required: ["path"],
								additionalProperties: false,
							},
						},
					},
					required: ["files"],
					additionalProperties: false,
				},
			},
		];
		const declaration = renderRunCodeToolsDeclaration(tools);
		expect(declaration).toContain("present(args: {\n    files: Array<{");
		expect(declaration).toContain("path: string;");
	});
});

describe("run_code signatures in real sessions", () => {
	let registryDir: string;
	let authStorage: AuthStorage;
	let modelRegistry: ModelRegistry;
	const sessions: AgentSession[] = [];

	beforeAll(async () => {
		registryDir = path.join(os.tmpdir(), `pi-run-code-signatures-${Snowflake.next()}`);
		fs.mkdirSync(registryDir, { recursive: true });
		authStorage = await AuthStorage.create(path.join(registryDir, "auth.db"));
		modelRegistry = new ModelRegistry(authStorage);
	});

	afterEach(async () => {
		for (const session of sessions.splice(0)) await session.dispose().catch(() => {});
	});

	afterAll(() => {
		authStorage.close();
		if (fs.existsSync(registryDir)) removeSyncWithRetries(registryDir);
	});

	function mcpTool(): CustomTool {
		return {
			name: "mcp__demo__lookup",
			label: "demo/lookup",
			description: "MCP_TOOL_DESC_SHOULD_NOT_BE_IN_SIGNATURES",
			parameters: {
				type: "object",
				properties: {
					"record-id": { type: "string", description: "FIELD_DESC_SHOULD_NOT_BE_IN_SIGNATURES" },
					mode: { type: "string", enum: ["fast", "full"], default: "fast" },
					limit: { type: ["number", "null"] },
					filters: {
						type: "object",
						properties: { tag: { type: "string" } },
						required: ["tag"],
						additionalProperties: false,
					},
				},
				required: ["record-id", "mode"],
			},
			mcpServerName: "demo",
			mcpToolName: "lookup",
			execute: async () => ({ content: [{ type: "text", text: "ok" }] }),
		} as CustomTool;
	}

	function pluginTool(): CustomTool {
		return {
			name: "plugin_search",
			label: "plugin/search",
			description: "PLUGIN_TOOL_DESC_SHOULD_NOT_BE_IN_SIGNATURES",
			parameters: {
				type: "object",
				properties: { query: { type: "string" }, limit: { type: "number" } },
				required: ["query"],
			},
			execute: async () => ({ content: [{ type: "text", text: "ok" }] }),
		} as CustomTool;
	}

	function dormantTool(): CustomTool {
		return {
			name: "plugin_dormant",
			label: "plugin/dormant",
			description: "DORMANT_TOOL_DESC",
			defaultInactive: true,
			parameters: { type: "object", properties: { value: { type: "string" } } },
			execute: async () => ({ content: [{ type: "text", text: "ok" }] }),
		} as CustomTool;
	}

	async function bootSession(options: {
		codeMode: "hybrid" | "script" | "code-only";
		settings?: Record<string, unknown>;
		toolNames?: string[];
		customTools?: CustomTool[];
	}): Promise<AgentSession> {
		const { session } = await createAgentSession({
			cwd: registryDir,
			agentDir: registryDir,
			enableMCP: false,
			modelRegistry,
			sessionManager: SessionManager.inMemory(),
			settings: Settings.isolated({
				"plan.enabled": false,
				"tools.xdev": false,
				...(options.settings ?? {}),
			}),
			model: getBundledModel("openai", "gpt-4o-mini"),
			disableExtensionDiscovery: true,
			toolNames: options.toolNames,
			customTools: options.customTools ?? [],
			codeMode: options.codeMode,
		});
		sessions.push(session);
		return session;
	}

	it("code-only lists every enabled tool (MCP + plugin), and excludes disabled, dormant and internal tools", async () => {
		const session = await bootSession({
			codeMode: "code-only",
			settings: { "tools.disabled": ["bash"] },
			toolNames: ["read", "write", "edit", "bash", "glob", "grep", "run_code"],
			customTools: [mcpTool(), pluginTool(), dormantTool()],
		});
		expect(session.getActiveToolNames()).toEqual(["run_code"]);
		const description = session.getToolByName("run_code")?.description ?? "";
		const names = declaredToolNames(description);
		const expected = callableRunCodeToolNames(session.getEnabledToolNames(), "code-only")
			.filter(name => session.getToolByName(name) !== undefined && !INTERNAL_BRIDGE_NAMES.includes(name))
			.sort();
		expect(names).toEqual(expected);
		expect(names).toContain("mcp__demo__lookup");
		expect(names).toContain("plugin_search");
		expect(names).not.toContain("run_code");
		expect(names).not.toContain("wait_for_script");
		expect(names).toContain("read");
		expect(names).not.toContain("bash");
		expect(names).not.toContain("plugin_dormant");
		for (const internal of INTERNAL_BRIDGE_NAMES) expect(names).not.toContain(internal);

		expect(description).toContain('"record-id": string;');
		expect(description).toContain('mode?: "fast" | "full";');
		expect(description).toContain("limit?: number | null;");
		expect(description).toContain("filters?: {");
		expect(description).toContain("plugin_search(args: {");
		expect(description).not.toContain("MCP_TOOL_DESC_SHOULD_NOT_BE_IN_SIGNATURES");
		expect(description).not.toContain("FIELD_DESC_SHOULD_NOT_BE_IN_SIGNATURES");
		expect(description).not.toContain("PLUGIN_TOOL_DESC_SHOULD_NOT_BE_IN_SIGNATURES");
	}, 30000);

	it("hybrid and script list only enabled program tools plus enabled MCP tools", async () => {
		for (const codeMode of ["hybrid", "script"] as const) {
			const session = await bootSession({
				codeMode,
				toolNames: ["read", "write", "edit", "bash", "glob", "grep", "todo", "run_code"],
				customTools: [mcpTool(), pluginTool(), dormantTool()],
			});
			const description = session.getToolByName("run_code")?.description ?? "";
			const names = declaredToolNames(description);
			const expected = session
				.getEnabledToolNames()
				.filter(
					name =>
						session.getToolByName(name) !== undefined &&
						(RUN_CODE_TOOL_ALLOWLIST.includes(name) || name.startsWith("mcp__")),
				)
				.sort();
			expect(names).toEqual(expected);
			expect(names).toContain("read");
			expect(names).toContain("bash");
			expect(names).toContain("mcp__demo__lookup");
			expect(names).not.toContain("plugin_search");
			expect(names).not.toContain("todo");
			expect(names).not.toContain("run_code");
			expect(names).not.toContain("plugin_dormant");
			if (codeMode === "script") {
				expect(session.getActiveToolNames()).not.toContain("read");
				expect(session.getActiveToolNames()).toContain("todo");
				expect(session.getEnabledToolNames()).toContain("read");
			} else {
				expect(session.getActiveToolNames()).toContain("read");
			}
		}
	}, 30000);

	it("disabling a tool removes it from the next description and the bridge refuses it", async () => {
		const session = await bootSession({
			codeMode: "code-only",
			toolNames: ["read", "glob", "run_code"],
			customTools: [mcpTool(), pluginTool()],
		});
		const tool = session.getToolByName("run_code");
		expect(tool).toBeDefined();
		expect(declaredToolNames(tool?.description ?? "")).toContain("plugin_search");

		await session.setActiveToolsByName(session.getEnabledToolNames().filter(name => name !== "plugin_search"));
		const after = tool?.description ?? "";
		expect(declaredToolNames(after)).not.toContain("plugin_search");
		expect(declaredToolNames(after)).toContain("mcp__demo__lookup");
		expect(session.getEnabledToolNames()).not.toContain("plugin_search");
		// Still registered, but no longer enabled: the bridge must refuse it too.
		expect(session.getToolByName("plugin_search")).toBeDefined();
		const allowed = new Set(callableRunCodeToolNames(session.getEnabledToolNames(), "code-only"));
		const call = callSessionTool(
			"plugin_search",
			{ query: "x" },
			{
				session: { getToolByName: (name: string) => session.getToolByName(name) } as unknown as ToolSession,
				toolAllowAll: true,
				toolEnabledNames: allowed,
			},
		);
		await expect(call).rejects.toThrow("not enabled");
	}, 30000);

	it("bounds the description for a large MCP toolset while keeping every callable tool name", async () => {
		const many = Array.from({ length: 40 }, (_, index) => {
			return {
				name: `mcp__bulk__tool_${index}`,
				label: `bulk/tool_${index}`,
				description: `Bulk tool ${index} description should stay out`,
				parameters: {
					type: "object",
					properties: Object.fromEntries(
						Array.from({ length: 12 }, (__, field) => [
							`field_${field}`,
							field % 2 === 0 ? { type: "string" } : { type: "number" },
						]),
					),
					required: ["field_0"],
				},
				mcpServerName: "bulk",
				mcpToolName: `tool_${index}`,
				execute: async () => ({ content: [{ type: "text", text: "ok" }] }),
			} as CustomTool;
		});
		const session = await bootSession({
			codeMode: "code-only",
			toolNames: ["read", "run_code"],
			customTools: many,
		});
		const tool = session.getToolByName("run_code");
		const description = tool?.description ?? "";
		const names = declaredToolNames(description);
		for (const custom of many) expect(names).toContain(custom.name);
		expect(names).toContain("read");
		expect(description.length).toBeLessThanOrEqual(13_000);
		expect(RUN_CODE_DECLARATION_MAX_CHARS).toBe(12_000);
		expect(description).toContain("simplified to Record<string, unknown>");
		expect(description).toContain("(args: Record<string, unknown>): Promise<ToolCallResult>;");
		expect(tool?.description).toBe(description);
	}, 30000);
});
