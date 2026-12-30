import { afterEach, describe, expect, test } from "bun:test";
import type { Agent, AgentMessage, AgentTool, AgentToolContext, AgentToolResult } from "@musepi/pi-agent-core";
import type { AssistantMessage, ToolResultMessage } from "@musepi/pi-ai";
import type { SandboxPolicy } from "@musepi/sandbox";
import { SandboxUnavailableError } from "@musepi/sandbox";
import type { ModelRegistry } from "../src/config/model-registry";
import type { Settings } from "../src/config/settings";
import { disposeVmContextsByOwner, executeInVmContext } from "../src/eval/js/context-manager";
import { disposeAllQuickJsSessions, executeQuickJs } from "../src/eval/js/quickjs-sandbox";
import { ExtensionToolWrapper } from "../src/extensibility/extensions/wrapper";
import type { SessionManager } from "../src/session/session-manager";
import { SessionProviderBoundary } from "../src/session/session-provider-boundary";
import type { ToolSession } from "../src/tools";
import { ConfinementRequiredError } from "../src/tools/execution/confine";
import { RunCodeTool } from "../src/tools/run-code";
import { dryRunValidateRunCode } from "../src/tools/run-code-dry-run";

function makeSettings(values: Record<string, unknown> = {}): Settings {
	return { get: (key: string) => values[key] } as unknown as Settings;
}

function makeTool(
	name: string,
	parameters: unknown,
	impl: (args: unknown) => Promise<AgentToolResult<unknown, never>> | AgentToolResult<unknown, never>,
): AgentTool {
	return {
		name,
		label: name,
		description: name,
		parameters: parameters as never,
		execute: async (_id: string, args: unknown) => await impl(args),
	} as unknown as AgentTool;
}

function makeSession(overrides: Partial<ToolSession> = {}): ToolSession {
	return {
		cwd: process.cwd(),
		settings: makeSettings(),
		...overrides,
	} as unknown as ToolSession;
}

afterEach(async () => {
	disposeAllQuickJsSessions();
	await disposeVmContextsByOwner("sandbox-test-owner");
});

