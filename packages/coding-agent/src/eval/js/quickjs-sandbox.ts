/**
 * Pooled QuickJS-ng WASM sandbox for `run_code`.
 *
 * Unlike the Bun/Node eval worker (which shares the host JS runtime for direct
 * `eval`), every `run_code` script executes inside a pure-ECMAScript QuickJS-ng
 * WebAssembly isolate with zero access to `process`, `Bun`, `fs`, `require`,
 * `import`, `fetch`, or `WebAssembly`. The only host capability injected into
 * the VM is the approval-gated `tools` / `tool` proxy bridged to
 * {@link callSessionTool}, plus bounded output/telemetry helpers (`console`,
 * `print`, `display`, `log`, `phase`, tracked `setTimeout`/`clearTimeout`).
 */

import * as util from "node:util";
import releaseSyncVariant from "@jitl/quickjs-ng-wasmfile-release-sync";
import { logger } from "@musepi/pi-utils";
import {
	newQuickJSWASMModuleFromVariant,
	type QuickJSContext,
	type QuickJSDeferredPromise,
	type QuickJSHandle,
	type QuickJSRuntime,
	type QuickJSWASMModule,
} from "quickjs-emscripten-core";
import { DEFAULT_MAX_BYTES, OutputSink } from "../../session/streaming-output";
import { resolveOutputMaxColumns, resolveOutputSinkHeadBytes } from "../../tools/output-meta";
import { ToolAbortError, ToolError } from "../../tools/tool-errors";
import { isEvalTimeoutControlEvent } from "../bridge-timeout";
import { registerEvalOwnerDisposer } from "./context-manager";
import type { JsExecutorOptions, JsResult } from "./executor";
import { wrapCode } from "./shared/rewrite-imports";
import { coerceImageBase64, redactConsoleBase64 } from "./shared/runtime";
import type { JsDisplayOutput, JsStatusEvent } from "./shared/types";
import { callSessionTool } from "./tool-bridge";

const QUICKJS_MEMORY_LIMIT_BYTES = 128 * 1024 * 1024;
const QUICKJS_MAX_STACK_BYTES = 1 * 1024 * 1024;
const QUICKJS_IDLE_TTL_MS = 5 * 60 * 1000;
const QUICKJS_DEFAULT_SYNC_SLICE_MS = 30_000;
const MAX_SET_TIMEOUT_MS = 2_147_483_647;
const MAX_MARSHAL_DEPTH = 32;

const GUEST_BOOTSTRAP = `
(() => {
	const timers = new Map();
	const counts = new Map();
	const safePrint = (level, args) => globalThis.__musepi_qjs_console__(level, args);
	globalThis.console = {
		log: (...args) => safePrint("log", args),
		info: (...args) => safePrint("info", args),
		warn: (...args) => safePrint("warn", args),
		error: (...args) => safePrint("error", args),
		debug: (...args) => safePrint("debug", args),
		dir: value => safePrint("log", [value]),
		dirxml: (...args) => safePrint("log", args),
		assert: (cond, ...args) => {
			if (cond) return;
			safePrint("error", args.length > 0 ? ["Assertion failed:", ...args] : ["Assertion failed"]);
		},
		time: (label = "default") => { timers.set(String(label), Date.now()); },
		timeLog: (label = "default", ...args) => {
			const k = String(label);
			const s = timers.get(k);
			if (s === undefined) { safePrint("warn", ["Timer '" + k + "' does not exist"]); return; }
			safePrint("log", [k + ": " + (Date.now() - s) + "ms", ...args]);
		},
		timeEnd: (label = "default") => {
			const k = String(label);
			const s = timers.get(k);
			if (s === undefined) { safePrint("warn", ["Timer '" + k + "' does not exist"]); return; }
			timers.delete(k);
			safePrint("log", [k + ": " + (Date.now() - s) + "ms"]);
		},
		count: (label = "default") => {
			const k = String(label);
			const n = (counts.get(k) ?? 0) + 1;
			counts.set(k, n);
			safePrint("log", [k + ": " + n]);
		},
		countReset: (label = "default") => { counts.delete(String(label)); },
		group: (...args) => { if (args.length > 0) safePrint("log", args); },
		groupCollapsed: (...args) => { if (args.length > 0) safePrint("log", args); },
		groupEnd: () => {},
		trace: (...args) => {
			const stack = String(new Error().stack ?? "").split("\\n").slice(2).join("\\n");
			safePrint("log", [args.length > 0 ? "Trace: " + args.join(" ") : "Trace", stack]);
		},
	};
	globalThis.print = (...args) => safePrint("print", args);
	globalThis.display = value => { globalThis.__musepi_qjs_display__(value); };
	globalThis.log = message => { globalThis.__musepi_qjs_status__("log", { message: String(message) }); };
	globalThis.phase = title => {
		globalThis.__musepi_phase__ = String(title);
		globalThis.__musepi_qjs_status__("phase", { title: String(title) });
	};
	globalThis.__musepi_import__ = () => {
		throw new Error("import is blocked in run_code sandbox");
	};
	globalThis.setTimeout = (fn, ms = 0, ...args) => {
		if (typeof fn !== "function") throw new TypeError("setTimeout callback must be a function");
		return globalThis.__musepi_qjs_set_timeout__(() => fn(...args), Number(ms) || 0);
	};
	globalThis.clearTimeout = id => { globalThis.__musepi_qjs_clear_timeout__(Number(id) || 0); };
	const IGNORED_PROPS = new Set(["then", "catch", "finally", "toJSON", "inspect", "constructor", "prototype", "__proto__"]);
	const toolsProxy = new Proxy(Object.create(null), {
		get(_target, prop) {
			if (typeof prop !== "string" || IGNORED_PROPS.has(prop)) return undefined;
			return args => globalThis.__musepi_qjs_call_tool__(prop, args);
		},
		has(_target, prop) {
			return typeof prop === "string" && !IGNORED_PROPS.has(prop);
		},
	});
	Object.defineProperty(globalThis, "tools", { value: toolsProxy, writable: false, enumerable: true, configurable: false });
	Object.defineProperty(globalThis, "tool", { value: toolsProxy, writable: false, enumerable: true, configurable: false });
})();
`;

