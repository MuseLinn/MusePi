import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentMessage, AgentTool, AgentToolResult } from "@musepi/pi-agent-core";
import type { AssistantMessage, ToolResultMessage } from "@musepi/pi-ai";
import { removeSyncWithRetries } from "@musepi/pi-utils";
import type { Settings } from "../src/config/settings";
import type { ExecutorBackend, ExecutorBackendExecOptions, ExecutorBackendResult } from "../src/eval/backend";
import { disposeVmContextsByOwner } from "../src/eval/js/context-manager";
import { JsRuntime } from "../src/eval/js/shared/runtime";
import { callSessionTool, EVAL_SUBCALL_OP } from "../src/eval/js/tool-bridge";
import { WorkerCore } from "../src/eval/js/worker-core";
import type { Transport, WorkerInbound, WorkerOutbound } from "../src/eval/js/worker-protocol";
import type { ToolSession } from "../src/tools";
import { BUILTIN_TOOLS } from "../src/tools";
import {
	directToolNamesForMode,
	RUN_CODE_MAX_SUBCALLS,
	runCodeEvalSessionId,
	RunCodeTool,
} from "../src/tools/run-code";
import { disposeRunCodeJobs, getRunCodeJobRegistry } from "../src/tools/run-code-jobs";
import { redactRunCodeOutput, resolveRunCodeLogDir, spillRunCodeOutputLog } from "../src/tools/run-code-output";
import { parseScriptDirective, preflightRunCode } from "../src/tools/run-code-preflight";
import { projectMessagesForDirectMode } from "../src/tools/run-code-projection";
import { WaitForScriptTool } from "../src/tools/wait-for-script";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		removeSyncWithRetries(dir);
	}
});

function settings(values: Record<string, unknown> = {}): Settings {
	return { get: (key: string) => values[key] } as unknown as Settings;
}

function stubSession(over: Partial<ToolSession> = {}): ToolSession {
	return {
		cwd: "/repo",
		settings: settings(),
		...over,
	} as unknown as ToolSession;
}

function makeBackendResult(output: string, overrides: Partial<ExecutorBackendResult> = {}): ExecutorBackendResult {
	return {
		output,
		exitCode: 0,
		cancelled: false,
		truncated: false,
		artifactId: undefined,
		totalLines: output.split("\n").length,
		totalBytes: output.length,
		outputLines: output.split("\n").length,
		outputBytes: output.length,
		displayOutputs: [],
		...overrides,
	};
}

function recordingTool(name: string, parameters: unknown = { type: "object", properties: {} }): AgentTool {
	return {
		name,
		label: name,
		description: name,
		parameters: parameters as never,
		execute: async (): Promise<AgentToolResult<unknown, never>> => ({
			content: [{ type: "text", text: `${name} ok` }],
		}),
	} as unknown as AgentTool;
}

