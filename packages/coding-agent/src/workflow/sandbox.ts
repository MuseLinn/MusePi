/**
 * QuickJS-ng WASM sandboxed execution runtime for Dynamic Workflows (`.musepi/workflows/*.ts`).
 *
 * Reuses the shared QuickJS-ng WASM module singleton and value marshalers from
 * `eval/js/quickjs-sandbox.ts` so project workflows execute with zero access to
 * host `process`, `Bun`, `fs`, `fetch`, `require`, `import`, or `WebAssembly`.
 * All orchestration primitives (`phase`, `agent`, `gate`, `handoff`, `verify`,
 * `emit`, `log`) bridge asynchronously to the real host {@link WorkflowContext}.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { isRecord } from "@musepi/pi-utils";
import type { QuickJSContext, QuickJSHandle, QuickJSRuntime } from "quickjs-emscripten-core";
import { getQuickJsModule, hostValueToQuickJs, quickJsValueToHost } from "../eval/js/quickjs-core";
import { WorkflowAbortError } from "./primitives";
import type {
	WorkflowAgentSpec,
	WorkflowContext,
	WorkflowDefinition,
	WorkflowGateSpec,
	WorkflowHandoffSpec,
	WorkflowJsonSchema,
	WorkflowVerifyOutcome,
} from "./types";

const WORKFLOW_SANDBOX_MEMORY_LIMIT_BYTES = 128 * 1024 * 1024;
const WORKFLOW_SANDBOX_MAX_STACK_BYTES = 1 * 1024 * 1024;
const WORKFLOW_SANDBOX_SYNC_SLICE_MS = 30_000;

/** Error thrown when a workflow module uses external imports incompatible with the QuickJS-ng WASM sandbox. */
export class WorkflowSandboxImportError extends Error {
	constructor(detail: string) {
		super(
			`${detail} Pass \`sandbox: "host"\` only if you trust this workflow to run unsandboxed in the host runtime.`,
		);
		this.name = "WorkflowSandboxImportError";
	}
}

export interface SandboxedWorkflowOptions {
	/** Fallback workflow name when not declared in source. */
	stem: string;
	/** Optional display name override (e.g. from static metadata). */
	name?: string;
	/** Optional description override (e.g. from static metadata). */
	description?: string;
	/** Optional argsSchema override (e.g. from static metadata). */
	argsSchema?: WorkflowJsonSchema;
	/** Optional QuickJS memory cap in bytes (default: 128 MiB). */
	memoryLimitBytes?: number;
	/** Optional synchronous execution slice limit in ms (default: 30,000ms). */
	syncSliceMs?: number;
}

const tsTranspiler = new Bun.Transpiler({ loader: "ts", target: "browser" });

/**
 * Transpile TypeScript workflow source and validate that it does not attempt
 * external host imports or `require()` calls.
 */