let quickJsModulePromise: Promise<QuickJSWASMModule> | undefined;

/** Lazily load and cache the compiled QuickJS-ng WASM module singleton. */
export function getQuickJsModule(): Promise<QuickJSWASMModule> {
	if (!quickJsModulePromise) {
		quickJsModulePromise = newQuickJSWASMModuleFromVariant(releaseSyncVariant).catch(error => {
			quickJsModulePromise = undefined;
			throw error;
		});
	}
	return quickJsModulePromise;
}

interface ActiveQuickJsRun {
	options: JsExecutorOptions;
	signal: AbortSignal | undefined;
	outputSink: OutputSink;
	displayOutputs: JsDisplayOutput[];
	finalExpressionSet: boolean;
	finalExpressionHandle: QuickJSHandle | undefined;
	pendingTools: Set<AbortController>;
	pendingTimers: Map<number, { handle: NodeJS.Timeout; callback: QuickJSHandle }>;
	nextTimerId: number;
	syncSliceMs: number;
	syncDeadlineMs: number;
	interruptReason: "abort" | "sync-timeout" | undefined;
	pumping: boolean;
	needsPump: boolean;
	wakeSettler: (() => void) | undefined;
	disposed: boolean;
}

interface QuickJsSession {
	sessionKey: string;
	disposerKey: string;
	unregisterDisposer: () => void;
	runtime: QuickJSRuntime;
	context: QuickJSContext;
	activeRun: ActiveQuickJsRun | undefined;
	idleTimer: NodeJS.Timeout | undefined;
	queue: Promise<void>;
	disposed: boolean;
}

const quickJsSessions = new Map<string, QuickJsSession>();
const ownerSessionKeys = new Map<string, Set<string>>();
const ownerUnregisters = new Map<string, () => void>();

function registerSessionOwnership(disposerKey: string, sessionKey: string): () => void {
	let keys = ownerSessionKeys.get(disposerKey);
	if (!keys) {
		keys = new Set();
		ownerSessionKeys.set(disposerKey, keys);
		const unregister = registerEvalOwnerDisposer(disposerKey, () => {
			disposeQuickJsSessionsByDisposerKey(disposerKey);
		});
		ownerUnregisters.set(disposerKey, unregister);
	}
	keys.add(sessionKey);
	return () => {
		const current = ownerSessionKeys.get(disposerKey);
		if (!current) return;
		current.delete(sessionKey);
		if (current.size === 0) {
			ownerSessionKeys.delete(disposerKey);
			const unregister = ownerUnregisters.get(disposerKey);
			ownerUnregisters.delete(disposerKey);
			unregister?.();
		}
	};
}

function disposeQuickJsSessionsByDisposerKey(disposerKey: string): void {
	const keys = ownerSessionKeys.get(disposerKey);
	if (!keys) return;
	for (const key of [...keys]) {
		disposeQuickJsSession(key);
	}
}

/** Dispose a single pooled QuickJS-ng session runtime immediately. */
export function disposeQuickJsSession(sessionKey: string): void {
	const session = quickJsSessions.get(sessionKey);
	if (!session) return;
	quickJsSessions.delete(sessionKey);
	destroySession(session);
}

/** Dispose all pooled QuickJS-ng session runtimes. */
export function disposeAllQuickJsSessions(): void {
	for (const key of [...quickJsSessions.keys()]) {
		disposeQuickJsSession(key);
	}
}

function clearActiveRunTimers(run: ActiveQuickJsRun): void {
	for (const timer of run.pendingTimers.values()) {
		clearTimeout(timer.handle);
		if (timer.callback.alive) timer.callback.dispose();
	}
	run.pendingTimers.clear();
}

