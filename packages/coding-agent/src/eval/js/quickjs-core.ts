/**
 * L0 QuickJS-ng WASM module singleton and pure value marshalers.
 *
 * Intentionally has zero dependencies on `tools/`, `session/`, or `eval/js/tool-bridge`
 * so any runtime layer (`run_code`, Dynamic Workflows, etc.) can embed an isolated
 * QuickJS-ng WASM isolate without introducing circular imports.
 */
import releaseSyncVariant from "@jitl/quickjs-ng-wasmfile-release-sync";
import {
	newQuickJSWASMModuleFromVariant,
	type QuickJSContext,
	type QuickJSHandle,
	type QuickJSWASMModule,
} from "quickjs-emscripten-core";

const MAX_MARSHAL_DEPTH = 32;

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
