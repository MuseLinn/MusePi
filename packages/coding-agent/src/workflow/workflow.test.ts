import { describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ToolSession } from "../tools/contract";
import { ListWorkflowsTool, RunWorkflowTool, WORKFLOW_TOOL_GUIDANCE } from "../tools/workflow";
import {
	createSessionWorkflowGateHandler,
	createWorkflowContext,
	defineWorkflow,
	discoverWorkflows,
	findWorkflowByName,
	loadWorkflow,
	runWorkflow,
	runWorkflowByName,
	type WorkflowAgentInvocation,
	type WorkflowAgentRunner,
	type WorkflowEvent,
	WorkflowGateRejectedError,
	WorkflowParallelItemError,
	WorkflowSchemaError,
	WorkflowSchemaValidationError,
	WorkflowVerificationError,
} from "./index";

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-dynamic-workflow-test-"));
	try {
		return await fn(dir);
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
}

describe("workflow primitives: phase", () => {
	test("tracks nested phase hierarchy, status, timings, and lifecycle events", async () => {
		const events: WorkflowEvent[] = [];
		const wf = defineWorkflow({
			name: "nested-phases",
			description: "Exercises nested and sequential phases",
			async run(ctx) {
				return ctx.phase("outer", async () => {
					const a = await ctx.phase("inner-a", async () => {
						await Bun.sleep(5);
						ctx.emit("checkpoint", { step: "a" });
						return 10;
					});
					const b = await ctx.phase("inner-b", async () => 32);
					return a + b;
				});
			},
		});

		const result = await runWorkflow(wf, {
			onEvent: event => events.push(event),
		});

		expect(result.status).toBe("done");
		expect(result.output).toBe(42);
		expect(result.durationMs).toBeGreaterThanOrEqual(0);
		expect(result.phases).toHaveLength(3);

		const [outer, innerA, innerB] = result.phases;
		expect(outer.name).toBe("outer");
		expect(outer.depth).toBe(0);
		expect(outer.parentId).toBeUndefined();
		expect(outer.status).toBe("done");
		expect(outer.durationMs).toBeGreaterThanOrEqual(0);

		expect(innerA.name).toBe("inner-a");
		expect(innerA.depth).toBe(1);
		expect(innerA.parentId).toBe(outer.id);
		expect(innerA.status).toBe("done");

		expect(innerB.name).toBe("inner-b");
		expect(innerB.depth).toBe(1);
		expect(innerB.parentId).toBe(outer.id);
		expect(innerB.status).toBe("done");

		const eventTypes = events.map(e => e.type);
		expect(eventTypes).toEqual([
			"workflow.start",
			"workflow.phase.start",
			"workflow.phase.start",
			"workflow.custom",
			"workflow.phase.end",
			"workflow.phase.start",
			"workflow.phase.end",
			"workflow.phase.end",
			"workflow.end",
		]);
		const customEvent = events.find(e => e.type === "workflow.custom");
		expect(customEvent?.type === "workflow.custom" ? customEvent.phaseId : undefined).toBe(innerA.id);
	});

	test("preserves parent phase links across concurrent sibling phases inside parallel()", async () => {
		const wf = defineWorkflow({
			name: "concurrent-phases",
			description: "Concurrent child phases under one parent",
			async run(ctx) {
				return ctx.phase("fanout", () =>
					ctx.parallel(
						["alpha", "beta", "gamma"],
						async label =>
							ctx.phase(`branch-${label}`, async () => {
								await Bun.sleep(label === "alpha" ? 15 : 5);
								return ctx.phase(`leaf-${label}`, async () => label.toUpperCase());
							}),
						{ concurrency: 3 },
					),
				);
			},
		});

		const result = await runWorkflow(wf);
		expect(result.status).toBe("done");
		expect(result.output).toEqual(["ALPHA", "BETA", "GAMMA"]);

		const fanout = result.phases.find(p => p.name === "fanout")!;
		expect(fanout.depth).toBe(0);
		for (const label of ["alpha", "beta", "gamma"]) {
			const branch = result.phases.find(p => p.name === `branch-${label}`)!;
			const leaf = result.phases.find(p => p.name === `leaf-${label}`)!;
			expect(branch.parentId).toBe(fanout.id);
			expect(branch.depth).toBe(1);
			expect(leaf.parentId).toBe(branch.id);
			expect(leaf.depth).toBe(2);
		}
	});

	test("records failed phase status and isolates throwing event listeners", async () => {
		const wf = defineWorkflow({
			name: "failing-phase",
			description: "Phase failure propagation",
			async run(ctx) {
				await ctx.phase("explode", async () => {
					throw new Error("boom in phase");
				});
			},
		});

		const result = await runWorkflow(wf, {
			onEvent: () => {
				throw new Error("subscriber failure must not break workflow");
			},
		});

		expect(result.status).toBe("failed");
		expect(result.error).toContain("boom in phase");
		expect(result.phases).toHaveLength(1);
		expect(result.phases[0].status).toBe("failed");
		expect(result.phases[0].error).toBe("boom in phase");
	});
});