function destroySession(session: QuickJsSession): void {
	if (session.disposed) return;
	session.disposed = true;
	if (session.idleTimer) {
		clearTimeout(session.idleTimer);
		session.idleTimer = undefined;
	}
	session.unregisterDisposer();
	const run = session.activeRun;
	if (run) {
		run.disposed = true;
		for (const ctrl of run.pendingTools) ctrl.abort(new ToolAbortError("QuickJS session disposed"));
		run.pendingTools.clear();
		clearActiveRunTimers(run);
		run.wakeSettler?.();
		session.activeRun = undefined;
	}
	try {
		session.context.dispose();
	} catch (error) {
		logger.debug("QuickJS context dispose warning", {
			sessionKey: session.sessionKey,
			error: error instanceof Error ? error.message : String(error),
		});
	}
	try {
		session.runtime.dispose();
	} catch (error) {
		logger.debug("QuickJS runtime dispose warning", {
			sessionKey: session.sessionKey,
			error: error instanceof Error ? error.message : String(error),
		});
	}
}

function scheduleIdleEviction(session: QuickJsSession): void {
	if (session.disposed) return;
	if (session.idleTimer) clearTimeout(session.idleTimer);
	session.idleTimer = setTimeout(() => {
		if (!session.activeRun && quickJsSessions.get(session.sessionKey) === session) {
			disposeQuickJsSession(session.sessionKey);
		}
	}, QUICKJS_IDLE_TTL_MS);
	session.idleTimer.unref?.();
}

/** Marshal a host JS value into a QuickJS handle safely without leaking intermediates. */
export function hostValueToQuickJs(
	vm: QuickJSContext,
	value: unknown,
	seen: Map<object, QuickJSHandle> = new Map(),
	depth = 0,
): QuickJSHandle {
	if (value === undefined) return vm.undefined;
	if (value === null) return vm.null;
	const kind = typeof value;
	if (kind === "boolean") return value ? vm.true : vm.false;
	if (kind === "number") return vm.newNumber(value as number);
	if (kind === "string") return vm.newString(value as string);
	if (kind === "bigint") return vm.newBigInt(value as bigint);
	if (kind === "symbol") return vm.newString(String(value));
	if (kind === "function") return vm.undefined;
	if (depth > MAX_MARSHAL_DEPTH) return vm.newString("[max depth exceeded]");

	const obj = value as object;
	const existing = seen.get(obj);
	if (existing && existing.alive) return existing.dup();

	if (obj instanceof Date) {
		const dateCtor = vm.getProp(vm.global, "Date");
		const msHandle = vm.newNumber(obj.getTime());
		try {
			const call = vm.callFunction(dateCtor, vm.undefined, msHandle);
			if (call.error) {
				call.error.dispose();
				return vm.newString(obj.toISOString());
			}
			return call.value;
		} finally {
			msHandle.dispose();
			dateCtor.dispose();
		}
	}

	if (obj instanceof Error) {
		return vm.newError({ name: obj.name, message: obj.message });
	}

	if (obj instanceof ArrayBuffer) {
		return vm.newArrayBuffer(obj);
	}

	if (obj instanceof Uint8Array) {
		const copy = obj.byteOffset === 0 && obj.byteLength === obj.buffer.byteLength ? obj.buffer : obj.slice().buffer;
		const abHandle = vm.newArrayBuffer(copy);
		const ctor = vm.getProp(vm.global, "Uint8Array");
		try {
			const wrapped = vm.callFunction(ctor, vm.undefined, abHandle);
			if (wrapped.error) {
				wrapped.error.dispose();
				return abHandle.dup();
			}
			return wrapped.value;
		} finally {
			abHandle.dispose();
			ctor.dispose();
		}
	}

	if (Array.isArray(obj)) {
		const arr = vm.newArray();
		seen.set(obj, arr);
		for (let i = 0; i < obj.length; i++) {
			const elem = hostValueToQuickJs(vm, obj[i], seen, depth + 1);
			vm.setProp(arr, i, elem);
			elem.dispose();
		}
		return arr;
	}

	const record = vm.newObject();
	seen.set(obj, record);
	for (const key of Object.keys(obj)) {
		const propVal = (obj as Record<string, unknown>)[key];
		if (typeof propVal === "function") continue;
		const valHandle = hostValueToQuickJs(vm, propVal, seen, depth + 1);
		vm.setProp(record, key, valHandle);
		valHandle.dispose();
	}
	return record;
}

/** Marshal a QuickJS handle into a plain host value, safe against cycles and non-JSON primitives. */
export function quickJsValueToHost(vm: QuickJSContext, handle: QuickJSHandle): unknown {
	const kind = vm.typeof(handle);
	if (kind === "undefined") return undefined;
	if (kind === "boolean" || kind === "number" || kind === "string" || kind === "bigint") {
		return vm.dump(handle);
	}
	if (kind === "symbol" || kind === "function") {
		return undefined;
	}
	try {
		return vm.dump(handle);
	} catch {
		try {
			return vm.getString(handle);
		} catch {
			return "[unserializable]";
		}
	}
}

function formatQuickJsArgs(args: unknown[]): string {
	const text = args
		.map(arg => (typeof arg === "string" ? arg : util.inspect(arg, { depth: 6, colors: false, breakLength: 120 })))
		.join(" ");
	return redactConsoleBase64(text);
}

function formatFinalValue(value: unknown): string {
	if (typeof value === "string") return value;
	if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint" || value === null) {
		return String(value);
	}
	try {
		return redactConsoleBase64(JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
	} catch {
		return util.inspect(value, { depth: 6, colors: false, breakLength: 120 });
	}
}

