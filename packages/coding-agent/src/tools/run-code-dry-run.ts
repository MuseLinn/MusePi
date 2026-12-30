/**
 * 500ms taint-tracked dry-run JSON Schema oracle for `run_code`.
 *
 * Executes the script in a fresh, disposable QuickJS-ng WASM context (16 MiB
 * heap, 512 KiB stack, 500ms CPU deadline) with zero real tool calls. Every
 * `tools.<name>(args)` returns a taint sentinel that propagates through
 * property access, calls, and string coercion. Only untainted literal arguments
 * are checked against each tool's JSON Schema; runtime errors, tainted inputs,
 * or timeouts degrade gracefully to `{ ok: true }` so valid dynamic scripts
 * never hit false positives.
 */

import { getQuickJsModule } from "../eval/js/quickjs-sandbox";
import { wrapCode } from "../eval/js/shared/rewrite-imports";

const DRY_RUN_MEMORY_LIMIT_BYTES = 16 * 1024 * 1024;
const DRY_RUN_MAX_STACK_BYTES = 512 * 1024;
const DRY_RUN_DEADLINE_MS = 500;
const TAINT_TOKEN = "__MUSEPI_DRYRUN_TAINT_7f9a__";
const VIOLATION_PREFIX = "__MUSEPI_DRYRUN_VIOLATION__:";
const TOOL_REF_RE = /\btools?\b/;

export interface DryRunOptions {
	/** JSON Schemas keyed by callable tool name (e.g. from `toolWireSchema`). */
	schemas: ReadonlyMap<string, unknown>;
	/** Optional deadline override (defaults to 500ms). */
	deadlineMs?: number;
}

export type DryRunResult =
	{ ok: true; skipped?: boolean; degraded?: boolean } | { ok: false; error: string; tool: string };

type TaintTagged =
	| { taint: true }
	| { taint: false; kind: "primitive"; value: unknown }
	| { taint: false; kind: "array"; items: TaintTagged[] }
	| { taint: false; kind: "object"; entries: Record<string, TaintTagged> };