describe("workflow primitives: parallel", () => {
	test("enforces bounded concurrency cap while preserving exact input order", async () => {
		const ctx = createWorkflowContext();
		try {
			const items = [50, 10, 40, 5, 30, 15, 25, 8];
			let inFlight = 0;
			let maxInFlight = 0;

			const outputs = await ctx.parallel(
				items,
				async (delayMs, index) => {
					inFlight++;
					maxInFlight = Math.max(maxInFlight, inFlight);
					try {
						await Bun.sleep(delayMs);
						return `${index}:${delayMs}`;
					} finally {
						inFlight--;
					}
				},
				{ concurrency: 2 },
			);

			expect(maxInFlight).toBeLessThanOrEqual(2);
			expect(maxInFlight).toBe(2);
			expect(outputs).toEqual(items.map((delayMs, index) => `${index}:${delayMs}`));
		} finally {
			ctx.dispose();
		}
	});

	test("attributes fail-fast errors to exact item index and cancels sibling worker signals", async () => {
		const ctx = createWorkflowContext();
		let siblingAborted = false;
		try {
			await expect(
				ctx.parallel(
					["ok-0", "fail-1", "slow-2"],
					async (item, _index, workerSignal) => {
						if (item === "fail-1") {
							await Bun.sleep(5);
							throw new Error("bad item");
						}
						if (item === "slow-2") {
							workerSignal.addEventListener("abort", () => {
								siblingAborted = true;
							});
							await Bun.sleep(100);
						}
						return item;
					},
					{ concurrency: 3, settle: "fail-fast" },
				),
			).rejects.toMatchObject({
				name: "WorkflowParallelItemError",
				itemIndex: 1,
				item: "fail-1",
			});

			expect(siblingAborted).toBe(true);
		} finally {
			ctx.dispose();
		}
	});

	test("supports all-settled mode with per-item attribution in input order", async () => {
		const ctx = createWorkflowContext();
		try {
			const settled = await ctx.parallel(
				["a", "b", "c"],
				async item => {
					if (item === "b") throw new Error("b broken");
					return item.toUpperCase();
				},
				{ concurrency: 2, settle: "all-settled" },
			);

			expect(settled).toHaveLength(3);
			expect(settled[0]).toEqual({ status: "fulfilled", value: "A" });
			expect(settled[1].status).toBe("rejected");
			if (settled[1].status === "rejected") {
				expect(settled[1].reason).toBeInstanceOf(WorkflowParallelItemError);
				const err = settled[1].reason as WorkflowParallelItemError;
				expect(err.itemIndex).toBe(1);
				expect(err.item).toBe("b");
				expect(err.message).toContain("b broken");
			}
			expect(settled[2]).toEqual({ status: "fulfilled", value: "C" });
		} finally {
			ctx.dispose();
		}
	});
});