describe("run_code host isolation & session key", () => {
	test("runCodeEvalSessionId appends :run_code once", () => {
		expect(runCodeEvalSessionId("js:session:abc")).toBe("js:session:abc:run_code");
		expect(runCodeEvalSessionId("js:session:abc:run_code")).toBe("js:session:abc:run_code");
	});

	test("run_code JsRuntime blocks host escapes while keeping tools.* bridge, cwd, and stdout working", async () => {
		const cwd = await makeTempDir("musepi-run-code-rt-");
		const runtime = new JsRuntime({
			initialCwd: cwd,
			sessionId: "run-code-sandbox-test",
			restrictHostAccess: true,
			allowToolBridge: true,
		});
		const outputs: string[] = [];
		const called: Array<{ name: string; args: unknown }> = [];
		const hooks = {
			onText: (chunk: string) => outputs.push(chunk),
			onDisplay: () => {},
			callTool: async (name: string, args: unknown) => {
				called.push({ name, args });
				return "bridged ok";
			},
		};
		try {
			const bridged = await runtime.run(
				`process.stdout.write("hi:" + process.cwd()); return await tools.read({ path: "a.txt" });`,
				"ok.js",
				hooks,
			);
			expect(bridged).toBe("bridged ok");
			expect(called).toEqual([{ name: "read", args: { path: "a.txt" } }]);
			expect(outputs.join("")).toBe(`hi:${cwd}`);

			const expr = await runtime.run(`2 + 3`, "expr.js", hooks);
			expect(expr).toBe(5);

			// Non-async top-level var/const/let/function declarations persist across calls.
			await runtime.run(
				`var keptVar = 40; const keptConst = 2; function keptAdd(x) { return x + keptVar; }`,
				"decl.js",
				hooks,
			);
			expect(await runtime.run(`keptAdd(keptConst)`, "use-decl.js", hooks)).toBe(42);

			for (const snippet of [
				`await read("package.json")`,
				`await write("escape.txt", "x")`,
				`env("PATH")`,
				`require("node:fs")`,
				`createRequire("file:///repo/index.js")`,
				`fs.readFileSync("package.json")`,
				`await import("node:fs")`,
				`import fs from "node:fs"; fs.readFileSync("package.json")`,
				`process.env`,
				`process.getBuiltinModule("node:fs")`,
				`Bun.file("package.json")`,
				`await agent({ prompt: "hi" })`,
			]) {
				await expect(runtime.run(snippet, "blocked.js", hooks)).rejects.toThrow(/disabled in run_code/);
			}
		} finally {
			runtime.dispose();
		}
	});

	test("WorkerCore refuses reusing an existing runtime with mismatched sandbox flags", async () => {
		const cwd = await makeTempDir("musepi-wc-sandbox-");
		const hostListeners = new Set<(message: WorkerOutbound) => void>();
		const workerListeners = new Set<(message: WorkerInbound) => void>();
		const transport: Transport = {
			send: msg => queueMicrotask(() => hostListeners.forEach(fn => fn(msg))),
			onMessage: handler => {
				workerListeners.add(handler);
				return () => workerListeners.delete(handler);
			},
			close: () => {},
		};
		const core = new WorkerCore(transport, {
			mode: "inline",
			interceptUnhandledRejections: () => () => {},
		});
		const send = (msg: WorkerInbound) => queueMicrotask(() => workerListeners.forEach(fn => fn(msg)));
		const waitFor = (pred: (m: WorkerOutbound) => boolean) => {
			const { promise, resolve } = Promise.withResolvers<WorkerOutbound>();
			const listener = (m: WorkerOutbound) => {
				if (!pred(m)) return;
				hostListeners.delete(listener);
				resolve(m);
			};
			hostListeners.add(listener);
			return promise;
		};
		try {
			const ready = waitFor(m => m.type === "ready");
			send({ type: "init", snapshot: { cwd, sessionId: "s1", restrictHostAccess: false } });
			await ready;

			const failed = waitFor(m => m.type === "init-failed");
			send({
				type: "init",
				snapshot: { cwd, sessionId: "s1", restrictHostAccess: true, allowToolBridge: true },
			});
			expect(await failed).toMatchObject({
				type: "init-failed",
				error: { message: "JS worker sandbox flags do not match the existing runtime" },
			});
		} finally {
			core.dispose();
		}
	});

	test("bridge refuses recursive run_code and wait_for_script inside scripts", async () => {
		const session = stubSession({
			getToolByName: (name: string) => recordingTool(name),
		});
		await expect(callSessionTool("run_code", { code: "1" }, { session, toolAllowAll: true })).rejects.toThrow(
			"cannot be called recursively",
		);
		await expect(
			callSessionTool("wait_for_script", { action: "status", scriptId: "sc-1" }, { session, toolAllowAll: true }),
		).rejects.toThrow("must be called directly");
	});
});