describe("QuickJS-ng WASM sandbox (run_code)", () => {
	test("physically removes host globals and blocks escape hatches", async () => {
		const session = makeSession();
		const probes = await executeQuickJs(
			`JSON.stringify({
				process: typeof process,
				globalProcess: typeof globalThis.process,
				bun: typeof Bun,
				globalBun: typeof globalThis.Bun,
				require: typeof require,
				fs: typeof fs,
				fetch: typeof fetch,
				wasm: typeof WebAssembly,
				env: typeof env,
				read: typeof read,
				write: typeof write,
				dynamicProcess: Function("return typeof process")(),
				dynamicBun: Function("return typeof Bun")(),
				globalKeys: Object.keys(globalThis).filter(k => ["process", "Bun", "require", "fs", "fetch", "WebAssembly"].includes(k)),
			})`,
			{
				sessionId: "qjs-isolation-1",
				kernelOwnerId: "qjs-owner-1",
				session,
				restrictHostAccess: true,
				allowToolBridge: true,
			},
		);
		expect(probes.exitCode).toBe(0);
		const parsed = JSON.parse(probes.output.trim()) as Record<string, unknown>;
		expect(parsed.process).toBe("undefined");
		expect(parsed.globalProcess).toBe("undefined");
		expect(parsed.bun).toBe("undefined");
		expect(parsed.globalBun).toBe("undefined");
		expect(parsed.require).toBe("undefined");
		expect(parsed.fs).toBe("undefined");
		expect(parsed.fetch).toBe("undefined");
		expect(parsed.wasm).toBe("undefined");
		expect(parsed.env).toBe("undefined");
		expect(parsed.read).toBe("undefined");
		expect(parsed.write).toBe("undefined");
		expect(parsed.dynamicProcess).toBe("undefined");
		expect(parsed.dynamicBun).toBe("undefined");
		expect(parsed.globalKeys).toEqual([]);

		for (const blocked of [
			`process.env`,
			`Bun.file("package.json")`,
			`require("node:fs")`,
			`await import("node:fs")`,
			`import fs from "node:fs"; fs.readFileSync("package.json")`,
		]) {
			const res = await executeQuickJs(blocked, {
				sessionId: "qjs-isolation-2",
				kernelOwnerId: "qjs-owner-1",
				session,
				restrictHostAccess: true,
				allowToolBridge: true,
			});
			expect(res.exitCode).toBe(1);
		}
	});

	test("persists top-level bindings across cells and disposes with owner", async () => {
		const session = makeSession();
		const r1 = await executeQuickJs(
			`var v = 10; const c = 20; let l = 5; function add(x) { return x + v + c + l; }`,
			{
				sessionId: "qjs-persist",
				kernelOwnerId: "qjs-owner-dispose",
				session,
				restrictHostAccess: true,
				allowToolBridge: true,
			},
		);
		expect(r1.exitCode).toBe(0);

		const r2 = await executeQuickJs(`add(7)`, {
			sessionId: "qjs-persist",
			kernelOwnerId: "qjs-owner-dispose",
			session,
			restrictHostAccess: true,
			allowToolBridge: true,
		});
		expect(r2.exitCode).toBe(0);
		expect(r2.output.trim()).toBe("42");

		await disposeVmContextsByOwner("qjs-owner-dispose");

		const r3 = await executeQuickJs(`typeof add`, {
			sessionId: "qjs-persist",
			kernelOwnerId: "qjs-owner-dispose",
			session,
			restrictHostAccess: true,
			allowToolBridge: true,
		});
		expect(r3.exitCode).toBe(0);
		expect(r3.output.trim()).toBe("undefined");
	});

	test("interrupts synchronous infinite loops and enforces memory limit", async () => {
		const session = makeSession();
		const started = Date.now();
		const loop = await executeQuickJs(`while (true) {}`, {
			sessionId: "qjs-loop",
			session,
			timeoutMs: 120,
			restrictHostAccess: true,
			allowToolBridge: true,
		});
		expect(loop.cancelled).toBe(true);
		expect(Date.now() - started).toBeLessThan(2000);

		const oom = await executeQuickJs(`const big = []; while (true) { big.push(new Array(200_000).fill("x")); }`, {
			sessionId: "qjs-oom",
			session,
			timeoutMs: 3000,
			restrictHostAccess: true,
			allowToolBridge: true,
		});
		expect(oom.exitCode === 1 || oom.cancelled).toBe(true);
	});

	test("bridges tools.* with approval gate, statusEvents, subCalls, and base64 redaction", async () => {
		let writes = 0;
		const runner = {
			consumeToolCallEmitted: () => false,
			hasHandlers: () => false,
			hasUI: () => true,
			getUIContext: () => ({ select: async () => "Deny" }),
			emit: async () => {},
			emitToolResult: async () => undefined,
			sessionId: "",
		} as unknown as ConstructorParameters<typeof ExtensionToolWrapper>[1];

		const readTool = makeTool(
			"read",
			{
				type: "object",
				properties: { path: { type: "string" } },
				required: ["path"],
				additionalProperties: false,
			},
			args => ({ content: [{ type: "text", text: `content:${(args as { path: string }).path}` }] }),
		);
		const writeTool = new ExtensionToolWrapper(
			makeTool(
				"write",
				{
					type: "object",
					properties: { path: { type: "string" }, content: { type: "string" } },
					required: ["path", "content"],
				},
				() => {
					writes++;
					return { content: [{ type: "text", text: "written" }] };
				},
			),
			runner,
		);
		const readImageTool = makeTool(
			"read_image",
			{
				type: "object",
				properties: { path: { type: "string" } },
				required: ["path"],
			},
			() => ({
				content: [
					{ type: "text", text: "image ok" },
					{ type: "image", data: "AAAA", mimeType: "image/png" },
				],
			}),
		);
		const tools = new Map<string, AgentTool>([
			["read", readTool],
			["read_image", readImageTool],
			["write", writeTool],
		]);
		const session = makeSession({
			codeMode: "hybrid",
			settings: makeSettings({ "tools.approvalMode": "always-ask" }),
			getEnabledToolNames: () => ["read", "read_image", "write"],
			getToolByName: (name: string) => tools.get(name),
		});

		const runCode = new RunCodeTool(session);
		const okRes = await runCode.execute(
			"tc-1",
			{
				code: `
					const text = await tools.read({ path: "README.md" });
					await tools.read_image({ path: "demo.png" });
					console.log({ data: "${"A".repeat(200)}" });
					display({ type: "json", ok: true });
					return text;
				`,
			},
			undefined,
			undefined,
			{ settings: makeSettings({ "tools.approvalMode": "yolo" }) } as AgentToolContext,
		);
		const outText = (okRes.content[0] as { text: string }).text;
		expect(outText).toContain("[base64 omitted]");
		expect(outText).toContain("content:README.md");
		expect(okRes.details?.isError).toBeUndefined();
		expect((okRes.details?.statusEvents?.length ?? 0) > 0).toBe(true);
		expect((okRes.details?.subCalls?.length ?? 0) > 0).toBe(true);

		const deniedRes = await runCode.execute(
			"tc-2",
			{ code: `await tools.write({ path: "x.txt", content: "secret" })` },
			undefined,
			undefined,
			{ settings: makeSettings({ "tools.approvalMode": "always-ask" }) } as AgentToolContext,
		);
		expect(deniedRes.details?.isError).toBe(true);
		expect((deniedRes.content[0] as { text: string }).text).toContain("denied by user");
		expect(writes).toBe(0);
	});
});