describe("workflow primitives: pipeline", () => {
	test("executes item-based pipeline strictly sequentially passing previous output", async () => {
		const ctx = createWorkflowContext();
		try {
			let inFlight = 0;
			let maxInFlight = 0;
			const observedPrev: Array<number | undefined> = [];

			const outputs = await ctx.pipeline<number, number>([2, 3, 4], async (item, _index, prev) => {
				inFlight++;
				maxInFlight = Math.max(maxInFlight, inFlight);
				observedPrev.push(prev);
				try {
					await Bun.sleep(5);
					return (prev ?? 1) * item;
				} finally {
					inFlight--;
				}
			});

			expect(maxInFlight).toBe(1);
			expect(observedPrev).toEqual([undefined, 2, 6]);
			expect(outputs).toEqual([2, 6, 24]);
		} finally {
			ctx.dispose();
		}
	});

	test("executes heterogeneous stages sequentially and wraps named stages as phases", async () => {
		const wf = defineWorkflow({
			name: "stage-pipeline",
			description: "Threads output across named and anonymous stages",
			async run(ctx) {
				return ctx.pipeline<string>(
					[
						{ name: "trim", run: (raw: string) => raw.trim() },
						(cleaned: string) => cleaned.split(","),
						{ name: "format", run: (parts: string[]) => parts.map(p => p.toUpperCase()).join("|") },
					],
					"  one,two,three  ",
				);
			},
		});

		const result = await runWorkflow(wf);
		expect(result.status).toBe("done");
		expect(result.output).toBe("ONE|TWO|THREE");
		expect(result.phases.map(p => p.name)).toEqual(["trim", "format"]);
	});
});

describe("workflow primitives: agent & schema validation", () => {
	const findingSchema = {
		type: "object",
		additionalProperties: false,
		required: ["file", "severity", "line"],
		properties: {
			file: { type: "string", minLength: 1 },
			severity: { type: "string", enum: ["low", "medium", "high"] },
			line: { type: "integer", minimum: 1 },
		},
	} as const;

	test("parses fenced JSON text and passes strict schema validation on first attempt", async () => {
		const calls: WorkflowAgentInvocation[] = [];
		const runner: WorkflowAgentRunner = {
			async run(invocation) {
				calls.push(invocation);
				return {
					text: 'Here is the result:\n```json\n{"file":"src/app.ts","severity":"high","line":42}\n```',
				};
			},
		};

		const ctx = createWorkflowContext({ runner });
		try {
			const finding = await ctx.agent<{ file: string; severity: string; line: number }>({
				name: "auditor",
				prompt: "Audit src/app.ts",
				schema: findingSchema,
			});

			expect(finding).toEqual({ file: "src/app.ts", severity: "high", line: 42 });
			expect(calls).toHaveLength(1);
			expect(calls[0].attempt).toBe(1);
			expect(calls[0].repairFeedback).toBeUndefined();
		} finally {
			ctx.dispose();
		}
	});

	test("performs 1-shot schema-repair retry with field-level issues and succeeds on attempt 2", async () => {
		const calls: WorkflowAgentInvocation[] = [];
		const events: WorkflowEvent[] = [];
		const runner: WorkflowAgentRunner = {
			async run(invocation) {
				calls.push(invocation);
				if (invocation.attempt === 1) {
					return { data: { file: "src/app.ts", severity: "critical", line: "not-a-number" } };
				}
				return { data: { file: "src/app.ts", severity: "high", line: 12 } };
			},
		};

		const ctx = createWorkflowContext({ runner, onEvent: e => events.push(e) });
		try {
			const finding = await ctx.agent<{ file: string; severity: string; line: number }>({
				name: "repairable-agent",
				prompt: "Inspect src/app.ts",
				schema: findingSchema,
			});

			expect(finding).toEqual({ file: "src/app.ts", severity: "high", line: 12 });
			expect(calls).toHaveLength(2);
			expect(calls[1].attempt).toBe(2);
			expect(calls[1].repairFeedback).toBeDefined();
			expect(calls[1].repairFeedback?.issues.map(i => i.path)).toEqual(["severity", "line"]);
			expect(calls[1].prompt).toContain("severity");
			expect(calls[1].prompt).toContain("line");

			const agentEnds = events.filter(e => e.type === "workflow.agent.end");
			expect(agentEnds).toHaveLength(2);
			expect(agentEnds[0].status).toBe("retrying");
			expect(agentEnds[1].status).toBe("done");
		} finally {
			ctx.dispose();
		}
	});

	test("throws WorkflowSchemaValidationError with field-level details when repair retry still fails", async () => {
		const runner: WorkflowAgentRunner = {
			async run() {
				return { data: { file: "", severity: "unknown", extra: true } };
			},
		};

		const ctx = createWorkflowContext({ runner });
		try {
			let caught: unknown;
			try {
				await ctx.agent({
					name: "strict-agent",
					prompt: "Audit file",
					schema: findingSchema,
					schemaRepairRetries: 1,
				});
			} catch (err) {
				caught = err;
			}

			expect(caught).toBeInstanceOf(WorkflowSchemaValidationError);
			const err = caught as WorkflowSchemaValidationError;
			expect(err.attempts).toBe(2);
			const paths = err.issues.map(issue => issue.path);
			expect(paths).toContain("line");
			expect(paths).toContain("file");
			expect(paths).toContain("severity");
			expect(paths).toContain("extra");
			expect(err.message).toContain("strict-agent");
		} finally {
			ctx.dispose();
		}
	});

	test("rejects invalid schema definitions before invoking the runner", async () => {
		let invoked = false;
		const runner: WorkflowAgentRunner = {
			async run() {
				invoked = true;
				return { data: {} };
			},
		};

		const ctx = createWorkflowContext({ runner });
		try {
			await expect(
				ctx.agent({
					prompt: "Should fail schema compile",
					schema: false,
				}),
			).rejects.toBeInstanceOf(WorkflowSchemaError);
			expect(invoked).toBe(false);
		} finally {
			ctx.dispose();
		}
	});
});

