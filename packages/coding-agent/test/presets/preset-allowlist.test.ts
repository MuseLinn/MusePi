import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { AuthStorage } from "@musepi/pi-ai";
import { getBundledModel } from "@musepi/pi-catalog/models";
import { ModelRegistry } from "@musepi/pi-coding-agent/config/model-registry";
import { Settings } from "@musepi/pi-coding-agent/config/settings";
import { activateCapability, isCapabilityActive } from "@musepi/pi-coding-agent/extensibility/capability-activation";
import type { CustomTool } from "@musepi/pi-coding-agent/extensibility/custom-tools/types";
import { BUILTIN_PRESET_MODES } from "@musepi/pi-coding-agent/presets/builtin-modes";
import { BUILTIN_MODE_TEMPLATES, resolveMode, validateMode } from "@musepi/pi-coding-agent/presets/resolve";
import { createAgentSession } from "@musepi/pi-coding-agent/sdk";
import type { AgentSession } from "@musepi/pi-coding-agent/session/agent-session";
import { SessionManager } from "@musepi/pi-coding-agent/session/session-manager";
import { BUILTIN_TOOLS, createTools, type ToolSession } from "@musepi/pi-coding-agent/tools";
import { removeSyncWithRetries } from "@musepi/pi-utils";
import { enUS } from "../../src/i18n/en-US/index";
import { getLocale, setLocale, t } from "../../src/i18n/index";
import { zhCN } from "../../src/i18n/zh-CN/index";

const CHAT_KEEP: readonly string[] = ["bash", "ask", "web_search"];
const MINIMAL_KEEP: readonly string[] = [
	"inspect_image",
	"bash",
	"terminal_open",
	"terminal_send",
	"terminal_read",
	"terminal_list",
	"terminal_close",
	"terminal_signal",
	"user_terminal_list",
	"user_terminal_read",
] as const;