const DRY_RUN_BOOTSTRAP = `
(() => {
	const TAINT = ${JSON.stringify(TAINT_TOKEN)};
	const taintedObjects = new WeakSet();
	const makeTainted = () => {
		const target = function () {};
		const proxy = new Proxy(target, {
			get(_t, prop) {
				if (prop === Symbol.toPrimitive) return () => TAINT;
				if (prop === "toString" || prop === "valueOf") return () => TAINT;
				if (prop === "toJSON") return () => TAINT;
				if (prop === "then" || prop === "catch" || prop === "finally") return undefined;
				if (prop === Symbol.iterator) {
					return function* () { yield makeTainted(); };
				}
				return makeTainted();
			},
			apply() {
				return makeTainted();
			},
			construct() {
				return makeTainted();
			},
			has() {
				return true;
			},
			ownKeys() {
				return [TAINT];
			},
			getOwnPropertyDescriptor(_t, prop) {
				if (prop === TAINT) {
					return { enumerable: true, configurable: true, value: makeTainted() };
				}
				return undefined;
			},
		});
		taintedObjects.add(proxy);
		return proxy;
	};
	const encode = (value, seen = new WeakSet(), depth = 0) => {
		if (depth > 16) return { taint: true };
		if (value === null || value === undefined) return { taint: false, kind: "primitive", value };
		const t = typeof value;
		if (t === "string") {
			if (value.includes(TAINT)) return { taint: true };
			return { taint: false, kind: "primitive", value };
		}
		if (t === "number" || t === "boolean") {
			return { taint: false, kind: "primitive", value };
		}
		if (t !== "object") {
			return { taint: true };
		}
		if (taintedObjects.has(value) || seen.has(value)) return { taint: true };
		if (value instanceof Date || value instanceof RegExp || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
			return { taint: true };
		}
		seen.add(value);
		if (Array.isArray(value)) {
			const items = [];
			for (let i = 0; i < value.length && i < 64; i++) {
				items.push(encode(value[i], seen, depth + 1));
			}
			return { taint: false, kind: "array", items };
		}
		const entries = {};
		const keys = Object.keys(value);
		for (let i = 0; i < keys.length && i < 64; i++) {
			const k = keys[i];
			if (k === TAINT) return { taint: true };
			entries[k] = encode(value[k], seen, depth + 1);
		}
		return { taint: false, kind: "object", entries };
	};
	const noop = () => {};
	globalThis.console = {
		log: noop, info: noop, warn: noop, error: noop, debug: noop, dir: noop,
		dirxml: noop, assert: noop, time: noop, timeLog: noop, timeEnd: noop,
		count: noop, countReset: noop, group: noop, groupCollapsed: noop, groupEnd: noop, trace: noop,
	};
	globalThis.print = noop;
	globalThis.display = noop;
	globalThis.log = noop;
	globalThis.phase = noop;
	globalThis.setTimeout = () => 0;
	globalThis.clearTimeout = noop;
	globalThis.__musepi_import__ = () => makeTainted();
	globalThis.__musepi_set_final_expr__ = noop;
	const IGNORED = new Set(["then", "catch", "finally", "toJSON", "inspect", "constructor", "prototype", "__proto__"]);
	const toolsProxy = new Proxy(Object.create(null), {
		get(_t, prop) {
			if (typeof prop !== "string" || IGNORED.has(prop)) return undefined;
			return args => {
				const err = globalThis.__musepi_dryrun_check__(prop, JSON.stringify(encode(args)));
				if (err) throw new Error(${JSON.stringify(VIOLATION_PREFIX)} + err);
				return Promise.resolve(makeTainted());
			};
		},
	});
	Object.defineProperty(globalThis, "tools", { value: toolsProxy, writable: false, configurable: false });
	Object.defineProperty(globalThis, "tool", { value: toolsProxy, writable: false, configurable: false });
})();
`;

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function matchesPrimitiveType(expected: string, value: unknown): boolean {
	switch (expected) {
		case "string":
			return typeof value === "string";
		case "number":
			return typeof value === "number" && Number.isFinite(value);
		case "integer":
			return typeof value === "number" && Number.isInteger(value);
		case "boolean":
			return typeof value === "boolean";
		case "null":
			return value === null;
		case "object":
			return value !== null && typeof value === "object" && !Array.isArray(value);
		case "array":
			return Array.isArray(value);
		default:
			return true;
	}
}

function taggedToPlain(tagged: TaintTagged): { hasTaint: boolean; value: unknown } {
	if (tagged.taint) return { hasTaint: true, value: undefined };
	if (tagged.kind === "primitive") return { hasTaint: false, value: tagged.value };
	if (tagged.kind === "array") {
		const out: unknown[] = [];
		for (const item of tagged.items) {
			const res = taggedToPlain(item);
			if (res.hasTaint) return { hasTaint: true, value: undefined };
			out.push(res.value);
		}
		return { hasTaint: false, value: out };
	}
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(tagged.entries)) {
		const res = taggedToPlain(v);
		if (res.hasTaint) return { hasTaint: true, value: undefined };
		out[k] = res.value;
	}
	return { hasTaint: false, value: out };
}

function formatExpectedType(schema: Record<string, unknown>): string {
	if (Array.isArray(schema.type)) return schema.type.map(String).join(" | ");
	if (typeof schema.type === "string") return schema.type;
	return "value";
}

