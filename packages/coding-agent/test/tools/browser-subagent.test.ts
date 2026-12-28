import { describe, expect, it } from "bun:test";
import type { Api, Model } from "@musepi/pi-ai";
import type { ModelRegistry } from "@musepi/pi-coding-agent/config/model-registry";
import { Settings } from "@musepi/pi-coding-agent/config/settings";
import { JsRuntime } from "@musepi/pi-coding-agent/eval/js/shared/runtime";
import { loadBundledAgents } from "@musepi/pi-coding-agent/task/agents";
import { resolveBrowserVisionFallbackModel } from "@musepi/pi-coding-agent/task/executor";
import { createTools, type ToolSession } from "@musepi/pi-coding-agent/tools";
import { CmuxTab } from "@musepi/pi-coding-agent/tools/browser/cmux/cmux-tab";
import { shouldRestrictBrowserHostAccess } from "@musepi/pi-coding-agent/tools/browser/tab-supervisor";

function createTestSession(overrides: Partial<ToolSession> = {}): ToolSession {
	return {
		cwd: "/tmp/test",
		hasUI: false,
		getSessionFile: () => null,
		getSessionSpawns: () => "*",
		settings: Settings.isolated({ "autolearn.enabled": false }),
		...overrides,
	};
}

function makeModel(provider: string, id: string, input: Array<"text" | "image">): Model<Api> {
	return {
		id,
		name: id,
		api: "openai-responses",
		provider,
		baseUrl: "https://example.invalid/v1",
		reasoning: false,
		input,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128_000,
		maxTokens: 8192,
		compat: undefined,
	};
}