export function prepareSandboxedWorkflowSource(source: string): string {
	const transpiled = tsTranspiler.transformSync(source);

	// Allow and strip pure `defineWorkflow` imports from the workflow SDK (guest provides built-in `defineWorkflow`).
	let body = transpiled.replace(/^\s*import\s*\{\s*defineWorkflow\s*\}\s*from\s*["'][^"']+["']\s*;?\s*$/gm, "");

	// Reject any remaining static `import`, dynamic `import(...)`, or `require(...)`.
	if (/^\s*import\s+/m.test(body)) {
		throw new WorkflowSandboxImportError("Sandboxed workflow cannot use external `import` statements.");
	}
	if (/\bimport\s*\(/.test(body)) {
		throw new WorkflowSandboxImportError("Sandboxed workflow cannot use dynamic `import()`.");
	}
	if (/\brequire\s*\(/.test(body)) {
		throw new WorkflowSandboxImportError("Sandboxed workflow cannot use `require()`.");
	}

	// Rewrite module exports into local bindings captured by the module factory.
	body = body.replace(/\bexport\s+default\s+/, "const __default_export__ = ");
	body = body.replace(/\bexport\s+(?=(?:async\s+)?function\b|(?:const|let|var)\b)/g, "");

	return [
		"(() => {",
		"\tconst defineWorkflow = def => def;",
		body,
		"\treturn {",
		'\t\tdefault: typeof __default_export__ !== "undefined" ? __default_export__ : undefined,',
		'\t\tworkflow: typeof workflow !== "undefined" ? workflow : undefined,',
		'\t\tname: typeof name !== "undefined" ? name : undefined,',
		'\t\tdescription: typeof description !== "undefined" ? description : undefined,',
		'\t\targsSchema: typeof argsSchema !== "undefined" ? argsSchema : undefined,',
		'\t\trun: typeof run !== "undefined" ? run : undefined,',
		"\t};",
		"})()",
	].join("\n");
}

const GUEST_WORKFLOW_BOOTSTRAP = `
(() => {
	const callbacks = new Map();
	let nextCbId = 1;

	function registerCb(fn) {
		const id = nextCbId++;
		callbacks.set(id, fn);
		return id;
	}

	function releaseCb(id) {
		callbacks.delete(id);
	}

	globalThis.__musepi_wf_invoke_cb__ = (callId, cbId, args) => {
		const fn = callbacks.get(cbId);
		if (typeof fn !== "function") {
			globalThis.__musepi_wf_cb_reject__(callId, "Missing workflow callback #" + cbId);
			return;
		}
		Promise.resolve()
			.then(() => fn(...(Array.isArray(args) ? args : [])))
			.then(
				value => globalThis.__musepi_wf_cb_resolve__(callId, value),
				err => globalThis.__musepi_wf_cb_reject__(callId, err instanceof Error ? err.message : String(err)),
			);
	};

	globalThis.__musepi_wf_create_ctx__ = (runId, initialState) => {
		const state = initialState && typeof initialState === "object" ? initialState : {};
		const signal = {
			get aborted() {
				return Boolean(globalThis.__musepi_wf_is_aborted__());
			},
		};

		const phase = async (name, fn) => {
			const cbId = registerCb(fn);
			try {
				return await globalThis.__musepi_wf_phase__(String(name), cbId);
			} finally {
				releaseCb(cbId);
			}
		};

		const parallel = async (items, fn, opts) => {
			const list = Array.from(items ?? []);
			if (list.length === 0) return [];
			const concurrency = Math.max(1, Math.trunc((opts && opts.concurrency) || 4));
			const settle = opts && opts.settle === "all-settled" ? "all-settled" : "fail-fast";
			const results = new Array(list.length);
			let cursor = 0;
			let failed = false;
			let firstError;

			const worker = async () => {
				while (cursor < list.length) {
					if (failed && settle === "fail-fast") return;
					const index = cursor++;
					try {
						const value = await fn(list[index], index, signal);
						results[index] = settle === "all-settled" ? { status: "fulfilled", value } : value;
					} catch (error) {
						if (settle === "all-settled") {
							results[index] = { status: "rejected", reason: error };
						} else {
							if (!failed) {
								failed = true;
								firstError = error;
							}
							return;
						}
					}
				}
			};

			const workerCount = Math.min(concurrency, list.length);
			const workers = [];
			for (let i = 0; i < workerCount; i++) workers.push(worker());
			await Promise.all(workers);
			if (failed && settle === "fail-fast") throw firstError;
			return results;
		};

		const pipeline = async (itemsOrStages, fnOrInitial) => {
			const list = Array.from(itemsOrStages ?? []);
			if (typeof fnOrInitial === "function") {
				const outputs = [];
				let prev;
				for (let index = 0; index < list.length; index++) {
					const out = await fnOrInitial(list[index], index, prev, signal);
					outputs.push(out);
					prev = out;
				}
				return outputs;
			}
			let current = fnOrInitial;
			for (let index = 0; index < list.length; index++) {
				const stage = list[index];
				const stageFn = typeof stage === "function" ? stage : stage.run;
				const stageName = typeof stage === "function" ? undefined : stage && stage.name ? String(stage.name).trim() : undefined;
				current = stageName ? await phase(stageName, () => stageFn(current, index, signal)) : await stageFn(current, index, signal);
			}
			return current;
		};

		const verify = async spec => {
			const produceId = registerCb((attempt, feedback) => spec.produce(attempt, feedback));
			const verifyId = registerCb((candidate, attempt) => spec.verify(candidate, attempt, signal));
			try {
				return await globalThis.__musepi_wf_verify__(
					{
						name: spec.name,
						maxAttempts: spec.maxAttempts,
						throwOnFail: spec.throwOnFail,
					},
					produceId,
					verifyId,
				);
			} finally {
				releaseCb(produceId);
				releaseCb(verifyId);
			}
		};

		return {
			runId,
			signal,
			state,
			phase,
			parallel,
			pipeline,
			agent: spec => globalThis.__musepi_wf_agent__(spec),
			gate: spec => globalThis.__musepi_wf_gate__(spec),
			handoff: spec => globalThis.__musepi_wf_handoff__(spec),
			verify,
			emit: (kind, payload) => globalThis.__musepi_wf_emit__(String(kind), payload),
			log: (level, message, data) => globalThis.__musepi_wf_log__(String(level), String(message), data),
		};
	};
})();
`;

function extractQuickJsErrorMessage(vm: QuickJSContext, errorHandle: QuickJSHandle): string {
	const dumped = vm.dump(errorHandle);
	if (dumped instanceof Error) return dumped.message;
	if (isRecord(dumped) && typeof dumped.message === "string") {
		return typeof dumped.name === "string" && dumped.name !== "Error"
			? `${dumped.name}: ${dumped.message}`
			: dumped.message;
	}
	return typeof dumped === "string" ? dumped : String(dumped);
}

/**
 * Execute a prepared JS workflow module inside an isolated QuickJS-ng WASM runtime,
 * bridging all orchestration primitives to the host {@link WorkflowContext}.
 */
export async function executeSandboxedWorkflow<TArgs = Record<string, unknown>, TOutput = unknown>(
	preparedJs: string,
	ctx: WorkflowContext,
	args: TArgs,
	opts: { memoryLimitBytes?: number; syncSliceMs?: number } = {},
): Promise<TOutput> {
	if (ctx.signal.aborted) {
		throw new WorkflowAbortError(ctx.signal);
	}

	const QuickJS = await getQuickJsModule();
	const runtime: QuickJSRuntime = QuickJS.newRuntime();
	runtime.setMemoryLimit(opts.memoryLimitBytes ?? WORKFLOW_SANDBOX_MEMORY_LIMIT_BYTES);
	runtime.setMaxStackSize(WORKFLOW_SANDBOX_MAX_STACK_BYTES);

	const syncSliceMs = opts.syncSliceMs ?? WORKFLOW_SANDBOX_SYNC_SLICE_MS;
	let syncDeadlineMs = Date.now() + syncSliceMs;
	let interruptedByTimeout = false;

	runtime.setInterruptHandler(() => {
		if (ctx.signal.aborted) return true;
		if (Date.now() > syncDeadlineMs) {
			interruptedByTimeout = true;
			return true;
		}
		return false;
	});

	const vm: QuickJSContext = runtime.newContext();
	let disposed = false;
	let pumping = false;
	let needsPump = false;
	let nextCallId = 1;
	const pendingGuestCalls = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();

	const pump = (): void => {
		if (disposed) return;
		if (pumping) {
			needsPump = true;
			return;
		}
		pumping = true;
		try {
			do {
				needsPump = false;
				syncDeadlineMs = Date.now() + syncSliceMs;
				while (!disposed) {
					const job = runtime.executePendingJobs(64);
					if (job.error) {
						job.error.dispose();
						break;
					}
					if (job.value <= 0) break;
				}
			} while (needsPump && !disposed);
		} finally {
			pumping = false;
		}
	};

	const registerSyncFn = (name: string, impl: (...hostArgs: unknown[]) => unknown): void => {
		const fnHandle = vm.newFunction(name, (...qjsArgs) => {
			const hostArgs = qjsArgs.map(arg => quickJsValueToHost(vm, arg));
			const res = impl(...hostArgs);
			return hostValueToQuickJs(vm, res);
		});
		vm.setProp(vm.global, name, fnHandle);
		fnHandle.dispose();
	};

	const registerAsyncFn = (name: string, impl: (...hostArgs: unknown[]) => Promise<unknown>): void => {
		const fnHandle = vm.newFunction(name, (...qjsArgs) => {
			const hostArgs = qjsArgs.map(arg => quickJsValueToHost(vm, arg));
			const deferred = vm.newPromise();
			Promise.resolve()
				.then(() => impl(...hostArgs))
				.then(
					value => {
						if (disposed) return;
						const valHandle = hostValueToQuickJs(vm, value);
						try {
							deferred.resolve(valHandle);
						} finally {
							valHandle.dispose();
						}
						pump();
					},
					error => {
						if (disposed) return;
						const errObj = error instanceof Error ? error : new Error(String(error));
						const errHandle = vm.newError({ name: errObj.name, message: errObj.message });
						try {
							deferred.reject(errHandle);
						} finally {
							errHandle.dispose();
						}
						pump();
					},
				);
			return deferred.handle;
		});
		vm.setProp(vm.global, name, fnHandle);
		fnHandle.dispose();
	};

	const invokeGuestCallback = (cbId: number, ...hostArgs: unknown[]): Promise<unknown> => {
		if (disposed) return Promise.reject(new Error("Workflow sandbox disposed"));
		if (ctx.signal.aborted) return Promise.reject(new WorkflowAbortError(ctx.signal));
		const callId = nextCallId++;
		return new Promise((resolve, reject) => {
			pendingGuestCalls.set(callId, { resolve, reject });
			const invokeFn = vm.getProp(vm.global, "__musepi_wf_invoke_cb__");
			const callIdHandle = vm.newNumber(callId);
			const cbIdHandle = vm.newNumber(cbId);
			const argsHandle = hostValueToQuickJs(vm, hostArgs);
			try {
				syncDeadlineMs = Date.now() + syncSliceMs;
				const res = vm.callFunction(invokeFn, vm.undefined, callIdHandle, cbIdHandle, argsHandle);
				if (res.error) {
					const msg = extractQuickJsErrorMessage(vm, res.error);
					res.error.dispose();
					pendingGuestCalls.delete(callId);
					reject(new Error(msg));
					return;
				}
				res.value.dispose();
				pump();
			} finally {
				invokeFn.dispose();
				callIdHandle.dispose();
				cbIdHandle.dispose();
				argsHandle.dispose();
			}
		});
	};

	let onAbort: (() => void) | undefined;

	try {
		// Wire host callbacks into the QuickJS global before bootstrapping guest ctx.
		registerSyncFn("__musepi_wf_is_aborted__", () => ctx.signal.aborted);
		registerSyncFn("__musepi_wf_cb_resolve__", (callId, value) => {
			const entry = pendingGuestCalls.get(Number(callId));
			if (entry) {
				pendingGuestCalls.delete(Number(callId));
				entry.resolve(value);
			}
		});
		registerSyncFn("__musepi_wf_cb_reject__", (callId, message) => {
			const entry = pendingGuestCalls.get(Number(callId));
			if (entry) {
				pendingGuestCalls.delete(Number(callId));
				entry.reject(new Error(String(message ?? "Workflow callback failed")));
			}
		});
		registerSyncFn("__musepi_wf_emit__", (kind, payload) => {
			ctx.emit(String(kind), payload);
		});
		registerSyncFn("__musepi_wf_log__", (level, message, data) => {
			const safeLevel = level === "warn" || level === "error" ? level : "info";
			ctx.log(safeLevel, String(message), data);
		});

		registerAsyncFn("__musepi_wf_agent__", async spec => ctx.agent(spec as WorkflowAgentSpec));
		registerAsyncFn("__musepi_wf_gate__", async spec => ctx.gate(spec as WorkflowGateSpec));
		registerAsyncFn("__musepi_wf_handoff__", async spec => ctx.handoff(spec as WorkflowHandoffSpec));
		registerAsyncFn("__musepi_wf_phase__", async (name, cbId) =>
			ctx.phase(String(name), () => invokeGuestCallback(Number(cbId))),
		);
		registerAsyncFn("__musepi_wf_verify__", async (rawOpts, produceId, verifyId) => {
			const optsObj = isRecord(rawOpts) ? rawOpts : {};
			return ctx.verify({
				...(typeof optsObj.name === "string" ? { name: optsObj.name } : {}),
				...(typeof optsObj.maxAttempts === "number" ? { maxAttempts: optsObj.maxAttempts } : {}),
				...(typeof optsObj.throwOnFail === "boolean" ? { throwOnFail: optsObj.throwOnFail } : {}),
				produce: (attempt, feedback) => invokeGuestCallback(Number(produceId), attempt, feedback),
				verify: (candidate, attempt) =>
					invokeGuestCallback(Number(verifyId), candidate, attempt) as Promise<WorkflowVerifyOutcome | boolean>,
			});
		});

		// Bootstrap guest helpers.
		const bootRes = vm.evalCode(GUEST_WORKFLOW_BOOTSTRAP, "workflow-bootstrap.js");
		if (bootRes.error) {
			const msg = extractQuickJsErrorMessage(vm, bootRes.error);
			bootRes.error.dispose();
			throw new Error(`Workflow sandbox bootstrap failed: ${msg}`);
		}
		bootRes.value.dispose();

		// Evaluate prepared workflow module.
		syncDeadlineMs = Date.now() + syncSliceMs;
		const modRes = vm.evalCode(preparedJs, "workflow-module.js");
		if (modRes.error) {
			const msg = extractQuickJsErrorMessage(vm, modRes.error);
			modRes.error.dispose();
			if (ctx.signal.aborted) throw new WorkflowAbortError(ctx.signal);
			if (interruptedByTimeout) throw new Error(`Sandboxed workflow exceeded synchronous limit (${syncSliceMs}ms)`);
			throw new Error(`Failed to evaluate sandboxed workflow: ${msg}`);
		}
		const modHandle = modRes.value;

		// Locate `run(ctx, args)` on default export, `workflow` export, or named `run` export.
		let runFnHandle: QuickJSHandle | undefined;
		try {
			const defaultExp = vm.getProp(modHandle, "default");
			const wfExp = vm.getProp(modHandle, "workflow");
			const namedRun = vm.getProp(modHandle, "run");
			try {
				if (vm.typeof(defaultExp) === "object") {
					const candidate = vm.getProp(defaultExp, "run");
					if (vm.typeof(candidate) === "function") {
						runFnHandle = candidate;
					} else {
						candidate.dispose();
					}
				}
				if (!runFnHandle && vm.typeof(wfExp) === "object") {
					const candidate = vm.getProp(wfExp, "run");
					if (vm.typeof(candidate) === "function") {
						runFnHandle = candidate;
					} else {
						candidate.dispose();
					}
				}
				if (!runFnHandle && vm.typeof(namedRun) === "function") {
					runFnHandle = namedRun.dup();
				}
			} finally {
				defaultExp.dispose();
				wfExp.dispose();
				namedRun.dispose();
			}
		} finally {
			modHandle.dispose();
		}

		if (!runFnHandle) {
			throw new Error(
				"Sandboxed workflow must export a default defineWorkflow(...) or a named `run(ctx, args)` function.",
			);
		}

		// Create guest ctx and invoke `run(ctx, args)`.
		const createCtxFn = vm.getProp(vm.global, "__musepi_wf_create_ctx__");
		const runIdHandle = vm.newString(ctx.runId);
		const stateHandle = hostValueToQuickJs(vm, ctx.state);
		const argsHandle = hostValueToQuickJs(vm, args);
		let guestCtxHandle: QuickJSHandle | undefined;

		try {
			const ctxCall = vm.callFunction(createCtxFn, vm.undefined, runIdHandle, stateHandle);
			if (ctxCall.error) {
				const msg = extractQuickJsErrorMessage(vm, ctxCall.error);
				ctxCall.error.dispose();
				throw new Error(`Failed to construct guest workflow context: ${msg}`);
			}
			guestCtxHandle = ctxCall.value;

			// Track completion of the guest promise via host resolve/reject callbacks.
			const outcomePromise = new Promise<TOutput>((resolve, reject) => {
				let settled = false;
				const settleResolve = (value: unknown): void => {
					if (settled) return;
					settled = true;
					resolve(value as TOutput);
				};
				const settleReject = (err: Error): void => {
					if (settled) return;
					settled = true;
					reject(err);
				};

				onAbort = () => {
					settleReject(new WorkflowAbortError(ctx.signal));
				};
				ctx.signal.addEventListener("abort", onAbort, { once: true });

				registerSyncFn("__musepi_wf_done__", value => settleResolve(value));
				registerSyncFn("__musepi_wf_fail__", message =>
					settleReject(new Error(String(message ?? "Workflow failed"))),
				);

				vm.setProp(vm.global, "__musepi_wf_run_fn__", runFnHandle!);
				vm.setProp(vm.global, "__musepi_wf_run_ctx__", guestCtxHandle!);
				vm.setProp(vm.global, "__musepi_wf_run_args__", argsHandle);

				syncDeadlineMs = Date.now() + syncSliceMs;
				const invokeRes = vm.evalCode(
					`Promise.resolve()
						.then(() => globalThis.__musepi_wf_run_fn__(globalThis.__musepi_wf_run_ctx__, globalThis.__musepi_wf_run_args__))
						.then(
							val => globalThis.__musepi_wf_done__(val),
							err => globalThis.__musepi_wf_fail__(err instanceof Error ? err.message : String(err)),
						);`,
					"workflow-invoke.js",
				);
				if (invokeRes.error) {
					const msg = extractQuickJsErrorMessage(vm, invokeRes.error);
					invokeRes.error.dispose();
					if (ctx.signal.aborted) {
						settleReject(new WorkflowAbortError(ctx.signal));
					} else if (interruptedByTimeout) {
						settleReject(new Error(`Sandboxed workflow exceeded synchronous limit (${syncSliceMs}ms)`));
					} else {
						settleReject(new Error(msg));
					}
					return;
				}
				invokeRes.value.dispose();
				pump();

				if (interruptedByTimeout) {
					settleReject(new Error(`Sandboxed workflow exceeded synchronous limit (${syncSliceMs}ms)`));
				}
			});

			const output = await outcomePromise;

			// Sync mutated `ctx.state` back to the host context.
			const updatedStateHandle = vm.getProp(guestCtxHandle, "state");
			try {
				const updatedState = quickJsValueToHost(vm, updatedStateHandle);
				if (isRecord(updatedState)) {
					for (const key of Object.keys(ctx.state)) {
						if (!(key in updatedState)) {
							delete ctx.state[key];
						}
					}
					Object.assign(ctx.state, updatedState);
				}
			} finally {
				updatedStateHandle.dispose();
			}

			return output;
		} finally {
			if (onAbort) {
				ctx.signal.removeEventListener("abort", onAbort);
			}
			guestCtxHandle?.dispose();
			runFnHandle.dispose();
			createCtxFn.dispose();
			runIdHandle.dispose();
			stateHandle.dispose();
			argsHandle.dispose();
		}
	} finally {
		disposed = true;
		for (const entry of pendingGuestCalls.values()) {
			entry.reject(new Error("Workflow sandbox disposed"));
		}
		pendingGuestCalls.clear();
		vm.dispose();
		runtime.dispose();
	}
}

/**
 * Compile a workflow's TypeScript source into a {@link WorkflowDefinition} that
 * runs inside an isolated QuickJS-ng WASM sandbox.
 */
export function createSandboxedWorkflowDefinition<TArgs = Record<string, unknown>, TOutput = unknown>(
	source: string,
	options: SandboxedWorkflowOptions,
): WorkflowDefinition<TArgs, TOutput> {
	const preparedJs = prepareSandboxedWorkflowSource(source);
	const name = options.name?.trim() || options.stem;
	const description = options.description?.trim() ?? "";

	return {
		name,
		description,
		...(options.argsSchema !== undefined ? { argsSchema: options.argsSchema } : {}),
		run: async (ctx, args) =>
			executeSandboxedWorkflow<TArgs, TOutput>(preparedJs, ctx, args, {
				memoryLimitBytes: options.memoryLimitBytes,
				syncSliceMs: options.syncSliceMs,
			}),
	};
}

/**
 * Load a `.musepi/workflows/*.ts` file from disk into a QuickJS-ng WASM sandboxed
 * {@link WorkflowDefinition}.
 */
export async function loadSandboxedWorkflowFromFile(
	filePath: string,
	metadata: { name: string; description: string; argsSchema?: WorkflowJsonSchema; stem: string },
): Promise<WorkflowDefinition> {
	const source = await fs.readFile(path.resolve(filePath), "utf8");
	return createSandboxedWorkflowDefinition(source, {
		stem: metadata.stem,
		name: metadata.name,
		description: metadata.description,
		argsSchema: metadata.argsSchema,
	});
}