function emitStatusToRun(run: ActiveQuickJsRun, event: JsStatusEvent): void {
	run.options.onStatus?.(event);
	if (isEvalTimeoutControlEvent(event)) return;
	run.displayOutputs.push({ type: "status", event });
}

function handleDisplayValue(run: ActiveQuickJsRun, value: unknown): void {
	if (value === undefined) return;
	if (value && typeof value === "object") {
		const record = value as Record<string, unknown>;
		if (record.type === "image" && typeof record.mimeType === "string") {
			const data = coerceImageBase64(record.data);
			if (data !== null) {
				run.displayOutputs.push({ type: "image", data, mimeType: record.mimeType });
				return;
			}
			run.outputSink.push("[display: image dropped — data must be strict base64 or Uint8Array/Buffer]\n");
			return;
		}
		try {
			run.displayOutputs.push({ type: "json", data: structuredClone(value) });
		} catch {
			run.outputSink.push(`${Object.prototype.toString.call(value)}\n`);
		}
		return;
	}
	run.outputSink.push(`${String(value)}\n`);
}

function pumpPendingJobs(session: QuickJsSession, run: ActiveQuickJsRun): void {
	if (session.disposed || run.disposed || session.activeRun !== run) return;
	if (run.pumping) {
		run.needsPump = true;
		return;
	}
	run.pumping = true;
	try {
		do {
			run.needsPump = false;
			run.syncDeadlineMs = Date.now() + run.syncSliceMs;
			while (true) {
				const pending = session.runtime.executePendingJobs(64);
				if (pending.error) {
					const errVal = quickJsValueToHost(session.context, pending.error);
					pending.error.dispose();
					logger.debug("QuickJS rejected background job", {
						sessionKey: session.sessionKey,
						error: errVal instanceof Error ? errVal.message : String(errVal),
					});
					continue;
				}
				if (pending.value === 0) break;
			}
		} while (run.needsPump && !session.disposed && !run.disposed && session.activeRun === run);
	} finally {
		run.pumping = false;
	}
}

function formatVmError(vm: QuickJSContext, errHandle: QuickJSHandle): Error {
	const dumped = quickJsValueToHost(vm, errHandle);
	if (dumped && typeof dumped === "object") {
		const rec = dumped as { name?: unknown; message?: unknown; stack?: unknown };
		const name = typeof rec.name === "string" && rec.name.length > 0 ? rec.name : "Error";
		const message = typeof rec.message === "string" ? rec.message : String(dumped);
		const err = new Error(message);
		err.name = name;
		const header = message ? `${name}: ${message}` : name;
		if (typeof rec.stack === "string" && rec.stack.trim().length > 0) {
			err.stack = rec.stack.includes(message) && message.length > 0 ? rec.stack : `${header}\n${rec.stack}`;
		} else {
			err.stack = header;
		}
		return err;
	}
	return new Error(String(dumped));
}