describe("bundled browser subagent", () => {
	it("registers bundled browser agent with minimal browser-only tools and @smol model", () => {
		const browserAgent = loadBundledAgents().find(agent => agent.name === "browser");
		expect(browserAgent).toBeDefined();
		expect(browserAgent?.tools).toEqual(["browser", "browser_handoff", "request_one_time_code", "yield"]);
		expect(browserAgent?.model).toEqual(["@smol"]);
		expect(browserAgent?.readSummarize).toBe(false);
		expect(browserAgent?.spawns).toBeUndefined();
	});

	it("defaults browser.mainSessionMode to subagent-only and hides browser tools in main session", async () => {
		const settings = Settings.isolated({ "autolearn.enabled": false, "browser.enabled": true });
		expect(settings.get("browser.mainSessionMode")).toBe("subagent-only");

		const mainSession = createTestSession({ settings, taskDepth: 0 });
		const mainTools = await createTools(mainSession);
		const mainNames = mainTools.map(tool => tool.name);
		expect(mainNames).not.toContain("browser");
		expect(mainNames).not.toContain("browser_handoff");
		expect(mainNames).not.toContain("request_one_time_code");
		expect(mainSession.toolRegistry?.has("browser")).toBe(false);

		const genericSubagentSession = createTestSession({ settings, taskDepth: 1 });
		const genericSubagentTools = await createTools(genericSubagentSession);
		const genericSubagentNames = genericSubagentTools.map(tool => tool.name);
		expect(genericSubagentNames).not.toContain("browser");
		expect(genericSubagentNames).not.toContain("browser_handoff");
		expect(genericSubagentNames).not.toContain("request_one_time_code");
		expect(genericSubagentSession.toolRegistry?.has("browser")).toBe(false);

		const subagentTools = await createTools(createTestSession({ settings, taskDepth: 1 }), [
			"browser",
			"browser_handoff",
			"request_one_time_code",
		]);
		const subagentNames = subagentTools.map(tool => tool.name);
		expect(subagentNames).toContain("browser");
		expect(subagentNames).toContain("browser_handoff");
		expect(subagentNames).toContain("request_one_time_code");
	});

	it("exposes browser tools in main session when browser.mainSessionMode is allow-all", async () => {
		const settings = Settings.isolated({
			"autolearn.enabled": false,
			"browser.enabled": true,
			"browser.mainSessionMode": "allow-all",
		});

		const mainSession = createTestSession({ settings, taskDepth: 0 });
		const mainTools = await createTools(mainSession);
		const mainNames = mainTools.map(tool => tool.name);
		expect(mainSession.toolRegistry?.has("browser")).toBe(true);
		expect(mainNames).toContain("browser_handoff");
		expect(mainNames).toContain("request_one_time_code");
	});

	it("keeps browser tools disabled everywhere when browser.enabled is false", async () => {
		const settings = Settings.isolated({
			"autolearn.enabled": false,
			"browser.enabled": false,
			"browser.mainSessionMode": "allow-all",
		});

		const subagentTools = await createTools(createTestSession({ settings, taskDepth: 1 }), [
			"browser",
			"browser_handoff",
			"request_one_time_code",
		]);
		expect(subagentTools.map(tool => tool.name)).toEqual([]);
	});

	it("keeps direct browser tools available in bot-lane chats and background helpers under subagent-only", async () => {
		const settings = Settings.isolated({ "autolearn.enabled": false, "browser.enabled": true });
		expect(settings.get("browser.mainSessionMode")).toBe("subagent-only");

		const botSession = createTestSession({ settings, taskDepth: 0, botLane: true, botId: "bot-1" });
		const botTools = await createTools(botSession);
		const botNames = botTools.map(tool => tool.name);
		expect(botSession.toolRegistry?.has("browser")).toBe(true);
		expect(botNames).toContain("browser_handoff");
		expect(botNames).toContain("request_one_time_code");

		const helperSession = createTestSession({
			settings,
			taskDepth: 0,
			botLane: true,
			botId: "bot-1",
			helperSession: true,
		});
		const helperTools = await createTools(helperSession);
		const helperNames = helperTools.map(tool => tool.name);
		expect(helperSession.toolRegistry?.has("browser")).toBe(true);
		expect(helperNames).toContain("browser_handoff");
		expect(helperNames).toContain("request_one_time_code");
	});

	it("restricts host access for sandboxed browser subagents and bot-lane sessions", () => {
		const mainSession = createTestSession({
			taskDepth: 0,
			isToolActive: name => name === "browser",
		});
		expect(shouldRestrictBrowserHostAccess(mainSession)).toBe(false);

		const privilegedSubagent = createTestSession({
			taskDepth: 1,
			isToolActive: name => name === "browser" || name === "bash",
		});
		expect(shouldRestrictBrowserHostAccess(privilegedSubagent)).toBe(false);

		const browserSubagent = createTestSession({
			taskDepth: 1,
			isToolActive: name =>
				name === "browser" || name === "browser_handoff" || name === "request_one_time_code" || name === "yield",
		});
		expect(shouldRestrictBrowserHostAccess(browserSubagent)).toBe(true);

		const botSession = createTestSession({
			taskDepth: 0,
			botLane: true,
			botId: "bot-1",
			isToolActive: name => name === "browser" || name === "bash",
		});
		expect(shouldRestrictBrowserHostAccess(botSession)).toBe(true);

		const botHelperSession = createTestSession({
			taskDepth: 0,
			botLane: true,
			botId: "bot-1",
			helperSession: true,
			isToolActive: name => name === "browser" || name === "bash",
		});
		expect(shouldRestrictBrowserHostAccess(botHelperSession)).toBe(true);
	});

	it("blocks host filesystem, env, module, and tool prelude helpers in restricted JsRuntime", async () => {
		const runtime = new JsRuntime({
			initialCwd: "/tmp/test",
			sessionId: "browser-sandbox-test",
			restrictHostAccess: true,
		});
		const outputs: string[] = [];
		const hooks = {
			onText: (chunk: string) => outputs.push(chunk),
			onDisplay: () => {},
			callTool: async () => {
				throw new Error("should never reach callTool");
			},
		};
		try {
			const ok = await runtime.run(`print("hello"); 2 + 2`, "ok.js", hooks);
			expect(ok).toBe(4);
			expect(outputs.join("")).toContain("hello");

			for (const snippet of [
				`await read("package.json")`,
				`await write("/tmp/escape.txt", "x")`,
				`env("PATH")`,
				`await tool.bash({ command: "echo hi" })`,
				`await agent({ task: "hi" })`,
				`require("node:fs")`,
				`fs.readFileSync("package.json")`,
			]) {
				await expect(runtime.run(snippet, "blocked.js", hooks)).rejects.toThrow(
					/disabled in the sandboxed browser runtime/,
				);
			}
		} finally {
			runtime.dispose();
		}
	});

	it("falls back to a vision-capable model when browser subagent resolves a text-only model", () => {
		const textSmol = makeModel("test", "smol-text", ["text"]);
		const visionParent = makeModel("test", "parent-vision", ["text", "image"]);
		const available = [textSmol, visionParent];
		const registry = {
			getAvailable: () => available,
			getAll: () => available,
		} as unknown as ModelRegistry;
		const settings = Settings.isolated({});

		expect(resolveBrowserVisionFallbackModel(visionParent, "test/parent-vision", registry, settings)).toBe(
			visionParent,
		);
		expect(resolveBrowserVisionFallbackModel(textSmol, "test/parent-vision", registry, settings)).toBe(visionParent);
	});

	it("enforces restrictToPublic inside tab.goto() when enabled in SessionSnapshot", async () => {
		let requested = 0;
		const loopbackUrl = ["http:", "", "127.0.0.1:3000", "secret"].join("/");
		const fakeClient = {
			request: async () => {
				requested += 1;
				return { url: loopbackUrl };
			},
		} as unknown as ConstructorParameters<typeof CmuxTab>[0]["client"];
		const tab = new CmuxTab({ client: fakeClient, surfaceId: "surface-1" });
		tab.setRunContext({
			session: { cwd: "/tmp/test", restrictToPublic: true },
			output: { print: () => {}, display: () => {} } as unknown as Parameters<CmuxTab["setRunContext"]>[0]["output"],
			screenshots: [],
			signal: new AbortController().signal,
			timeoutMs: 5_000,
			operations: {
				start: () => "op-1",
				complete: () => {},
				fail: () => {},
				cancel: () => {},
			} as unknown as Parameters<CmuxTab["setRunContext"]>[0]["operations"],
		});
		await expect(tab.goto(loopbackUrl)).rejects.toThrow(/private|loopback|public/i);
		expect(requested).toBe(0);
	});
});