describe("run-code preflight & @script directive", () => {
	test("strips leading @script directive without shifting line numbers", () => {
		const src = `// @script: {"startInBackground": true}\nconst a = 1;\nconst b = ;`;
		const parsed = parseScriptDirective(src);
		expect(parsed.ok).toBe(true);
		expect(parsed.startInBackground).toBe(true);
		expect(parsed.code.split("\n")[2]).toBe("const b = ;");
	});

	test("rejects malformed @script directive JSON", async () => {
		const res = await preflightRunCode(`// @script: {nope}\n1;`, { mode: "hybrid" });
		expect(res.ok).toBe(false);
		if (!res.ok) expect(res.error).toContain("Invalid @script directive");
	});

	test("RunCodeTool rejects syntax errors and invalid static tool calls without starting backend", async () => {
		let backendCalls = 0;
		const backend: ExecutorBackend = {
			id: "js",
			label: "JS",
			highlightLang: "javascript",
			isAvailable: async () => true,
			execute: async () => {
				backendCalls++;
				return makeBackendResult("should not run");
			},
		};
		const readTool = recordingTool("read", {
			type: "object",
			properties: { path: { type: "string" } },
			required: ["path"],
			additionalProperties: false,
		});
		const session = stubSession({
			codeMode: "hybrid",
			getEnabledToolNames: () => ["read", "bash"],
			getToolByName: (name: string) => (name === "read" ? readTool : undefined),
		});
		const tool = new RunCodeTool(session, { backend });

		const syntaxRes = await tool.execute("id-1", {
			code: `// @script: {"startInBackground": false}\nconst x = 1;\nconst bad = ;`,
		});
		expect(syntaxRes.isError).toBe(true);
		expect(syntaxRes.details?.preflightError).toContain("line 3");
		expect(syntaxRes.details?.exitCode).toBe(1);
		expect(backendCalls).toBe(0);

		const typoDot = await tool.execute("id-2", { code: `await tools.raed({ path: "a" });` });
		expect(typoDot.isError).toBe(true);
		expect(typoDot.details?.preflightError).toContain('Did you mean "tools.read"?');
		expect(typoDot.details?.preflightError).toContain("Expected signature: tools.read(");
		expect(backendCalls).toBe(0);

		const typoBracket = await tool.execute("id-3", { code: `await tools["raed"]({ path: "a" });` });
		expect(typoBracket.isError).toBe(true);
		expect(typoBracket.details?.preflightError).toContain("Expected signature:");
		expect(backendCalls).toBe(0);

		const aliasInternal = await tool.execute("id-4", { code: `await tool.__agent__({});` });
		expect(aliasInternal.isError).toBe(true);
		expect(aliasInternal.details?.preflightError).toContain("eval-internal machinery");
		expect(backendCalls).toBe(0);
	});

	test("allows dynamic computed keys, shadowed local tools binding, and valid TS syntax", async () => {
		const res = await preflightRunCode(
			`
interface Req { path: string; }
const req: Req = { path: "a.ts" };
const name = "read";
await tools[name](req);
await tools[\`read\`](req);
function localTest(tools: { custom(): void }) {
	tools.custom();
}
localTest({ custom() {} });
await tools.read(req);
`,
			{ mode: "hybrid", callableNames: new Set(["read", "bash"]) },
		);
		expect(res.ok).toBe(true);
	});

	test("RunCodeTool passes isolated :run_code sessionId and restrictHostAccess + allowToolBridge", async () => {
		const seen: ExecutorBackendExecOptions[] = [];
		const backend: ExecutorBackend = {
			id: "js",
			label: "JS",
			highlightLang: "javascript",
			isAvailable: async () => true,
			execute: async (_code, opts) => {
				seen.push(opts);
				return makeBackendResult("ok");
			},
		};
		const session = stubSession({
			codeMode: "hybrid",
			getEvalSessionId: () => "js:session-42",
		});
		const tool = new RunCodeTool(session, { backend });
		await tool.execute("id", { code: "1 + 1" });
		expect(seen[0]?.sessionId).toBe("js:session-42:run_code");
		expect(seen[0]?.restrictHostAccess).toBe(true);
		expect(seen[0]?.allowToolBridge).toBe(true);
	});
});