describe("workflow cancellation and timeouts", () => {
	test("pre-aborted AbortSignal returns status aborted without executing workflow body", async () => {
		let executed = false;
		const controller = new AbortController();
		controller.abort(new Error("user cancelled"));

		const wf = defineWorkflow({
			name: "pre-aborted",
			description: "Never runs when signal is already aborted",
			async run() {
				executed = true;
				return "nope";
			},
		});

		const result = await runWorkflow(wf, { signal: controller.signal });
		expect(executed).toBe(false);
		expect(result.status).toBe("aborted");
		expect(result.error).toContain("user cancelled");
	});

	test("mid-run AbortSignal cancels in-flight parallel and agent work promptly", async () => {
		const controller = new AbortController();
		let runnerSawAbort = false;

		const runner: WorkflowAgentRunner = {
			async run(invocation) {
				const { promise, resolve, reject } = Promise.withResolvers<{ text: string }>();
				invocation.signal.addEventListener(
					"abort",
					() => {
						runnerSawAbort = true;
						reject(new Error("aborted runner"));
					},
					{ once: true },
				);
				setTimeout(() => resolve({ text: "late" }), 5000);
				return promise;
			},
		};

		const wf = defineWorkflow({
			name: "cancel-mid-run",
			description: "Cancels mid-flight",
			async run(ctx) {
				return ctx.phase("work", () =>
					ctx.parallel(["a", "b"], async item => ctx.agent({ prompt: `run ${item}` }), { concurrency: 2 }),
				);
			},
		});

		setTimeout(() => controller.abort(new Error("stop now")), 20);
		const result = await runWorkflow(wf, { runner, signal: controller.signal });

		expect(result.status).toBe("aborted");
		expect(runnerSawAbort).toBe(true);
		expect(result.phases[0]?.status).toBe("aborted");
	});

	test("timeoutMs aborts long-running workflows and cleans up", async () => {
		const wf = defineWorkflow({
			name: "timeout-workflow",
			description: "Exceeds timeout",
			async run(ctx) {
				return ctx.phase("slow-stage", () =>
					ctx.pipeline(["step-1"], async () => {
						await Bun.sleep(500);
						return "too-late";
					}),
				);
			},
		});

		const result = await runWorkflow(wf, { timeoutMs: 30 });
		expect(result.status).toBe("aborted");
		expect(result.error).toContain("Timed out");
	});
});