function mcpTool(): CustomTool {
	return {
		name: "mcp__demo__lookup",
		label: "demo/lookup",
		description: "Demo MCP lookup tool",
		parameters: {
			type: "object",
			properties: { "record-id": { type: "string" } },
			required: ["record-id"],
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
		description: "Plugin search tool",
		parameters: { type: "object", properties: { query: { type: "string" } } },
		execute: async () => ({ content: [{ type: "text", text: "ok" }] }),
	} as CustomTool;
}

function stubSession(settings: Settings): ToolSession {
	return { cwd: os.tmpdir(), settings, enableLsp: false } as unknown as ToolSession;
}

describe("preset tools.allow validation", () => {
	it("accepts a non-empty unique tool-name array and rejects malformed values", () => {
		expect(validateMode({ id: "ok", settings: { "tools.allow": ["bash", "mcp__srv__tool"] } })).toEqual([]);
		expect(validateMode({ id: "none" })).toEqual([]);
		expect(validateMode({ id: "bad", settings: { "tools.allow": "bash" } }).join("\n")).toContain("tools.allow");
		expect(validateMode({ id: "empty", settings: { "tools.allow": ["bash", ""] } }).join("\n")).toContain(
			"tools.allow",
		);
		expect(validateMode({ id: "space", settings: { "tools.allow": ["bad name"] } }).join("\n")).toContain(
			"tools.allow",
		);
		expect(validateMode({ id: "number", settings: { "tools.allow": [42] } }).join("\n")).toContain("tools.allow");
		expect(validateMode({ id: "dup", settings: { "tools.allow": ["bash", "bash"] } }).join("\n")).toContain(
			"tools.allow",
		);
		expect(() =>
			resolveMode("bad", id => (id === "bad" ? { id, settings: { "tools.allow": "bash" } } : undefined)),
		).toThrow(/tools\.allow/);
		const resolved = resolveMode("good", id =>
			id === "good" ? { id, settings: { "tools.allow": ["bash", "web_search"] } } : undefined,
		);
		expect(resolved.settings["tools.allow"]).toEqual(["bash", "web_search"]);
	});
});

describe("builtin preset inventory and fallback chip", () => {
	it("derives the fallback preset list from the builtin inventory including ptc and minimal", () => {
		expect(BUILTIN_PRESET_MODES.map(mode => mode.id)).toEqual(Object.keys(BUILTIN_MODE_TEMPLATES));
		for (const mode of BUILTIN_PRESET_MODES) {
			expect(BUILTIN_MODE_TEMPLATES[mode.id]!.label).toBe(mode.label);
		}
		expect(BUILTIN_PRESET_MODES.map(mode => mode.id)).toEqual(["work", "chat", "ptc", "minimal", "design"]);
		// Retired historical sessions referencing `creator` fall back cleanly to `work`.
		expect(resolveMode("creator", id => BUILTIN_MODE_TEMPLATES[id]).id).toBe("work");
	});
});

describe("preset allowlist narrowing across the tool assembly", () => {
	let baseDir: string;
	let home: string;
	let modeDir: string;
	let authStorage: AuthStorage;
	let modelRegistry: ModelRegistry;
	const sessions: AgentSession[] = [];

	beforeAll(async () => {
		baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "w539-allowlist-"));
		home = path.join(baseDir, "home");
		modeDir = path.join(baseDir, "modes");
		fs.mkdirSync(home, { recursive: true });
		fs.mkdirSync(modeDir, { recursive: true });
		authStorage = await AuthStorage.create(path.join(baseDir, "auth.db"));
		modelRegistry = new ModelRegistry(authStorage);
	});

	afterEach(async () => {
		for (const session of sessions.splice(0)) await session.dispose().catch(() => {});
	});

	afterAll(() => {
		authStorage.close();
		if (fs.existsSync(baseDir)) removeSyncWithRetries(baseDir);
	});

	async function bootSession(options: {
		modeId?: string;
		codeMode?: "hybrid" | "script" | "code-only";
		settings?: Record<string, unknown>;
		toolNames?: string[];
		customTools?: CustomTool[];
	}): Promise<AgentSession> {
		const { session } = await createAgentSession({
			cwd: home,
			agentDir: home,
			profileHome: home,
			modeDir,
			modeId: options.modeId,
			modelRegistry,
			sessionManager: SessionManager.inMemory(),
			settings: Settings.isolated({
				"compaction.enabled": false,
				"plan.enabled": false,
				"tools.xdev": false,
				...(options.settings ?? {}),
			}),
			model: getBundledModel("openai", "gpt-4o-mini"),
			disableExtensionDiscovery: true,
			skills: [],
			promptTemplates: [],
			slashCommands: [],
			rules: [],
			enableMCP: false,
			enableLsp: false,
			skipPythonPreflight: true,
			customTools: options.customTools ?? [],
			toolNames: options.toolNames,
			codeMode: options.codeMode,
		});
		sessions.push(session);
		return session;
	}

	it("a newly added builtin is excluded from chat/minimal by default and still present in work", async () => {
		const fakeName = "__w539_fake_new_builtin";
		const toolsRecord = BUILTIN_TOOLS as unknown as Record<string, unknown>;
		const previous = toolsRecord[fakeName];
		toolsRecord[fakeName] = () => ({
			name: fakeName,
			label: "Fake new builtin",
			description: "Fake builtin added after the preset templates",
			parameters: { type: "object", properties: {} },
			execute: async () => ({ content: [{ type: "text", text: "ok" }] }),
		});
		try {
			const chatTools = (
				await createTools(stubSession(Settings.isolated({ "tools.allow": [...CHAT_KEEP] } as never)))
			).map(tool => tool.name);
			expect(chatTools).not.toContain(fakeName);
			for (const name of chatTools) expect(CHAT_KEEP).toContain(name);

			const minimalTools = (
				await createTools(stubSession(Settings.isolated({ "tools.allow": [...MINIMAL_KEEP] } as never)))
			).map(tool => tool.name);
			expect(minimalTools).not.toContain(fakeName);
			for (const name of minimalTools) expect(MINIMAL_KEEP).toContain(name);

			const workTools = (await createTools(stubSession(Settings.isolated({} as never)))).map(tool => tool.name);
			expect(workTools).toContain(fakeName);
		} finally {
			if (previous === undefined) delete toolsRecord[fakeName];
			else toolsRecord[fakeName] = previous;
		}
	});

	it("rebuilds the chat slate after a prior runtime released the bash capability", async () => {
		const release = activateCapability("tool", "bash");
		release();
		expect(isCapabilityActive("tool", "bash")).toBe(false);
		const session = await bootSession({ modeId: "chat" });
		expect(session.getActiveToolNames()).toContain("bash");
		expect(session.getToolByName("bash")).toBeDefined();
	});

	it("chat preset hides non-kept builtins and MCP/custom tools, and work restores the full slate", async () => {
		const session = await bootSession({
			modeId: "chat",
			customTools: [mcpTool(), pluginTool()],
		});
		const active = session.getActiveToolNames();
		expect(active).toContain("bash");
		for (const name of active) expect(CHAT_KEEP).toContain(name);
		for (const name of session.getEnabledToolNames()) expect(CHAT_KEEP).toContain(name);
		for (const name of session.getAllToolNames()) expect(CHAT_KEEP).toContain(name);
		// Non-kept builtins, MCP tools and plugin/SDK custom tools are absent.
		for (const name of ["read", "write", "edit", "grep", "task", "mcp__demo__lookup", "plugin_search"]) {
			expect(session.getToolByName(name)).toBeUndefined();
			expect(active).not.toContain(name);
			expect(session.getEnabledToolNames()).not.toContain(name);
		}
		expect(session.getXdevToolEntries().map(entry => entry.name)).toEqual([]);

		// Asking the runtime to activate a non-allowlisted name cannot widen the
		// slate: the allowlist is enforced by the active-set assembly too.
		await session.setActiveToolsByName([...session.getEnabledToolNames(), "mcp__demo__lookup", "plugin_search"]);
		expect(session.getActiveToolNames()).not.toContain("mcp__demo__lookup");
		expect(session.getActiveToolNames()).not.toContain("plugin_search");
		expect(session.getToolByName("mcp__demo__lookup")).toBeUndefined();

		// Switching to work removes the allowlist and restores the full slate,
		// including custom/MCP tools that stayed registered while hidden.
		expect(await session.setMode("work")).toEqual({ ok: true });
		expect(session.getActiveToolNames()).toEqual(expect.arrayContaining(["read", "write", "edit", "bash"]));
		expect(session.getToolByName("mcp__demo__lookup")).toBeDefined();
		expect(session.getToolByName("plugin_search")).toBeDefined();
	}, 30000);

	it("switching work → chat narrows active tools and blocks non-kept runtime selection", async () => {
		const session = await bootSession({ modeId: "work", customTools: [pluginTool()] });
		expect(session.getActiveToolNames()).toContain("read");
		expect(session.getToolByName("plugin_search")).toBeDefined();
		expect(await session.setMode("chat")).toEqual({ ok: true });
		const active = session.getActiveToolNames();
		expect(active).toContain("bash");
		for (const name of active) expect(CHAT_KEEP).toContain(name);
		expect(session.getToolByName("read")).toBeUndefined();
		expect(session.getToolByName("plugin_search")).toBeUndefined();
		expect(session.getEnabledToolNames()).not.toContain("plugin_search");
		expect(await session.setMode("work")).toEqual({ ok: true });
		expect(session.getToolByName("plugin_search")).toBeDefined();
	}, 30000);

	it("xd:// mounts never expose a tool outside tools.allow", async () => {
		const allow = ["read", "write", "bash"];
		const session = await bootSession({
			settings: { "tools.allow": allow, "tools.xdev": true },
			customTools: [mcpTool(), pluginTool()],
		});
		const mounted = session.getMountedXdevToolNames();
		const entries = session.getXdevToolEntries().map(entry => entry.name);
		for (const name of [...mounted, ...entries]) expect(allow).toContain(name);
		expect(mounted).not.toContain("mcp__demo__lookup");
		expect(mounted).not.toContain("plugin_search");
		expect(session.getToolByName("mcp__demo__lookup")).toBeUndefined();
		expect(session.getToolByName("plugin_search")).toBeUndefined();
		for (const name of session.getEnabledToolNames()) expect(allow).toContain(name);
	}, 30000);

	it("code-only run_code signatures and callable set contain only allowlisted tools", async () => {
		const session = await bootSession({
			codeMode: "code-only",
			settings: { "tools.allow": ["run_code", "bash"] },
			toolNames: ["read", "bash", "write", "run_code", "glob"],
			customTools: [mcpTool(), pluginTool()],
		});
		expect(session.getActiveToolNames()).toEqual(["run_code"]);
		expect([...session.getEnabledToolNames()].sort()).toEqual(["bash", "run_code"]);
		expect([...session.getAllToolNames()].sort()).toEqual(["bash", "run_code"]);
		expect(session.getToolByName("mcp__demo__lookup")).toBeUndefined();
		expect(session.getToolByName("plugin_search")).toBeUndefined();
		const description = session.getToolByName("run_code")?.description ?? "";
		const start = description.indexOf("declare const tools: {");
		expect(start).toBeGreaterThanOrEqual(0);
		const names: string[] = [];
		for (const line of description.slice(start).split("\n").slice(1)) {
			if (line === "};") break;
			const match = line.match(/^ {2}([A-Za-z_$][A-Za-z0-9_$]*)\(args:/);
			if (match?.[1]) names.push(match[1]);
		}
		expect(names.sort()).toEqual(["bash"]);
		const declaration = description.slice(start);
		expect(declaration).not.toContain("mcp__demo__lookup");
		expect(declaration).not.toContain("plugin_search");
		expect(declaration).not.toContain("read");
	}, 30000);
});