describe("500ms taint-tracked dry-run JSON Schema oracle", () => {
	const schemas = new Map<string, unknown>([
		[
			"read",
			{
				type: "object",
				properties: { path: { type: "string", minLength: 1 }, limit: { type: "integer", minimum: 1 } },
				required: ["path"],
				additionalProperties: false,
			},
		],
		[
			"write",
			{
				type: "object",
				properties: { path: { type: "string" }, content: { type: "string" } },
				required: ["path", "content"],
			},
		],
	]);

	test("rejects deterministic invalid literal arguments fast with zero real calls", async () => {
		const start = Date.now();
		const res = await dryRunValidateRunCode(`await tools.read({ wrongKey: 1 });`, { schemas });
		expect(res.ok).toBe(false);
		if (!res.ok) {
			expect(res.tool).toBe("read");
			expect(res.error).toContain('missing required property "path"');
		}
		expect(Date.now() - start).toBeLessThan(400);

		const badType = await dryRunValidateRunCode(`await tools.read({ path: 123 });`, { schemas });
		expect(badType.ok).toBe(false);
		if (!badType.ok) expect(badType.error).toContain("must be string");
	});

	test("propagates taint through tool results, chained access, and object spread", async () => {
		const chained = await dryRunValidateRunCode(
			`const r = await tools.read({ path: "a.txt" }); await tools.write({ path: "b.txt", content: r.text.slice(0, 10) });`,
			{ schemas },
		);
		expect(chained.ok).toBe(true);

		const spread = await dryRunValidateRunCode(
			`const r = await tools.read({ path: "a.txt" }); await tools.write({ ...r });`,
			{ schemas },
		);
		expect(spread.ok).toBe(true);

		const coerced = await dryRunValidateRunCode(
			`const r = await tools.read({ path: "a.txt" }); await tools.write({ path: "b.txt", content: String(r) });`,
			{ schemas },
		);
		expect(coerced.ok).toBe(true);
	});

	test("skips scripts with no tools reference and degrades gracefully on timeout", async () => {
		const skipped = await dryRunValidateRunCode(`1 + 2`, { schemas });
		expect(skipped).toEqual({ ok: true, skipped: true });

		const started = Date.now();
		const timedOut = await dryRunValidateRunCode(`tools; while (true) {}`, { schemas, deadlineMs: 120 });
		expect(timedOut.ok).toBe(true);
		expect(Date.now() - started).toBeLessThan(1500);
	});

	test("RunCodeTool rejects invalid literal args via dry-run before invoking any real tool", async () => {
		let readCalls = 0;
		const readTool = makeTool(
			"read",
			{
				type: "object",
				properties: { path: { type: "string" } },
				required: ["path"],
				additionalProperties: false,
			},
			() => {
				readCalls++;
				return { content: [{ type: "text", text: "ok" }] };
			},
		);
		const session = makeSession({
			codeMode: "hybrid",
			getEnabledToolNames: () => ["read"],
			getToolByName: (name: string) => (name === "read" ? readTool : undefined),
		});
		const tool = new RunCodeTool(session);
		const res = await tool.execute("tc-dry", { code: `await tools.read({ bogus: true })` });
		expect(readCalls).toBe(0);
		expect(res.details?.isError).toBe(true);
		expect(res.details?.preflightError).toContain("Invalid arguments for tools.read");
	});
});