function installHostBridges(session: QuickJsSession): void {
	const vm = session.context;

	const consoleFn = vm.newFunction("__musepi_qjs_console__", (_levelHandle, argsHandle) => {
		const run = session.activeRun;
		if (!run || run.disposed) return vm.undefined;
		const args = argsHandle ? quickJsValueToHost(vm, argsHandle) : [];
		const list = Array.isArray(args) ? args : [args];
		run.outputSink.push(`${formatQuickJsArgs(list)}\n`);
		return vm.undefined;
	});
	vm.setProp(vm.global, "__musepi_qjs_console__", consoleFn);
	consoleFn.dispose();

	const displayFn = vm.newFunction("__musepi_qjs_display__", valueHandle => {
		const run = session.activeRun;
		if (!run || run.disposed || !valueHandle) return vm.undefined;
		handleDisplayValue(run, quickJsValueToHost(vm, valueHandle));
		return vm.undefined;
	});
	vm.setProp(vm.global, "__musepi_qjs_display__", displayFn);
	displayFn.dispose();

	const statusFn = vm.newFunction("__musepi_qjs_status__", (opHandle, payloadHandle) => {
		const run = session.activeRun;
		if (!run || run.disposed || !opHandle) return vm.undefined;
		const op = vm.getString(opHandle);
		const payload = payloadHandle ? quickJsValueToHost(vm, payloadHandle) : undefined;
		const event: JsStatusEvent =
			payload && typeof payload === "object" && !Array.isArray(payload)
				? { ...(payload as Record<string, unknown>), op }
				: { op };
		emitStatusToRun(run, event);
		return vm.undefined;
	});
	vm.setProp(vm.global, "__musepi_qjs_status__", statusFn);
	statusFn.dispose();

	const finalExprFn = vm.newFunction("__musepi_set_final_expr__", valueHandle => {
		const run = session.activeRun;
		if (!run || run.disposed) return vm.undefined;
		if (run.finalExpressionHandle && run.finalExpressionHandle.alive) {
			run.finalExpressionHandle.dispose();
		}
		run.finalExpressionSet = true;
		run.finalExpressionHandle = valueHandle ? valueHandle.dup() : undefined;
		return vm.undefined;
	});
	vm.setProp(vm.global, "__musepi_set_final_expr__", finalExprFn);
	finalExprFn.dispose();

	const setTimeoutFn = vm.newFunction("__musepi_qjs_set_timeout__", (cbHandle, msHandle) => {
		const run = session.activeRun;
		if (!run || run.disposed || !cbHandle) return vm.newNumber(0);
		const rawMs = msHandle ? Number(vm.dump(msHandle)) : 0;
		const clampedMs = Math.min(Math.max(0, Number.isFinite(rawMs) ? rawMs : 0), MAX_SET_TIMEOUT_MS);
		const timerId = run.nextTimerId++;
		const callback = cbHandle.dup();
		const handle = setTimeout(() => {
			const entry = run.pendingTimers.get(timerId);
			if (!entry) return;
			run.pendingTimers.delete(timerId);
			if (session.disposed || run.disposed || session.activeRun !== run) {
				if (entry.callback.alive) entry.callback.dispose();
				return;
			}
			run.syncDeadlineMs = Date.now() + run.syncSliceMs;
			const call = vm.callFunction(entry.callback, vm.undefined);
			entry.callback.dispose();
			if (call.error) {
				const err = formatVmError(vm, call.error);
				call.error.dispose();
				run.outputSink.push(`${err.stack || err.message}\n`);
			} else {
				call.value.dispose();
			}
			pumpPendingJobs(session, run);
			run.wakeSettler?.();
		}, clampedMs);
		handle.unref?.();
		run.pendingTimers.set(timerId, { handle, callback });
		return vm.newNumber(timerId);
	});
	vm.setProp(vm.global, "__musepi_qjs_set_timeout__", setTimeoutFn);
	setTimeoutFn.dispose();

	const clearTimeoutFn = vm.newFunction("__musepi_qjs_clear_timeout__", idHandle => {
		const run = session.activeRun;
		if (!run || !idHandle) return vm.undefined;
		const timerId = Number(vm.dump(idHandle));
		const entry = run.pendingTimers.get(timerId);
		if (!entry) return vm.undefined;
		run.pendingTimers.delete(timerId);
		clearTimeout(entry.handle);
		if (entry.callback.alive) entry.callback.dispose();
		return vm.undefined;
	});
	vm.setProp(vm.global, "__musepi_qjs_clear_timeout__", clearTimeoutFn);
	clearTimeoutFn.dispose();

	const callToolFn = vm.newFunction("__musepi_qjs_call_tool__", (nameHandle, argsHandle) => {
		const run = session.activeRun;
		if (!run || run.disposed) {
			const deferred = vm.newPromise();
			const err = vm.newError("Run is no longer active");
			deferred.reject(err);
			err.dispose();
			return deferred.handle;
		}
		if (run.signal?.aborted) {
			const deferred = vm.newPromise();
			const err = vm.newError("Run was aborted");
			deferred.reject(err);
			err.dispose();
			return deferred.handle;
		}
		const toolName = nameHandle ? vm.getString(nameHandle) : "";
		const args = argsHandle ? quickJsValueToHost(vm, argsHandle) : undefined;
		const deferred: QuickJSDeferredPromise = vm.newPromise();
		const ctrl = new AbortController();
		run.pendingTools.add(ctrl);

		callSessionTool(toolName, args, {
			session: run.options.session,
			context: run.options.context,
			toolAllowlist: run.options.toolAllowlist,
			toolAllowAll: run.options.toolAllowAll,
			toolEnabledNames: run.options.toolEnabledNames,
			signal: ctrl.signal,
			emitStatus: event => {
				if (!run.disposed) emitStatusToRun(run, event);
			},
		})
			.then(
				value => {
					if (session.disposed || run.disposed || session.activeRun !== run || !deferred.alive) {
						if (deferred.alive) {
							const abortHandle = vm.newError({ name: "Error", message: "run_code host call aborted" });
							deferred.reject(abortHandle);
							abortHandle.dispose();
						}
						return;
					}
					const valueHandle = hostValueToQuickJs(vm, value);
					deferred.resolve(valueHandle);
					valueHandle.dispose();
					pumpPendingJobs(session, run);
				},
				error => {
					if (session.disposed || run.disposed || session.activeRun !== run || !deferred.alive) {
						if (deferred.alive) {
							const errObj =
								error instanceof Error
									? { name: error.name, message: error.message }
									: { name: "Error", message: String(error) };
							const abortHandle = vm.newError(errObj);
							deferred.reject(abortHandle);
							abortHandle.dispose();
						}
						return;
					}
					const errObj =
						error instanceof Error
							? { name: error.name, message: error.message }
							: { name: "Error", message: String(error) };
					const errHandle = vm.newError(errObj);
					deferred.reject(errHandle);
					errHandle.dispose();
					pumpPendingJobs(session, run);
				},
			)
			.finally(() => {
				run.pendingTools.delete(ctrl);
				run.wakeSettler?.();
			});

		return deferred.handle;
	});
	vm.setProp(vm.global, "__musepi_qjs_call_tool__", callToolFn);
	callToolFn.dispose();

	const bootstrapResult = vm.evalCode(GUEST_BOOTSTRAP, "musepi-run-code-bootstrap.js", { type: "global" });
	if (bootstrapResult.error) {
		const err = formatVmError(vm, bootstrapResult.error);
		bootstrapResult.error.dispose();
		throw err;
	}
	bootstrapResult.value.dispose();
}