describe("preset names and descriptions i18n", () => {
	it("has matching zh-CN and en-US preset name/description copy for every builtin", () => {
		const previousLocale = getLocale();
		try {
			setLocale("zh-CN");
			for (const mode of BUILTIN_PRESET_MODES) {
				const name = t(`preset ${mode.id} name`);
				const description = t(`preset ${mode.id} description`);
				expect(name).not.toBe(`preset ${mode.id} name`);
				expect(description).not.toBe(`preset ${mode.id} description`);
				expect(zhCN[`preset ${mode.id} name`]).toBe(name);
				expect(zhCN[`preset ${mode.id} description`]).toBe(description);
				expect(zhCN[`commands.preset${mode.id[0]!.toUpperCase()}${mode.id.slice(1)}Name`]).toBe(name);
				expect(zhCN[`commands.preset${mode.id[0]!.toUpperCase()}${mode.id.slice(1)}Description`]).toBe(description);
			}
			expect(t("preset chat description")).toContain("bash/ask");
			expect(t("preset design description")).toBe(BUILTIN_MODE_TEMPLATES.design?.description ?? "");
			expect(t("preset chat description")).toBe(BUILTIN_MODE_TEMPLATES.chat?.description ?? "");
			expect(t("preset ptc description")).toBe(BUILTIN_MODE_TEMPLATES.ptc?.description ?? "");
			expect(t("preset minimal description")).toBe(BUILTIN_MODE_TEMPLATES.minimal?.description ?? "");
		} finally {
			setLocale(previousLocale);
		}
		setLocale("en-US");
		try {
			for (const mode of BUILTIN_PRESET_MODES) {
				const name = t(`preset ${mode.id} name`);
				const description = t(`preset ${mode.id} description`);
				expect(name).not.toBe(`preset ${mode.id} name`);
				expect(description).not.toBe(`preset ${mode.id} description`);
				expect(enUS[`preset ${mode.id} name`]).toBe(name);
				expect(enUS[`preset ${mode.id} description`]).toBe(description);
			}
			expect(t("preset ptc name").length).toBeGreaterThan(0);
			expect(t("preset minimal name").length).toBeGreaterThan(0);
		} finally {
			setLocale(previousLocale);
		}
	});
});