describe("run_code output ledger & spill log", () => {
	test("spills redacted full output when truncated and mentions path in marker; skips when short", async () => {
		const logDir = await makeTempDir("musepi-run-code-logs-");
		const huge = `Authorization: Bearer sk-super-secret-token-123456\napiKey="secret-key-abcdef123456"\n${"A".repeat(9000)}`;
		const backend: ExecutorBackend = {
			id: "js",
			label: "JS",
			highlightLang: "javascript",
			isAvailable: async () => true,
			execute: async () => makeBackendResult(huge),
		};
		const tool = new RunCodeTool(stubSession({ codeMode: "hybrid" }), { backend, logDir });
		const truncated = await tool.execute("t1", { code: "1" });
		const logPath = truncated.details?.outputLogPath;
		expect(logPath).toBeDefined();
		expect(truncated.details?.truncated).toBe(true);
		expect((truncated.content[0] as { text: string }).text).toContain(logPath!);
		const saved = await Bun.file(logPath!).text();
		expect(saved).not.toContain("sk-super-secret-token-123456");
		expect(saved).not.toContain("secret-key-abcdef123456");
		expect(saved).toContain("[redacted]");
		expect(saved.length).toBeGreaterThan(8000);

		const shortBackend: ExecutorBackend = {
			...backend,
			execute: async () => makeBackendResult("short"),
		};
		const shortTool = new RunCodeTool(stubSession({ codeMode: "hybrid" }), { backend: shortBackend, logDir });
		const short = await shortTool.execute("t2", { code: "1" });
		expect(short.details?.outputLogPath).toBeUndefined();
	});

	test("falls back to os.tmpdir() instead of ~/.musepi when session has no artifact/session dir", () => {
		const dir = resolveRunCodeLogDir(stubSession({ cwd: "/repo" }));
		expect(dir.startsWith(os.tmpdir())).toBe(true);
		expect(dir).not.toContain(`${path.sep}.musepi${path.sep}`);
	});

	test("evicts oldest spill logs past maxFiles while keeping newest file", async () => {
		const logDir = await makeTempDir("musepi-run-code-lru-");
		const p1 = await spillRunCodeOutputLog("one", { session: null, logDir, scriptId: "s1", maxFiles: 2 });
		await Bun.sleep(15);
		const p2 = await spillRunCodeOutputLog("two", { session: null, logDir, scriptId: "s2", maxFiles: 2 });
		await Bun.sleep(15);
		const p3 = await spillRunCodeOutputLog("three", { session: null, logDir, scriptId: "s3", maxFiles: 2 });
		expect(p1 && p2 && p3).toBeTruthy();
		const files = (await fs.readdir(logDir)).filter(name => name.endsWith(".log"));
		expect(files.length).toBe(2);
		expect(files.some(name => p1!.endsWith(name))).toBe(false);
		expect(files.some(name => p3!.endsWith(name))).toBe(true);
	});

	test("redactRunCodeOutput strips inline base64 payloads", () => {
		const b64 = "A".repeat(160);
		expect(redactRunCodeOutput(`{"data":"${b64}"}`)).toBe('{"data":"[base64 omitted]"}');
	});
});