function validateTagged(
	tagged: TaintTagged,
	rawSchema: unknown,
	path: string,
	rootSchema: Record<string, unknown>,
	depth = 0,
): string | undefined {
	if (tagged.taint || depth > 12) return undefined;
	let schema = asRecord(rawSchema);
	if (!schema) return undefined;

	if (typeof schema.$ref === "string") {
		const ref = schema.$ref;
		const defs = asRecord(rootSchema.$defs) ?? asRecord(rootSchema.definitions);
		const prefix = ref.startsWith("#/$defs/") ? "#/$defs/" : ref.startsWith("#/definitions/") ? "#/definitions/" : "";
		if (prefix && defs) {
			const resolved = asRecord(defs[ref.slice(prefix.length)]);
			if (!resolved) return undefined;
			schema = resolved;
		} else {
			return undefined;
		}
	}

	if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
		const anyMatch = schema.anyOf.some(
			branch => validateTagged(tagged, branch, path, rootSchema, depth + 1) === undefined,
		);
		return anyMatch ? undefined : `${path} does not match any allowed schema variant`;
	}
	if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
		const anyMatch = schema.oneOf.some(
			branch => validateTagged(tagged, branch, path, rootSchema, depth + 1) === undefined,
		);
		return anyMatch ? undefined : `${path} does not match any allowed schema variant`;
	}
	if (Array.isArray(schema.allOf) && schema.allOf.length > 0) {
		for (const branch of schema.allOf) {
			const err = validateTagged(tagged, branch, path, rootSchema, depth + 1);
			if (err) return err;
		}
		return undefined;
	}

	if (schema.const !== undefined) {
		if (tagged.kind !== "primitive" || tagged.value !== schema.const) {
			return `${path} must equal ${JSON.stringify(schema.const)}`;
		}
	}

	if (Array.isArray(schema.enum)) {
		const plain = taggedToPlain(tagged);
		if (!plain.hasTaint) {
			const matched = schema.enum.some(entry => Object.is(entry, plain.value));
			if (!matched) {
				return `${path} must be one of ${schema.enum.map(v => JSON.stringify(v)).join(", ")}`;
			}
		}
	}

	if (schema.type !== undefined) {
		const expectedTypes = Array.isArray(schema.type)
			? schema.type.filter((t): t is string => typeof t === "string")
			: typeof schema.type === "string"
				? [schema.type]
				: [];
		if (expectedTypes.length > 0) {
			let actualValue: unknown;
			if (tagged.kind === "primitive") actualValue = tagged.value;
			else if (tagged.kind === "array") actualValue = [];
			else actualValue = {};
			if (actualValue === undefined && !expectedTypes.includes("null")) {
				return `${path} must be ${formatExpectedType(schema)}, got undefined`;
			}
			const matches = expectedTypes.some(expected => matchesPrimitiveType(expected, actualValue));
			if (!matches) {
				const got = actualValue === null ? "null" : Array.isArray(actualValue) ? "array" : typeof actualValue;
				return `${path} must be ${formatExpectedType(schema)}, got ${got}`;
			}
		}
	}

	if (tagged.kind === "primitive") {
		if (typeof tagged.value === "number") {
			if (typeof schema.minimum === "number" && tagged.value < schema.minimum) {
				return `${path} must be >= ${schema.minimum}, got ${tagged.value}`;
			}
			if (typeof schema.maximum === "number" && tagged.value > schema.maximum) {
				return `${path} must be <= ${schema.maximum}, got ${tagged.value}`;
			}
		}
		if (typeof tagged.value === "string") {
			if (typeof schema.minLength === "number" && tagged.value.length < schema.minLength) {
				return `${path} must have length >= ${schema.minLength}`;
			}
			if (typeof schema.maxLength === "number" && tagged.value.length > schema.maxLength) {
				return `${path} must have length <= ${schema.maxLength}`;
			}
		}
		return undefined;
	}

	if (tagged.kind === "array") {
		if (schema.items !== undefined) {
			for (let i = 0; i < tagged.items.length; i++) {
				const err = validateTagged(tagged.items[i]!, schema.items, `${path}[${i}]`, rootSchema, depth + 1);
				if (err) return err;
			}
		}
		return undefined;
	}

	// tagged.kind === "object"
	const properties = asRecord(schema.properties);
	if (Array.isArray(schema.required)) {
		for (const reqKey of schema.required) {
			if (typeof reqKey !== "string") continue;
			if (!(reqKey in tagged.entries)) {
				return `${path} is missing required property "${reqKey}"`;
			}
		}
	}
	for (const [key, value] of Object.entries(tagged.entries)) {
		if (properties && key in properties) {
			const err = validateTagged(value, properties[key], `${path}.${key}`, rootSchema, depth + 1);
			if (err) return err;
			continue;
		}
		if (schema.additionalProperties === false) {
			return `${path} has unexpected property "${key}"`;
		}
		if (asRecord(schema.additionalProperties)) {
			const err = validateTagged(value, schema.additionalProperties, `${path}.${key}`, rootSchema, depth + 1);
			if (err) return err;
		}
	}
	return undefined;
}