describe("OS confinement on JS eval subprocess", () => {
	test("invokes confineArgv and fails closed with ConfinementRequiredError when confinement fails", async () => {
		const calls: Array<{ argv: readonly string[]; policy: SandboxPolicy }> = [];
		const sandbox = {
			available: async () => true,
			confine: async (argv: readonly string[], policy: SandboxPolicy) => {
				calls.push({ argv, policy });
				throw new SandboxUnavailableError(policy.mode, "mock backend unavailable");
			},
		};
		const session = makeSession({
			settings: makeSettings({ "tools.approvalMode": "review", "tools.sandboxMode": "workspace-write" }),
		});
		await expect(
			executeInVmContext({
				sessionKey: "sandbox-fail-closed",
				sessionId: "sandbox-fail-closed",
				ownerId: "sandbox-test-owner",
				cwd: process.cwd(),
				session,
				context: { sandbox } as unknown as AgentToolContext,
				code: `1 + 1`,
				filename: "confined.js",
				runState: {},
			}),
		).rejects.toBeInstanceOf(ConfinementRequiredError);
		expect(calls.length).toBe(1);
		expect(calls[0]?.policy.mode).toBe("workspace-write");
		expect(calls[0]?.argv.some(part => part.includes("__musepi_worker_js_eval_process"))).toBe(true);
	});
});

describe("SessionProviderBoundary automatic direct-mode history projection", () => {
	function makeBoundary(codeMode: "off" | "hybrid" | "code-only" | undefined) {
		const seen: AgentMessage[][] = [];
		const boundary = new SessionProviderBoundary({
			agent: { state: { messages: [] } } as unknown as Agent,
			sessionManager: {} as unknown as SessionManager,
			settings: makeSettings(),
			modelRegistry: {} as unknown as ModelRegistry,
			model: () => undefined,
			sessionId: () => "proj-test",
			codeMode: () => codeMode,
			localProtocolOptions: () => ({ getArtifactsDir: () => null, getSessionId: () => "proj-test" }),
			transformContext: messages => messages,
			convertToLlm: messages => {
				seen.push(messages);
				return messages as never;
			},
			onPayload: undefined,
			onResponse: undefined,
			onSseEvent: undefined,
			obfuscator: undefined,
		});
		return { boundary, seen };
	}

	const history: AgentMessage[] = [
		{
			role: "assistant",
			content: [
				{
					type: "toolCall",
					id: "rc-1",
					name: "run_code",
					arguments: { code: `await tools.read({ path: "a.txt" })` },
				},
				{
					type: "toolCall",
					id: "ws-1",
					name: "wait_for_script",
					arguments: { scriptId: "sc-1" },
				},
			],
		} as unknown as AssistantMessage,
		{
			role: "toolResult",
			toolCallId: "rc-1",
			toolName: "run_code",
			content: [{ type: "text", text: "file body" }],
			details: {
				subCalls: [
					{
						toolCallId: "sub-1",
						name: "read",
						args: { path: "a.txt" },
						startedAt: 1,
						running: false,
						result: {
							toolName: "read",
							content: [{ type: "text", text: "file body" }],
							isError: false,
							timestamp: 2,
						},
					},
				],
			},
			isError: false,
			timestamp: 2,
		} as unknown as ToolResultMessage,
		{
			role: "toolResult",
			toolCallId: "ws-1",
			toolName: "wait_for_script",
			content: [{ type: "text", text: "done" }],
			isError: false,
			timestamp: 3,
		} as unknown as ToolResultMessage,
	];

	test("projects run_code and hides wait_for_script when codeMode is off without mutating input", async () => {
		const { boundary, seen } = makeBoundary("off");
		await boundary.convertMessagesToLlm(history);
		expect(seen.length).toBe(1);
		const projected = seen[0]!;
		const assistant = projected[0] as AssistantMessage;
		expect(assistant.content.map(b => (b.type === "toolCall" ? b.name : b.type))).toEqual(["read"]);
		expect((projected[1] as ToolResultMessage).toolName).toBe("read");
		expect(projected.length).toBe(2);
		// Original persisted history stays intact.
		expect(((history[0] as AssistantMessage).content[0] as { name: string }).name).toBe("run_code");
	});

	test("leaves run_code history untouched when codeMode is hybrid or code-only", async () => {
		for (const mode of ["hybrid", "code-only"] as const) {
			const { boundary, seen } = makeBoundary(mode);
			await boundary.convertMessagesToLlm(history);
			expect(seen[0]).toBe(history);
		}
	});
});