describe("background run_code + wait_for_script", () => {
	test("BUILTIN_TOOLS and directToolNamesForMode expose wait_for_script only when codeMode is non-off", async () => {
		expect(await BUILTIN_TOOLS.wait_for_script(stubSession())).toBeNull();
		expect(await BUILTIN_TOOLS.wait_for_script(stubSession({ codeMode: "off" }))).toBeNull();
		expect((await BUILTIN_TOOLS.wait_for_script(stubSession({ codeMode: "code-only" })))?.name).toBe(
			"wait_for_script",
		);
		const all = ["read", "bash", "task", "run_code", "wait_for_script"];
		expect(directToolNamesForMode(all, "code-only")).toEqual(["run_code", "wait_for_script"]);
		expect(directToolNamesForMode(all, "script")).toEqual(["task", "run_code", "wait_for_script"]);
		expect(directToolNamesForMode(all, "hybrid")).toEqual(all);
	});

	test("supports background launch, directive, prefix matching, wait timeout, completion, kill, and session isolation", async () => {
		const gate = Promise.withResolvers<void>();
		let abortedBySignal = false;
		const backend: ExecutorBackend = {
			id: "js",
			label: "JS",
			highlightLang: "javascript",
			isAvailable: async () => true,
			execute: async (_code, opts) => {
				if (opts.signal?.aborted) {
					abortedBySignal = true;
					return makeBackendResult("", { cancelled: true, exitCode: undefined });
				}
				const onAbort = () => {
					abortedBySignal = true;
					gate.resolve();
				};
				opts.signal?.addEventListener("abort", onAbort, { once: true });
				try {
					await gate.promise;
				} finally {
					opts.signal?.removeEventListener("abort", onAbort);
				}
				return abortedBySignal
					? makeBackendResult("", { cancelled: true, exitCode: undefined })
					: makeBackendResult("background finished");
			},
		};
		const sessionA = stubSession({ codeMode: "hybrid" });
		const sessionB = stubSession({ codeMode: "hybrid" });
		const runA = new RunCodeTool(sessionA, { backend });
		const waitA = new WaitForScriptTool(sessionA);
		const waitB = new WaitForScriptTool(sessionB);

		const launched = await runA.execute("bg-1", {
			title: "long task",
			code: `// @script: {"startInBackground": true}\n1 + 1;`,
		});
		const scriptId = launched.details?.scriptId!;
		expect(launched.details?.background).toBe(true);
		expect(scriptId).toMatch(/^sc-/);

		// Session isolation: sessionB cannot see sessionA's script.
		await expect(waitB.execute("w0", { action: "status", scriptId })).rejects.toThrow("No background script");

		// Wait timeout returns running (non-error).
		const timedOut = await waitA.execute("w1", { action: "wait", scriptId: scriptId.slice(0, 7), timeout: 0.03 });
		expect(timedOut.isError).toBeFalsy();
		expect(timedOut.details?.status).toBe("running");

		// Complete script and wait for result.
		gate.resolve();
		const done = await waitA.execute("w2", { action: "wait", scriptId, timeout: 5 });
		expect(done.isError).toBeFalsy();
		expect(done.details?.status).toBe("done");
		expect((done.content[0] as { text: string }).text).toContain("background finished");

		// Explicit background: false overrides directive.
		const fg = await runA.execute("fg-1", {
			background: false,
			code: `// @script: {"startInBackground": true}\n1 + 1;`,
		});
		expect(fg.details?.background).toBeUndefined();

		// Ambiguous prefix detection and kill semantics.
		const reg = getRunCodeJobRegistry(sessionA);
		const j1 = reg.register({ scriptId: "sc-same-1111" });
		const j2 = reg.register({ scriptId: "sc-same-2222" });
		await expect(waitA.execute("w3", { action: "status", scriptId: "sc-same-" })).rejects.toThrow("Ambiguous");

		const killed = await waitA.execute("w4", { action: "kill", scriptId: "sc-same-1" });
		expect(killed.isError).toBeFalsy();
		expect(killed.details?.status).toBe("killed");
		expect(j1.signal.aborted).toBe(true);
		// Late settle must not overwrite killed status.
		j1.settle({ status: "error", output: "late", exitCode: 1, error: "late" });
		expect(reg.status("sc-same-1111").status).toBe("killed");

		disposeRunCodeJobs(sessionA);
		expect(j2.signal.aborted).toBe(true);
		expect(abortedBySignal).toBe(false);

		// Owner disposal via disposeVmContextsByOwner aborts background jobs cleanly.
		const ownedSession = stubSession({
			codeMode: "hybrid",
			getEvalKernelOwnerId: () => "owner-run-code-dispose-test",
		});
		const ownedJob = getRunCodeJobRegistry(ownedSession).register({ scriptId: "sc-owned-1" });
		await disposeVmContextsByOwner("owner-run-code-dispose-test");
		expect(ownedJob.signal.aborted).toBe(true);
		expect(() => getRunCodeJobRegistry(ownedSession).status("sc-owned-1")).toThrow("No background script");
	});

	test("huge wait timeout is clamped to 32-bit max instead of overflowing and firing immediately", async () => {
		const session = stubSession({ codeMode: "hybrid" });
		const reg = getRunCodeJobRegistry(session);
		const job = reg.register({ scriptId: "sc-clamp-1" });
		setTimeout(() => job.settle({ status: "done", output: "finished", exitCode: 0 }), 25);
		const snap = await reg.wait("sc-clamp-1", 1e12);
		expect(snap.status).toBe("done");
		disposeRunCodeJobs(session);
	});
});

