/**
 * L2 core service-key bridge tests: verifies that portable Cordis plugins
 * injecting `tools`, `systemPrompt`, `fs`, `shell`, and `llm` run cleanly
 * on MusePi's native Cordis runtime and release all registrations on fiber
 * disposal.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Context } from "@deepseek-ai/cordis";
import "../../src/extensibility/plugins/services/context-services";
import type { Extension } from "../../src/extensibility/extensions/types";
import { disposePluginPrimitives } from "../../src/extensibility/plugins/runtime/cordis-primitives";
import { loadSessionPlugins } from "../../src/extensibility/plugins/runtime/session-loader";
import { FsError, FsService } from "../../src/extensibility/plugins/services/fs-service";
import { LlmBridgeError, LlmBridgeService } from "../../src/extensibility/plugins/services/llm-service";
import { PLUGIN_KEY } from "../../src/extensibility/plugins/services/plugin-carrier";
import { ShellService } from "../../src/extensibility/plugins/services/shell-service";
import { SystemPromptService } from "../../src/extensibility/plugins/services/system-prompt-service";
import {
	type CanonicalToolDefinition,
	PluginToolsService,
} from "../../src/extensibility/plugins/services/tools-service";
import { EventBus } from "../../src/utils/event-bus";

function createPluginRecord(name: string): Extension {
	return {
		path: name,
		resolvedPath: `/abs/${name}`,
		tools: new Map(),
		toolRegistrationListeners: new Set(),
		toolViews: [],
		commands: new Map(),
		settings: new Map(),
		promptSections: [],
	} as unknown as Extension;
}

describe("L2 core service-key bridge", () => {
	let tempDir = "";

	beforeAll(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-core-bridge-"));
	});

	afterAll(() => {
		fs.rmSync(tempDir, { recursive: true, force: true });
	});

	it("adapts canonical tools with guidance and reclaims them on fiber dispose", async () => {
		const app = new Context();
		new PluginToolsService(app);
		new SystemPromptService(app);
		const plugin = createPluginRecord("canonical-tool-plugin");

		const canonicalTool: CanonicalToolDefinition = {
			name: "echo_json",
			description: "Echoes a structured payload",
			parameters: {
				type: "object",
				properties: { message: { type: "string" } },
				required: ["message"],
			},
			output: {
				schema: { type: "object" },
				render(_args, value) {
					const payload = value as { echoed: string };
					return [{ type: "text", text: `echo:${payload.echoed}` }];
				},
				presentationMeta(_args, value) {
					return { echoedLength: (value as { echoed: string }).echoed.length };
				},
			},
			guidance: {
				order: "TOOL_READ",
				text: available => `Use ${available.join(", ")} for echoing.`,
			},
			async execute(args, exec) {
				const input = args as { message: string };
				return { echoed: input.message, callId: exec.callId, cwd: exec.cwd };
			},
		};

		const fiber = app.inject(["tools", "systemPrompt"], scope => {
			const tagged = scope.extend({ [PLUGIN_KEY]: plugin });
			tagged.tools.register(canonicalTool);
			expect(tagged.tools.has("echo_json")).toBe(true);
			expect(tagged.tools.getAll().map(t => t.name)).toEqual(["echo_json"]);
		});
		await fiber;

		const adapted = plugin.tools.get("echo_json")?.definition;
		expect(adapted).toBeDefined();
		expect(adapted?.label).toBe("echo_json");

		const result = await adapted!.execute("call-1", { message: "hello" } as never, undefined, undefined, {
			cwd: tempDir,
		} as never);
		expect(result.content).toEqual([{ type: "text", text: "echo:hello" }]);
		expect(result.details).toEqual({
			canonicalValue: { echoed: "hello", callId: "call-1", cwd: tempDir },
			presentationMeta: { echoedLength: 5 },
		});

		expect(plugin.promptSections).toHaveLength(1);
		expect(plugin.promptSections[0]?.name).toBe("tool:echo_json");
		expect(plugin.promptSections[0]?.order).toBe(1100);
		const guidanceFn = plugin.promptSections[0]?.text;
		expect(typeof guidanceFn === "function" ? guidanceFn({} as never) : guidanceFn).toBe(
			"Use echo_json for echoing.",
		);

		await fiber.dispose();
		expect(plugin.tools.size).toBe(0);
		expect(plugin.promptSections).toHaveLength(0);
	});

	it("supports systemPrompt order lookup, context(), and disposer cleanup", async () => {
		const app = new Context();
		new SystemPromptService(app);
		const plugin = createPluginRecord("prompt-bridge-plugin");

		let disposeContext: (() => void) | undefined;
		const fiber = app.inject(["systemPrompt"], scope => {
			const tagged = scope.extend({ [PLUGIN_KEY]: plugin });
			expect(tagged.systemPrompt.getSectionOrder("TOOL_BASH")).toBe(1000);
			expect(tagged.systemPrompt.getContextOrder("WORKING_DIRECTORY")).toBe(100);
			tagged.systemPrompt.section({ name: "custom-rule", order: 42, text: "Always verify." });
			disposeContext = tagged.systemPrompt.context({
				name: "workspace",
				order: tagged.systemPrompt.getContextOrder("WORKING_DIRECTORY"),
				text: "cwd=/workspace",
			});
		});
		await fiber;

		expect(plugin.promptSections.map(s => s.name)).toEqual(["custom-rule", "context:workspace"]);
		disposeContext?.();
		expect(plugin.promptSections.map(s => s.name)).toEqual(["custom-rule"]);

		await fiber.dispose();
		expect(plugin.promptSections).toHaveLength(0);
	});

	it("provides portable fs operations with atomic writes and version guards", async () => {
		const app = new Context();
		const fsService = new FsService(app);
		const rootTarget = await fsService.resolve(tempDir);
		const fileTarget = await fsService.resolve("notes/hello.txt", { cwd: tempDir });

		expect(fsService.contains(rootTarget, fileTarget)).toBe(true);
		expect(fsService.fileUrl(fileTarget).startsWith("file://")).toBe(true);

		const created = await fsService.writeText(fileTarget, "alpha\nbeta\n", {
			createMode: "create-only",
			mkdirp: true,
		});
		expect(created.created).toBe(true);

		await expect(fsService.writeText(fileTarget, "dup", { createMode: "create-only" })).rejects.toThrow(FsError);

		const read = await fsService.readText(fileTarget);
		expect(read.text).toBe("alpha\nbeta\n");

		const edited = await fsService.editText(
			fileTarget,
			{ oldText: "beta", newText: "gamma" },
			{ expectedVersion: read.version },
		);
		expect(edited.replacements).toBe(1);
		expect((await fsService.readText(fileTarget)).text).toBe("alpha\ngamma\n");

		await expect(
			fsService.editText(fileTarget, { oldText: "gamma", newText: "delta" }, { expectedVersion: read.version }),
		).rejects.toThrow(/version mismatch/i);

		const entries = await fsService.readDir(await fsService.resolve("notes", { cwd: tempDir }));
		expect(entries.map(e => e.name)).toEqual(["hello.txt"]);

		const binTarget = await fsService.resolve("notes/bin.dat", { cwd: tempDir });
		await fsService.writeBytes(binTarget, new Uint8Array([0, 1, 2, 3]));
		await expect(fsService.readText(binTarget)).rejects.toThrow(/binary/i);

		const deleted = await fsService.deleteFile(fileTarget, { expectedVersion: edited.version });
		expect(deleted.deleted).toBe(true);
		expect(await fsService.stat(fileTarget)).toBeUndefined();
	});

	it("provides portable shell execution with incremental output and result", async () => {
		const app = new Context();
		const shell = new ShellService(app);
		expect(shell.program.executable.length).toBeGreaterThan(0);

		const cmd = process.platform === "win32" ? "Write-Output 'bridge-ok'" : "echo bridge-ok";
		const spec = shell.resolve({ command: cmd, cwd: tempDir, timeoutMs: 10_000 });
		expect(spec.cwd).toBe(tempDir);

		const execution = await shell.execute(spec);
		const result = await execution.result();
		expect(result.exitCode).toBe(0);
		expect(result.timedOut).toBe(false);
		expect(result.aborted).toBe(false);
		expect(result.stdout.trim()).toBe("bridge-ok");
		const unread = execution.process.readOutput();
		expect(unread.stdout.trim()).toBe("bridge-ok");
		expect(execution.process.readOutput().stdout).toBe("");
	});

	it("provides fiber-scoped llm adapter registration and streaming", async () => {
		const app = new Context();
		const llm = new LlmBridgeService(app);

		const fiber = app.inject(["llm"], scope => {
			scope.llm.registerAdapter(["mock-provider"], {
				providerInfo: id => ({ id, name: "Mock Provider" }),
				listModels: provider => [{ id: "mock-1", provider, name: "Mock 1" }],
				async *stream(options) {
					yield { type: "text-delta", text: `hi:${options.model}` };
					yield { type: "done", finishReason: "stop" };
				},
			});
		});
		await fiber;

		expect(llm.hasAdapter("mock-provider")).toBe(true);
		expect(llm.listProviders().some(p => p.id === "mock-provider")).toBe(true);
		expect(llm.resolveModel("mock-1", "mock-provider")?.name).toBe("Mock 1");

		const chunks: string[] = [];
		for await (const chunk of llm.stream({ provider: "mock-provider", model: "mock-1", messages: [] })) {
			if (chunk.type === "text-delta") chunks.push(chunk.text);
		}
		expect(chunks).toEqual(["hi:mock-1"]);

		await fiber.dispose();
		expect(llm.hasAdapter("mock-provider")).toBe(false);
		expect(() => llm.stream({ provider: "mock-provider", model: "mock-1", messages: [] })).toThrow(LlmBridgeError);
	});

	it("mounts a real session plugin injecting all five bridged core services", async () => {
		const pluginDir = path.join(tempDir, "e2e-bridge-plugin");
		fs.mkdirSync(pluginDir, { recursive: true });
		const entryPath = path.join(pluginDir, "index.ts");
		fs.writeFileSync(
			entryPath,
			`
export const name = "e2e-core-bridge";
export const inject = ["tools", "systemPrompt", "fs", "shell", "llm"] as const;

export function apply(ctx) {
	ctx.tools.register({
		name: "bridge_ping",
		description: "Ping via canonical tool contract",
		parameters: { type: "object", properties: {} },
		output: {
			schema: { type: "object" },
			render: () => [{ type: "text", text: "pong" }],
		},
		guidance: {
			order: "TOOLS_SDK",
			text: "Call bridge_ping to verify connectivity.",
		},
		async execute() {
			return { ok: true };
		},
	});
	ctx.systemPrompt.context({
		name: "bridge-env",
		order: ctx.systemPrompt.getContextOrder("PLUGIN_CLIS"),
		text: "shell=" + ctx.shell.program.dialect,
	});
	if (typeof ctx.fs.resolve !== "function") throw new Error("ctx.fs missing");
	if (typeof ctx.llm.listProviders !== "function") throw new Error("ctx.llm missing");
}
`,
			"utf8",
		);

		const loaded = await loadSessionPlugins([entryPath], tempDir, new EventBus());
		expect(loaded.errors).toEqual([]);
		expect(loaded.extensions).toHaveLength(1);
		const ext = loaded.extensions[0]!;
		expect(ext.tools.has("bridge_ping")).toBe(true);
		expect(ext.promptSections.map(s => s.name)).toEqual(["tool:bridge_ping", "context:bridge-env"]);

		await disposePluginPrimitives(ext);
	});
});