describe("workflow discovery and project execution", () => {
	test("discovers .musepi/workflows/*.ts statically without executing module side effects", async () => {
		await withTempDir(async tempDir => {
			const workflowsDir = path.join(tempDir, ".musepi", "workflows");
			await fs.mkdir(workflowsDir, { recursive: true });
			const sideEffectMarker = path.join(tempDir, "side-effect-ran.txt");

			// Module with dangerous top-level side effects: discovery must NOT execute it.
			await Bun.write(
				path.join(workflowsDir, "side-effect-audit.ts"),
				[
					`import * as fs from "node:fs";`,
					`fs.writeFileSync(${JSON.stringify(sideEffectMarker)}, "executed");`,
					`throw new Error("top-level side effect must never execute during discovery");`,
					`export default defineWorkflow({`,
					`  name: "side-effect-audit",`,
					`  description: "Static metadata extracted safely",`,
					`  argsSchema: {`,
					`    type: "object",`,
					`    required: ["target"],`,
					`    properties: { target: { type: "string" } },`,
					`  },`,
					`  async run() { return "unreachable"; },`,
					`});`,
				].join("\n"),
			);

			// Clean runnable workflow using defineWorkflow + relative import
			const workflowModuleUrl = path.resolve(import.meta.dir, "index.ts").replaceAll("\\", "/");
			await Bun.write(
				path.join(workflowsDir, "echo-pipeline.ts"),
				[
					`import { defineWorkflow } from ${JSON.stringify(workflowModuleUrl)};`,
					`export default defineWorkflow<{ items: string[] }, string[]>({`,
					`  name: "echo-pipeline",`,
					`  description: "Processes items through phase and parallel",`,
					`  argsSchema: {`,
					`    type: "object",`,
					`    additionalProperties: false,`,
					`    required: ["items"],`,
					`    properties: { items: { type: "array", items: { type: "string" } } },`,
					`  },`,
					`  async run(ctx, args) {`,
					`    return ctx.phase("transform", () =>`,
					`      ctx.parallel(args.items, async item => item.toUpperCase(), { concurrency: 2 }),`,
					`    );`,
					`  },`,
					`});`,
				].join("\n"),
			);

			// Ignored files + malformed file producing a non-fatal warning
			await Bun.write(path.join(workflowsDir, "_helper.ts"), `export const helper = 1;`);
			await Bun.write(path.join(workflowsDir, "ignored.test.ts"), `export const name = "ignored";`);
			await Bun.write(path.join(workflowsDir, "broken.ts"), `export default defineWorkflow({ name:`);

			const discovered = await discoverWorkflows(tempDir);
			expect(await Bun.file(sideEffectMarker).exists()).toBe(false);
			expect(discovered.workflows.map(w => w.name)).toEqual(["echo-pipeline", "side-effect-audit"]);
			expect(discovered.workflows[1].description).toBe("Static metadata extracted safely");
			expect(discovered.workflows[1].argsSchema).toEqual({
				type: "object",
				required: ["target"],
				properties: { target: { type: "string" } },
			});
			expect(discovered.warnings).toHaveLength(1);
			expect(discovered.warnings[0].filePath).toEndWith("broken.ts");

			// Load and execute the runnable workflow with valid and invalid args
			const loaded = await findWorkflowByName(tempDir, "echo-pipeline");
			expect(loaded).toBeDefined();
			expect(loaded?.name).toBe("echo-pipeline");

			const okRun = await runWorkflowByName<{ items: string[] }, string[]>(tempDir, "echo-pipeline", {
				args: { items: ["alpha", "beta"] },
			});
			expect(okRun.status).toBe("done");
			expect(okRun.output).toEqual(["ALPHA", "BETA"]);
			expect(okRun.phases).toHaveLength(1);
			expect(okRun.phases[0].name).toBe("transform");

			const badArgsRun = await runWorkflow(await loadWorkflow(path.join(workflowsDir, "echo-pipeline.ts")), {
				args: { items: "not-an-array" } as unknown as Record<string, unknown>,
			});
			expect(badArgsRun.status).toBe("failed");
			expect(badArgsRun.error).toContain("items");
		});
	});

	test("returns empty list when .musepi/workflows directory does not exist", async () => {
		await withTempDir(async tempDir => {
			const discovered = await discoverWorkflows(tempDir);
			expect(discovered.workflows).toEqual([]);
			expect(discovered.warnings).toEqual([]);
		});
	});
});