describe("cross-mode history projection", () => {
	test("expands run_code subCalls/statusEvents into direct pairs and hides wait_for_script without mutating input", () => {
		const assistant: AssistantMessage = {
			role: "assistant",
			api: "openai-responses",
			provider: "openai",
			model: "gpt-4o",
			stopReason: "toolUse",
			timestamp: 100,
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			content: [
				{ type: "text", text: "Checking" },
				{ type: "toolCall", id: "rc-1", name: "run_code", arguments: { code: "await tools.read({})" } },
				{ type: "toolCall", id: "ws-1", name: "wait_for_script", arguments: { action: "wait", scriptId: "sc-1" } },
			],
		};
		const rcResult: ToolResultMessage = {
			role: "toolResult",
			toolCallId: "rc-1",
			toolName: "run_code",
			content: [{ type: "text", text: "done" }],
			isError: false,
			timestamp: 200,
			details: {
				subCalls: [
					{
						toolCallId: "sub-1",
						name: "widget",
						args: { title: "Chart" },
						startedAt: 110,
						running: false,
						result: {
							role: "toolResult",
							toolCallId: "sub-1",
							toolName: "widget",
							content: [{ type: "text", text: "Chart rendered" }],
							details: { title: "Chart" },
							isError: false,
							timestamp: 120,
						},
					},
				],
				statusEvents: [
					{ op: "log", message: "skip me" },
					{
						op: "read",
						tool: "read",
						toolCallId: "evt-1",
						status: "done",
						ok: true,
						startedAt: 130,
						durationMs: 10,
						argsPreview: JSON.stringify({ path: "README.md" }),
						outputPreview: "hello",
					},
					{
						op: "widget",
						tool: "widget",
						toolCallId: "sub-1",
						status: "done",
						ok: true,
					},
				],
			},
		};
		const wsResult: ToolResultMessage = {
			role: "toolResult",
			toolCallId: "ws-1",
			toolName: "wait_for_script",
			content: [{ type: "text", text: "Script sc-1: done" }],
			isError: false,
			timestamp: 210,
		};
		const onlyWaitAssistant: AssistantMessage = {
			...assistant,
			timestamp: 300,
			content: [
				{
					type: "toolCall",
					id: "ws-2",
					name: "wait_for_script",
					arguments: { action: "status", scriptId: "sc-1" },
				},
			],
		};
		const ws2Result: ToolResultMessage = {
			...wsResult,
			toolCallId: "ws-2",
			timestamp: 310,
		};
		const input: AgentMessage[] = [assistant, rcResult, wsResult, onlyWaitAssistant, ws2Result];
		const snapshot = JSON.stringify(input);
		const projected = projectMessagesForDirectMode(input);

		expect(JSON.stringify(input)).toBe(snapshot);
		expect(projected.length).toBe(3);
		const pAssistant = projected[0] as AssistantMessage;
		expect(pAssistant.content.map(block => (block.type === "toolCall" ? block.name : block.type))).toEqual([
			"text",
			"widget",
			"read",
		]);
		const r1 = projected[1] as ToolResultMessage;
		const r2 = projected[2] as ToolResultMessage;
		expect(r1.toolName).toBe("widget");
		expect(r1.toolCallId).toBe("sub-1");
		expect(r2.toolName).toBe("read");
		expect(r2.toolCallId).toBe("evt-1");
		expect((pAssistant.content[2] as { arguments: Record<string, unknown> }).arguments).toEqual({
			path: "README.md",
		});
	});
});