/**
 * Validate literal `tools.<name>(args)` calls inside a `run_code` script using a
 * disposable 500ms taint-tracked QuickJS-ng VM with zero real tool dispatches.
 */
export async function dryRunValidateRunCode(code: string, options: DryRunOptions): Promise<DryRunResult> {
	if (options.schemas.size === 0 || !TOOL_REF_RE.test(code)) {
		return { ok: true, skipped: true };
	}

	const deadlineMs = Date.now() + (options.deadlineMs ?? DRY_RUN_DEADLINE_MS);
	let wrappedSource: string;
	try {
		const wrapped = await wrapCode(code, { publishGlobals: false });
		wrappedSource = wrapped.source;
	} catch {
		return { ok: true, degraded: true };
	}

	let mod: Awaited<ReturnType<typeof getQuickJsModule>>;
	try {
		mod = await getQuickJsModule();
	} catch {
		return { ok: true, degraded: true };
	}

	const runtime = mod.newRuntime();
	runtime.setMemoryLimit(DRY_RUN_MEMORY_LIMIT_BYTES);
	runtime.setMaxStackSize(DRY_RUN_MAX_STACK_BYTES);
	runtime.setInterruptHandler(() => Date.now() > deadlineMs);
	const vm = runtime.newContext();
	let firstViolation: { tool: string; error: string } | undefined;

	try {
		const checkFn = vm.newFunction("__musepi_dryrun_check__", (nameHandle, encodedHandle) => {
			if (firstViolation) return vm.newString(firstViolation.error);
			const toolName = nameHandle ? vm.getString(nameHandle) : "";
			const schema = asRecord(options.schemas.get(toolName));
			if (!schema || !encodedHandle) return vm.undefined;
			let tagged: TaintTagged;
			try {
				tagged = JSON.parse(vm.getString(encodedHandle)) as TaintTagged;
			} catch {
				return vm.undefined;
			}
			const err = validateTagged(tagged, schema, "args", schema);
			if (!err) return vm.undefined;
			const message = `Invalid arguments for tools.${toolName}: ${err}`;
			firstViolation = { tool: toolName, error: message };
			return vm.newString(message);
		});
		vm.setProp(vm.global, "__musepi_dryrun_check__", checkFn);
		checkFn.dispose();

		const boot = vm.evalCode(DRY_RUN_BOOTSTRAP, "run-code-dryrun-bootstrap.js", { type: "global" });
		if (boot.error) {
			boot.error.dispose();
			return { ok: true, degraded: true };
		}
		boot.value.dispose();

		const evalResult = vm.evalCode(wrappedSource, "run-code-dryrun.js", { type: "global" });
		if (evalResult.error) {
			evalResult.error.dispose();
			if (firstViolation) {
				return { ok: false, tool: firstViolation.tool, error: firstViolation.error };
			}
			return { ok: true, degraded: true };
		}
		evalResult.value.dispose();

		for (let i = 0; i < 64; i++) {
			if (Date.now() > deadlineMs || firstViolation) break;
			const pending = runtime.executePendingJobs(32);
			if (pending.error) {
				pending.error.dispose();
				break;
			}
			if (pending.value === 0) break;
		}
		if (firstViolation) {
			return { ok: false, tool: firstViolation.tool, error: firstViolation.error };
		}
		return { ok: true };
	} catch {
		if (firstViolation) {
			return { ok: false, tool: firstViolation.tool, error: firstViolation.error };
		}
		return { ok: true, degraded: true };
	} finally {
		vm.dispose();
		runtime.dispose();
	}
}