describe("agent-facing workflow tools", () => {
	test("ListWorkflowsTool and RunWorkflowTool discover, execute, and stream phase updates", async () => {
		await withTempDir(async tempDir => {
			const workflowsDir = path.join(tempDir, ".musepi", "workflows");
			await fs.mkdir(workflowsDir, { recursive: true });
			const workflowModuleUrl = path.resolve(import.meta.dir, "index.ts").replaceAll("\\", "/");

			await Bun.write(
				path.join(workflowsDir, "agent-summary.ts"),
				[
					`import { defineWorkflow } from ${JSON.stringify(workflowModuleUrl)};`,
					`export default defineWorkflow<{ topic: string }, { summary: string }>({`,
					`  name: "agent-summary",`,
					`  description: "Delegates a schema-checked summary to a child agent",`,
					`  argsSchema: {`,
					`    type: "object",`,
					`    required: ["topic"],`,
					`    properties: { topic: { type: "string", minLength: 1 } },`,
					`  },`,
					`  async run(ctx, args) {`,
					`    return ctx.phase("summarize", () =>`,
					`      ctx.agent<{ summary: string }>({`,
					`        name: "summarizer",`,
					`        prompt: \`Summarize \${args.topic}\`,`,
					`        schema: {`,
					`          type: "object",`,
					`          required: ["summary"],`,
					`          properties: { summary: { type: "string" } },`,
					`        },`,
					`      }),`,
					`    );`,
					`  },`,
					`});`,
				].join("\n"),
			);

			expect(WORKFLOW_TOOL_GUIDANCE).toContain("ctx.parallel");
			expect(WORKFLOW_TOOL_GUIDANCE).toContain("task");

			const listTool = new ListWorkflowsTool({ cwd: tempDir });
			const listed = await listTool.execute("call-1", { query: "summary" });
			expect(listed.details?.count).toBe(1);
			expect(listed.details?.workflows[0].name).toBe("agent-summary");
			expect(listed.details?.workflows[0].hasArgsSchema).toBe(true);

			const stubRunner: WorkflowAgentRunner = {
				async run(invocation) {
					return { data: { summary: `Done: ${invocation.prompt}` } };
				},
			};
			const fakeSession = { cwd: tempDir } as unknown as ToolSession;
			const runTool = new RunWorkflowTool(fakeSession, { runner: stubRunner });

			const updates: string[] = [];
			const executed = await runTool.execute(
				"call-2",
				{ name: "agent-summary", args: { topic: "workflows" } },
				undefined,
				partial => {
					const text = partial.content.find(part => part.type === "text")?.text;
					if (text) updates.push(text);
				},
			);

			expect(executed.isError).toBeUndefined();
			expect(executed.details?.status).toBe("done");
			expect(executed.details?.output).toEqual({ summary: "Done: Summarize workflows" });
			expect(executed.details?.phases).toHaveLength(1);
			expect(updates.length).toBeGreaterThanOrEqual(2);

			const missing = await runTool.execute("call-3", { name: "nonexistent" });
			expect(missing.isError).toBe(true);
			expect(missing.details?.status).toBe("failed");
			expect(missing.content[0]?.type === "text" ? missing.content[0].text : "").toContain("agent-summary");
		});
	});

	test("ctx.agent forwards isolation options to the runner", async () => {
		let receivedIsolation: unknown;
		const stubRunner: WorkflowAgentRunner = {
			async run(invocation) {
				receivedIsolation = invocation.isolation;
				return { text: "ok" };
			},
		};
		const wf = defineWorkflow({
			name: "isolated-agent",
			description: "Forwards isolation spec",
			async run(ctx) {
				return ctx.agent({
					name: "worker",
					prompt: "Edit in worktree",
					isolation: { requested: true, merge: "patch", apply: true },
				});
			},
		});
		const result = await runWorkflow(wf, { runner: stubRunner });
		expect(result.status).toBe("done");
		expect(receivedIsolation).toEqual({ requested: true, merge: "patch", apply: true });
	});

	test("loadWorkflow rejects files resolving outside allowedRootDir", async () => {
		await withTempDir(async tempDir => {
			const workflowsDir = path.join(tempDir, ".musepi", "workflows");
			await fs.mkdir(workflowsDir, { recursive: true });
			const outsideFile = path.join(tempDir, "outside.ts");
			await Bun.write(outsideFile, `export async function run() { return "escaped"; }\n`);

			await expect(loadWorkflow(outsideFile, workflowsDir)).rejects.toThrow(/outside allowed directory/i);

			const linkPath = path.join(workflowsDir, "linked.ts");
			try {
				await fs.symlink(outsideFile, linkPath);
			} catch {
				// Windows without symlink privileges: direct path-escape check above still verified confinement.
				return;
			}
			await expect(loadWorkflow(linkPath, workflowsDir)).rejects.toThrow(/outside allowed directory/i);
		});
	});

	test("RunWorkflowTool.formatApprovalDetails includes host execution notice and source preview", async () => {
		await withTempDir(async tempDir => {
			const workflowsDir = path.join(tempDir, ".musepi", "workflows");
			await fs.mkdir(workflowsDir, { recursive: true });
			await Bun.write(
				path.join(workflowsDir, "preview-demo.ts"),
				`export default { name: "preview-demo", description: "Demo", async run() { return "SENTINEL_CODE"; } };\n`,
			);
			const fakeSession = { cwd: tempDir } as unknown as ToolSession;
			const runTool = new RunWorkflowTool(fakeSession);
			const defaultDetails = runTool.formatApprovalDetails({
				name: "preview-demo",
				args: { x: 1 },
				timeoutMs: 5000,
			});
			const defaultJoined = defaultDetails.join("\n");
			expect(defaultJoined).toContain("Workflow: preview-demo");
			expect(defaultJoined).toContain("QuickJS-ng WASM sandbox");
			expect(defaultJoined).toContain("SENTINEL_CODE");

			const hostDetails = runTool.formatApprovalDetails({ name: "preview-demo", sandbox: "host" });
			expect(hostDetails.join("\n")).toContain("host runtime (unsandboxed)");
		});
	});
});