describe("run_code streaming perf & subCalls capping", () => {
	test("strips stale partialResult, caps subCalls at 64 with total/dropped counts, and reuses settled refs", async () => {
		const emittedSubRefs: Array<ReadonlyArray<{ toolCallId: string; running?: boolean }>> = [];
		const backend: ExecutorBackend = {
			id: "js",
			label: "JS",
			highlightLang: "javascript",
			isAvailable: async () => true,
			execute: async (_code, opts) => {
				for (let i = 0; i < RUN_CODE_MAX_SUBCALLS + 10; i++) {
					const id = `sub-${i}`;
					opts.onStatus?.({ op: EVAL_SUBCALL_OP, phase: "start", toolCallId: id, name: "widget", args: { i } });
					opts.onStatus?.({
						op: EVAL_SUBCALL_OP,
						phase: "update",
						toolCallId: id,
						name: "widget",
						args: { i },
						partialResult: {
							role: "toolResult",
							toolCallId: id,
							toolName: "widget",
							content: [{ type: "text", text: "partial" }],
							timestamp: 1,
						},
					});
					opts.onStatus?.({
						op: EVAL_SUBCALL_OP,
						phase: "done",
						toolCallId: id,
						name: "widget",
						args: { i },
						result: {
							role: "toolResult",
							toolCallId: id,
							toolName: "widget",
							content: [{ type: "text", text: "final" }],
							timestamp: 2,
						},
					});
				}
				// Wait past throttle window then emit non-visual read event.
				await Bun.sleep(120);
				opts.onStatus?.({
					op: "read",
					tool: "read",
					toolCallId: "read-after",
					status: "done",
					ok: true,
				});
				return makeBackendResult("ok");
			},
		};
		const tool = new RunCodeTool(stubSession({ codeMode: "code-only" }), { backend });
		const res = await tool.execute("perf-1", { code: "run()" }, undefined, partial => {
			const details = partial.details as { subCalls?: Array<{ toolCallId: string; running?: boolean }> } | undefined;
			if (details?.subCalls) emittedSubRefs.push(details.subCalls);
		});

		expect(res.details?.subCalls?.length).toBe(RUN_CODE_MAX_SUBCALLS);
		expect(res.details?.totalSubCalls).toBe(RUN_CODE_MAX_SUBCALLS + 10);
		expect(res.details?.droppedSubCalls).toBe(10);
		expect(res.details?.subCalls?.[0]?.toolCallId).toBe("sub-0");
		expect(res.details?.subCalls?.at(-1)?.toolCallId).toBe(`sub-${RUN_CODE_MAX_SUBCALLS + 9}`);
		for (const item of res.details?.subCalls ?? []) {
			expect(item.partialResult).toBeUndefined();
			expect(item.running).toBe(false);
		}
		// Last two updates: read-after did not clone settled subCalls array/items.
		expect(emittedSubRefs.length).toBeGreaterThanOrEqual(2);
		expect(emittedSubRefs.at(-1)).toBe(emittedSubRefs.at(-2));
	});
});