async function createQuickJsSession(sessionKey: string, disposerKey: string): Promise<QuickJsSession> {
	const mod = await getQuickJsModule();
	const runtime = mod.newRuntime();
	runtime.setMemoryLimit(QUICKJS_MEMORY_LIMIT_BYTES);
	runtime.setMaxStackSize(QUICKJS_MAX_STACK_BYTES);
	const context = runtime.newContext();
	const unregisterDisposer = registerSessionOwnership(disposerKey, sessionKey);
	const session: QuickJsSession = {
		sessionKey,
		disposerKey,
		unregisterDisposer,
		runtime,
		context,
		activeRun: undefined,
		idleTimer: undefined,
		queue: Promise.resolve(),
		disposed: false,
	};
	runtime.setInterruptHandler(() => {
		const run = session.activeRun;
		if (!run || run.disposed) return false;
		if (run.signal?.aborted) {
			run.interruptReason = "abort";
			return true;
		}
		if (Date.now() > run.syncDeadlineMs) {
			run.interruptReason = "sync-timeout";
			return true;
		}
		return false;
	});
	try {
		installHostBridges(session);
	} catch (error) {
		destroySession(session);
		throw error;
	}
	return session;
}

async function acquireQuickJsSession(sessionKey: string, disposerKey: string, reset: boolean): Promise<QuickJsSession> {
	if (reset) {
		disposeQuickJsSession(sessionKey);
	}
	const existing = quickJsSessions.get(sessionKey);
	if (existing && !existing.disposed) {
		if (existing.idleTimer) {
			clearTimeout(existing.idleTimer);
			existing.idleTimer = undefined;
		}
		return existing;
	}
	const created = await createQuickJsSession(sessionKey, disposerKey);
	const raced = quickJsSessions.get(sessionKey);
	if (raced && !raced.disposed) {
		destroySession(created);
		return raced;
	}
	quickJsSessions.set(sessionKey, created);
	return created;
}

function getExecutionTimeoutMs(options: Pick<JsExecutorOptions, "deadlineMs" | "timeoutMs">): number | undefined {
	if (options.deadlineMs !== undefined) {
		return Math.max(1, options.deadlineMs - Date.now());
	}
	return options.timeoutMs;
}

function isAbortError(error: unknown): boolean {
	return (
		(error instanceof DOMException && (error.name === "AbortError" || error.name === "TimeoutError")) ||
		(error instanceof Error &&
			(error.name === "AbortError" || error.name === "TimeoutError" || error.name === "ToolAbortError"))
	);
}

function isTimeoutReason(reason: unknown): boolean {
	return (
		(reason instanceof DOMException && reason.name === "TimeoutError") ||
		(reason instanceof Error && reason.name === "TimeoutError")
	);
}

function isFatalQuickJsError(error: Error): boolean {
	const msg = error.message.toLowerCase();
	return msg.includes("interrupted") || msg.includes("out of memory") || msg.includes("stack overflow");
}

function formatTimeoutAnnotation(timeoutMs: number | undefined, syncLoop: boolean): string {
	const reset = "The QuickJS-ng sandbox state was reset; variables from earlier cells are gone.";
	if (syncLoop) {
		const secs = Math.max(1, Math.round((timeoutMs ?? QUICKJS_DEFAULT_SYNC_SLICE_MS) / 1000));
		return `Script exceeded the synchronous execution budget (${secs}s without yielding). ${reset}`;
	}
	if (timeoutMs === undefined) return `Script timed out. ${reset}`;
	const secs = Math.max(1, Math.round(timeoutMs / 1000));
	return `Script timed out after ${secs} seconds. ${reset}`;
}