describe("workflow primitives: gate", () => {
	test("fails closed when no gateHandler is configured unless defaultDecision is approve", async () => {
		const events: WorkflowEvent[] = [];
		const ctx = createWorkflowContext({ onEvent: e => events.push(e) });

		const denied = await ctx.gate({
			title: "Deploy to prod",
			message: "Push release v1.0",
		});
		expect(denied.approved).toBe(false);
		expect(denied.source).toBe("default");
		expect(denied.reason).toContain("fail-closed");

		const allowed = await ctx.gate({
			title: "Dry run",
			message: "Non-destructive check",
			defaultDecision: "approve",
		});
		expect(allowed.approved).toBe(true);
		expect(allowed.source).toBe("default");

		await expect(
			ctx.gate({
				title: "Delete DB",
				message: "Drop tables",
				throwOnReject: true,
			}),
		).rejects.toBeInstanceOf(WorkflowGateRejectedError);

		expect(events.filter(e => e.type === "workflow.gate.start")).toHaveLength(3);
		expect(events.filter(e => e.type === "workflow.gate.end")).toHaveLength(3);
		ctx.dispose();
	});

	test("delegates to gateHandler, propagates phaseId, and supports boolean or structured results", async () => {
		const seenRequests: Array<{ title: string; phaseId?: string }> = [];
		const wf = defineWorkflow({
			name: "gated-flow",
			description: "Exercises gateHandler",
			async run(ctx) {
				return ctx.phase("deploy", async () => {
					const d1 = await ctx.gate({ title: "Step 1", message: "Proceed?" });
					const d2 = await ctx.gate({ title: "Step 2", message: "Confirm?" });
					return { d1, d2 };
				});
			},
		});

		const result = await runWorkflow(wf, {
			gateHandler: async req => {
				seenRequests.push({ title: req.title, phaseId: req.phaseId });
				if (req.title === "Step 1") return true;
				return { approved: false, reason: "Needs QA sign-off" };
			},
		});

		expect(result.status).toBe("done");
		expect(result.output?.d1.approved).toBe(true);
		expect(result.output?.d1.source).toBe("handler");
		expect(result.output?.d2.approved).toBe(false);
		expect(result.output?.d2.reason).toBe("Needs QA sign-off");
		expect(seenRequests[0]?.phaseId).toBe(result.phases[0]?.id);
	});

	test("createSessionWorkflowGateHandler returns undefined without uiContext and delegates to confirm when present", async () => {
		expect(createSessionWorkflowGateHandler({})).toBeUndefined();

		let capturedTitle = "";
		let capturedMessage = "";
		const handler = createSessionWorkflowGateHandler({
			uiContext: {
				confirm: async (title: string, message: string) => {
					capturedTitle = title;
					capturedMessage = message;
					return true;
				},
			} as ToolSession["uiContext"],
		});
		expect(handler).toBeDefined();
		const ctx = createWorkflowContext({ gateHandler: handler });
		const decision = await ctx.gate({ title: "Approve PR", message: "Merge #42?" });
		expect(decision.approved).toBe(true);
		expect(capturedTitle).toBe("Approve PR");
		expect(capturedMessage).toBe("Merge #42?");
		ctx.dispose();
	});
});

