import { describe, expect, test } from "bun:test";
import {
	createSandboxedWorkflowDefinition,
	prepareSandboxedWorkflowSource,
	runWorkflow,
	type WorkflowAgentRunner,
	WorkflowSandboxImportError,
} from "./index";

describe("workflow QuickJS-ng WASM sandbox", () => {
	test("blocks access to host process, Bun, fs, fetch, and external imports", async () => {
		expect(() =>
			prepareSandboxedWorkflowSource(`import * as fs from "node:fs"; export async function run() { return fs; }`),
		).toThrow(WorkflowSandboxImportError);

		expect(() =>
			prepareSandboxedWorkflowSource(`export async function run() { return require("node:fs"); }`),
		).toThrow(WorkflowSandboxImportError);

		expect(() =>
			prepareSandboxedWorkflowSource(`export async function run() { return await import("node:os"); }`),
		).toThrow(WorkflowSandboxImportError);

		const wf = createSandboxedWorkflowDefinition(
			`
			export default defineWorkflow({
				name: "isolation-probe",
				description: "Verifies host globals are absent in QuickJS-ng WASM",
				async run() {
					return {
						hasProcess: "process" in globalThis,
						hasBun: "Bun" in globalThis,
						hasFetch: "fetch" in globalThis,
						hasRequire: "require" in globalThis,
						hasWebAssembly: "WebAssembly" in globalThis,
					};
				},
			});
			`,
			{ stem: "isolation-probe", name: "isolation-probe" },
		);

		const result = await runWorkflow(wf);
		expect(result.status).toBe("done");
		expect(result.output).toEqual({
			hasProcess: false,
			hasBun: false,
			hasFetch: false,
			hasRequire: false,
			hasWebAssembly: false,
		});
	});

	test("bridges phase, parallel, pipeline, agent, gate, handoff, verify, and state across QuickJS WASM", async () => {
		const runner: WorkflowAgentRunner = {
			async run(invocation) {
				if (invocation.agent === "reviewer") {
					return { text: JSON.stringify({ verdict: "approved", prompt: invocation.prompt }) };
				}
				return { text: JSON.stringify({ value: `out:${invocation.prompt}` }) };
			},
		};

		const wf = createSandboxedWorkflowDefinition<{ items: string[] }, Record<string, unknown>>(
			`
			import { defineWorkflow } from "./ignored-sdk-import";
			export default defineWorkflow({
				name: "full-bridge",
				description: "Exercises all workflow primitives inside QuickJS-ng WASM",
				async run(ctx, args) {
					ctx.state.visited = true;
					ctx.emit("started", { count: args.items.length });
					ctx.log("info", "running inside sandbox");

					const gate = await ctx.gate({ title: "Proceed", message: "Run sandboxed pipeline?" });
					const mapped = await ctx.phase("fanout", () =>
						ctx.parallel(
							args.items,
							async (item: string) => {
								const res = await ctx.agent<{ value: string }>({
									prompt: item,
									schema: {
										type: "object",
										required: ["value"],
										properties: { value: { type: "string" } },
									},
								});
								return res.value;
							},
							{ concurrency: 2 },
						),
					);

					const handoff = await ctx.handoff<{ verdict: string }>({
						from: "planner",
						to: "reviewer",
						goal: "Check results",
						summary: mapped.join(", "),
						schema: {
							type: "object",
							required: ["verdict"],
							properties: { verdict: { type: "string" } },
						},
					});

					const verified = await ctx.verify<string>({
						name: "quality-loop",
						maxAttempts: 2,
						produce: async (attempt, feedback) => (attempt === 1 ? "bad" : "fixed:" + (feedback?.issues[0] ?? "")),
						verify: async candidate =>
							candidate.startsWith("fixed:")
								? { passed: true, summary: "clean" }
								: { passed: false, issues: ["needs-fix"] },
					});

					return {
						gateApproved: gate.approved,
						mapped,
						verdict: handoff.output.verdict,
						verifiedValue: verified.value,
						verifiedAttempts: verified.attempts,
					};
				},
			});
			`,
			{ stem: "full-bridge", name: "full-bridge" },
		);

		const result = await runWorkflow(wf, {
			args: { items: ["a", "b"] },
			runner,
			gateHandler: async () => true,
		});

		expect(result.status).toBe("done");
		expect(result.output).toEqual({
			gateApproved: true,
			mapped: ["out:a", "out:b"],
			verdict: "approved",
			verifiedValue: "fixed:needs-fix",
			verifiedAttempts: 2,
		});
		expect(result.phases.map(p => p.name)).toEqual(["fanout"]);
		expect(result.events.some(e => e.type === "workflow.gate.end" && e.approved)).toBe(true);
		expect(result.events.some(e => e.type === "workflow.handoff.end" && e.status === "done")).toBe(true);
		expect(result.events.some(e => e.type === "workflow.verify.end" && e.passed)).toBe(true);
	});

	test("interrupts synchronous infinite loops via syncSliceMs without hanging the host", async () => {
		const wf = createSandboxedWorkflowDefinition(
			`
			export async function run() {
				while (true) {}
			}
			`,
			{ stem: "infinite-loop", name: "infinite-loop", syncSliceMs: 80 },
		);

		const startedAt = Date.now();
		const result = await runWorkflow(wf);
		const elapsed = Date.now() - startedAt;

		expect(result.status).toBe("failed");
		expect(result.error).toMatch(/synchronous limit|interrupted/i);
		expect(elapsed).toBeLessThan(3_000);
	});
});