async function runCellOnSession(
	session: QuickJsSession,
	code: string,
	options: JsExecutorOptions,
	outputSink: OutputSink,
	displayOutputs: JsDisplayOutput[],
	signal: AbortSignal | undefined,
	legacyTimeoutMs: number | undefined,
): Promise<{ exitCode: number | undefined; cancelled: boolean; shouldRecycle: boolean }> {
	const vm = session.context;
	const budgetMs = legacyTimeoutMs ?? options.idleTimeoutMs;
	const syncSliceMs = typeof budgetMs === "number" && budgetMs > 0 ? budgetMs : QUICKJS_DEFAULT_SYNC_SLICE_MS;
	const run: ActiveQuickJsRun = {
		options,
		signal,
		outputSink,
		displayOutputs,
		finalExpressionSet: false,
		finalExpressionHandle: undefined,
		pendingTools: new Set(),
		pendingTimers: new Map(),
		nextTimerId: 1,
		syncSliceMs,
		syncDeadlineMs: Date.now() + syncSliceMs,
		interruptReason: undefined,
		pumping: false,
		needsPump: false,
		wakeSettler: undefined,
		disposed: false,
	};
	session.activeRun = run;

	const onAbort = (): void => {
		run.interruptReason = "abort";
		const reason = signal?.reason;
		const abortErr =
			reason instanceof Error
				? reason
				: new ToolAbortError(typeof reason === "string" ? reason : "Execution aborted");
		for (const ctrl of run.pendingTools) ctrl.abort(abortErr);
		clearActiveRunTimers(run);
		run.wakeSettler?.();
	};
	if (signal?.aborted) {
		onAbort();
		session.activeRun = undefined;
		return { exitCode: undefined, cancelled: true, shouldRecycle: true };
	}
	signal?.addEventListener("abort", onAbort, { once: true });

	let shouldRecycle = false;
	try {
		const wrapped = await wrapCode(code, { publishGlobals: true });
		if (signal?.aborted || session.disposed) {
			return { exitCode: undefined, cancelled: true, shouldRecycle: true };
		}
		run.syncDeadlineMs = Date.now() + run.syncSliceMs;
		const evalResult = vm.evalCode(wrapped.source, `run-code-${crypto.randomUUID()}.js`, { type: "global" });
		if (evalResult.error) {
			const err = formatVmError(vm, evalResult.error);
			evalResult.error.dispose();
			if (run.interruptReason === "abort" || signal?.aborted) {
				return { exitCode: undefined, cancelled: true, shouldRecycle: true };
			}
			if (run.interruptReason === "sync-timeout") {
				outputSink.push(formatTimeoutAnnotation(syncSliceMs, true));
				return { exitCode: undefined, cancelled: true, shouldRecycle: true };
			}
			if (isFatalQuickJsError(err)) shouldRecycle = true;
			outputSink.push(err.stack || err.message);
			return { exitCode: 1, cancelled: false, shouldRecycle };
		}

		let resultHandle = evalResult.value;
		pumpPendingJobs(session, run);

		const settleResult = async (handle: QuickJSHandle): Promise<unknown> => {
			if (!handle.alive) return undefined;
			const initial = vm.getPromiseState(handle);
			if (initial.type === "fulfilled") {
				if (initial.notAPromise) {
					if (initial.value !== handle && initial.value.alive) initial.value.dispose();
					return quickJsValueToHost(vm, handle);
				}
				const val = quickJsValueToHost(vm, initial.value);
				if (initial.value !== handle && initial.value.alive) initial.value.dispose();
				return val;
			}
			if (initial.type === "rejected") {
				const err = formatVmError(vm, initial.error);
				initial.error.dispose();
				throw err;
			}
			// Wait while either the guest promise is still pending or host tool calls / timers remain live.
			while (!session.disposed && !run.disposed) {
				pumpPendingJobs(session, run);
				const currentState = vm.getPromiseState(handle);
				if (currentState.type === "fulfilled") {
					const val = quickJsValueToHost(vm, currentState.value);
					if (currentState.value !== handle && currentState.value.alive) currentState.value.dispose();
					return val;
				}
				if (currentState.type === "rejected") {
					const err = formatVmError(vm, currentState.error);
					currentState.error.dispose();
					throw err;
				}
				if (run.signal?.aborted) {
					throw run.signal.reason instanceof Error ? run.signal.reason : new ToolAbortError("Execution aborted");
				}
				if (run.pendingTools.size === 0 && run.pendingTimers.size === 0) {
					// Microtask queue drained with no pending host work (unresolved promise).
					throw new Error("Script returned a promise that never settled");
				}
				await new Promise<void>(resolve => {
					run.wakeSettler = () => {
						run.wakeSettler = undefined;
						resolve();
					};
				});
			}
			throw new ToolAbortError("Execution aborted");
		};

		try {
			const settledValue = await settleResult(resultHandle);
			const finalValue =
				wrapped.finalExpressionReturned && run.finalExpressionSet && run.finalExpressionHandle
					? await settleResult(run.finalExpressionHandle)
					: settledValue;
			// Drain any floated tool calls started by the script before settling the run.
			while (!session.disposed && !run.disposed && run.pendingTools.size > 0 && !signal?.aborted) {
				await new Promise<void>(resolve => {
					run.wakeSettler = () => {
						run.wakeSettler = undefined;
						resolve();
					};
				});
			}
			if (signal?.aborted || run.interruptReason === "abort") {
				return { exitCode: undefined, cancelled: true, shouldRecycle: true };
			}
			if (run.interruptReason === "sync-timeout") {
				outputSink.push(formatTimeoutAnnotation(syncSliceMs, true));
				return { exitCode: undefined, cancelled: true, shouldRecycle: true };
			}
			if (finalValue !== undefined) {
				outputSink.push(`${formatFinalValue(finalValue)}\n`);
			}
			return { exitCode: 0, cancelled: false, shouldRecycle: false };
		} catch (error) {
			if (run.interruptReason === "abort" || signal?.aborted || isAbortError(error)) {
				return { exitCode: undefined, cancelled: true, shouldRecycle: true };
			}
			if (run.interruptReason === "sync-timeout") {
				outputSink.push(formatTimeoutAnnotation(syncSliceMs, true));
				return { exitCode: undefined, cancelled: true, shouldRecycle: true };
			}
			const err = error instanceof Error ? error : new Error(String(error));
			if (isFatalQuickJsError(err)) shouldRecycle = true;
			outputSink.push(err.stack || err.message);
			return { exitCode: 1, cancelled: false, shouldRecycle };
		} finally {
			if (resultHandle.alive) resultHandle.dispose();
		}
	} catch (error) {
		if (run.interruptReason === "abort" || signal?.aborted || isAbortError(error)) {
			return { exitCode: undefined, cancelled: true, shouldRecycle: true };
		}
		if (run.interruptReason === "sync-timeout") {
			outputSink.push(formatTimeoutAnnotation(syncSliceMs, true));
			return { exitCode: undefined, cancelled: true, shouldRecycle: true };
		}
		const err = error instanceof Error ? error : new Error(String(error));
		if (isFatalQuickJsError(err)) shouldRecycle = true;
		outputSink.push(err.stack || err.message);
		return { exitCode: 1, cancelled: false, shouldRecycle };
	} finally {
		signal?.removeEventListener("abort", onAbort);
		if (run.finalExpressionHandle && run.finalExpressionHandle.alive) {
			run.finalExpressionHandle.dispose();
			run.finalExpressionHandle = undefined;
		}
		clearActiveRunTimers(run);
		for (const ctrl of run.pendingTools) ctrl.abort(new ToolAbortError("Script finished"));
		run.pendingTools.clear();
		run.disposed = true;
		run.wakeSettler = undefined;
		if (session.activeRun === run) session.activeRun = undefined;
	}
}