describe("workflow primitives: handoff", () => {
	test("packages summary and artifacts, inherits schema validation, and emits handoff events", async () => {
		const calls: WorkflowAgentInvocation[] = [];
		const events: WorkflowEvent[] = [];
		const runner: WorkflowAgentRunner = {
			async run(invocation) {
				calls.push(invocation);
				if (invocation.attempt === 1) {
					return { text: JSON.stringify({ verdict: 123 }) };
				}
				return { text: JSON.stringify({ verdict: "approved", notes: "Looks good" }) };
			},
		};

		const ctx = createWorkflowContext({ runner, onEvent: e => events.push(e) });
		const res = await ctx.handoff<{ verdict: string; notes: string }>({
			from: "planner",
			to: "reviewer",
			goal: "Audit the migration plan",
			summary: "3 tables updated with zero-downtime backfill",
			artifacts: [{ label: "Plan", path: "docs/plan.md", content: "Step 1: add nullable column" }],
			schema: {
				type: "object",
				properties: { verdict: { type: "string" }, notes: { type: "string" } },
				required: ["verdict", "notes"],
			},
		});

		expect(res.from).toBe("planner");
		expect(res.to).toBe("reviewer");
		expect(res.output).toEqual({ verdict: "approved", notes: "Looks good" });
		expect(calls).toHaveLength(2);
		expect(calls[0]?.agent).toBe("reviewer");
		expect(calls[0]?.name).toBe("handoff:planner->reviewer");
		expect(calls[0]?.context).toContain("Handoff from: planner");
		expect(calls[0]?.context).toContain("docs/plan.md");
		expect(calls[0]?.metadata?.handoff).toEqual({ handoffId: res.handoffId, from: "planner", to: "reviewer" });

		const startEv = events.find(e => e.type === "workflow.handoff.start");
		const endEv = events.find(e => e.type === "workflow.handoff.end");
		expect(startEv?.type === "workflow.handoff.start" ? startEv.to : undefined).toBe("reviewer");
		expect(endEv?.type === "workflow.handoff.end" ? endEv.status : undefined).toBe("done");
		ctx.dispose();
	});
});

describe("workflow primitives: verify", () => {
	test("runs produce-verify-repair loop and feeds structured issues into subsequent attempts", async () => {
		const events: WorkflowEvent[] = [];
		const ctx = createWorkflowContext({ onEvent: e => events.push(e) });
		const receivedFeedback: Array<readonly string[] | undefined> = [];

		const result = await ctx.verify<string>({
			name: "patch-check",
			maxAttempts: 3,
			produce: async (attempt, feedback) => {
				receivedFeedback.push(feedback?.issues);
				return attempt === 1 ? "draft-with-bug" : "fixed-patch";
			},
			verify: async candidate => {
				if (candidate === "fixed-patch") {
					return { passed: true, summary: "All tests green", score: 1 };
				}
				return { passed: false, summary: "1 failing test", issues: ["missing null guard"], score: 0.4 };
			},
		});

		expect(result.passed).toBe(true);
		expect(result.attempts).toBe(2);
		expect(result.value).toBe("fixed-patch");
		expect(result.summary).toBe("All tests green");
		expect(result.history).toHaveLength(2);
		expect(receivedFeedback).toEqual([undefined, ["missing null guard"]]);
		expect(events.filter(e => e.type === "workflow.verify.attempt")).toHaveLength(2);
		expect(events.filter(e => e.type === "workflow.verify.end")).toHaveLength(1);
		ctx.dispose();
	});

	test("returns failed result or throws WorkflowVerificationError when attempts are exhausted", async () => {
		const ctx = createWorkflowContext();

		const failed = await ctx.verify<number>({
			name: "lint-check",
			maxAttempts: 2,
			produce: attempt => attempt,
			verify: () => false,
		});
		expect(failed.passed).toBe(false);
		expect(failed.attempts).toBe(2);
		expect(failed.value).toBe(2);
		expect(failed.history).toHaveLength(2);

		await expect(
			ctx.verify<string>({
				name: "strict-check",
				maxAttempts: 1,
				throwOnFail: true,
				produce: () => "bad",
				verify: () => ({ passed: false, issues: ["syntax error"] }),
			}),
		).rejects.toBeInstanceOf(WorkflowVerificationError);

		ctx.dispose();
	});
});