/**
 * Execute a `run_code` script inside a pooled per-session QuickJS-ng WASM isolate.
 * Direct `eval` continues to use {@link executeJs} in the Bun/Node eval worker.
 */
export async function executeQuickJs(code: string, options: JsExecutorOptions): Promise<JsResult> {
	const displayOutputs: JsDisplayOutput[] = [];
	const outputSink = new OutputSink({
		artifactPath: options.artifactPath,
		artifactId: options.artifactId,
		spillThreshold: DEFAULT_MAX_BYTES,
		headBytes: resolveOutputSinkHeadBytes(options.session.settings),
		maxColumns: resolveOutputMaxColumns(options.session.settings),
		onChunk: chunk => options.onChunk?.(chunk),
	});
	const legacyTimeoutMs = getExecutionTimeoutMs(options);
	const timeoutSignal =
		typeof legacyTimeoutMs === "number" && Number.isFinite(legacyTimeoutMs) && legacyTimeoutMs > 0
			? AbortSignal.timeout(legacyTimeoutMs)
			: undefined;
	const signal =
		options.signal && timeoutSignal
			? AbortSignal.any([options.signal, timeoutSignal])
			: (options.signal ?? timeoutSignal);
	const sessionKey = options.sessionId;
	const disposerKey = options.kernelOwnerId ?? sessionKey;

	try {
		const session = await acquireQuickJsSession(sessionKey, disposerKey, options.reset === true);
		let outcome: { exitCode: number | undefined; cancelled: boolean; shouldRecycle: boolean } = {
			exitCode: 1,
			cancelled: false,
			shouldRecycle: false,
		};
		const task = session.queue.then(async () => {
			if (session.disposed) {
				const fresh = await acquireQuickJsSession(sessionKey, disposerKey, false);
				outcome = await runCellOnSession(fresh, code, options, outputSink, displayOutputs, signal, legacyTimeoutMs);
				if (outcome.shouldRecycle) disposeQuickJsSession(sessionKey);
				else scheduleIdleEviction(fresh);
				return;
			}
			outcome = await runCellOnSession(session, code, options, outputSink, displayOutputs, signal, legacyTimeoutMs);
			if (outcome.shouldRecycle) disposeQuickJsSession(sessionKey);
			else scheduleIdleEviction(session);
		});
		session.queue = task.catch(() => undefined);
		await task;

		if (outcome.cancelled && (Boolean(timeoutSignal?.aborted) || isTimeoutReason(options.signal?.reason))) {
			outputSink.push(formatTimeoutAnnotation(legacyTimeoutMs ?? options.idleTimeoutMs, false));
		}
		const summary = await outputSink.dump();
		return {
			output: summary.output,
			exitCode: outcome.exitCode,
			cancelled: outcome.cancelled,
			truncated: summary.truncated,
			artifactId: summary.artifactId,
			totalLines: summary.totalLines,
			totalBytes: summary.totalBytes,
			outputLines: summary.outputLines,
			outputBytes: summary.outputBytes,
			displayOutputs,
		};
	} catch (error) {
		if (error instanceof ToolError) throw error;
		const message = error instanceof Error ? error.stack || error.message : String(error);
		outputSink.push(message);
		const summary = await outputSink.dump();
		return {
			output: summary.output,
			exitCode: 1,
			cancelled: false,
			truncated: summary.truncated,
			artifactId: summary.artifactId,
			totalLines: summary.totalLines,
			totalBytes: summary.totalBytes,
			outputLines: summary.outputLines,
			outputBytes: summary.outputBytes,
			displayOutputs,
		};
	} finally {
		await outputSink.dispose();
	}
}
