import { describe, expect, it } from "bun:test";
import { Context } from "@deepseek-ai/cordis";
import {
	PRESET_SCOPE_TAG,
	RUNTIME_SCOPE_TAG,
	SESSION_SCOPE_TAG,
	sessionCarrier,
	tagRuntimeScope,
} from "./session-dispatch";

/**
 * The carrier is what keeps two runtimes apart once they share one root.
 *
 * While each runtime owns its bus this is dormant — nothing else can be reached.
 * The moment two runtimes hang under one root, Cordis keeps one event registry,
 * so a dispatch from one would reach the other's listeners unless the carrier
 * can tell them apart. This reads the predicate Cordis calls per listener
 * (`carrier[Context.filter]`), which is the contract the root split relies on;
 * end-to-end delivery is covered by the runner suite.
 */
type Filter = (listenerContext: unknown) => boolean;

function filterOf(carrier: object): Filter {
	return (carrier as Record<symbol, Filter>)[Context.filter];
}

const sessionA = {};
const sessionB = {};
const preset1 = {};
const preset2 = {};
const runtimeA = {};
const runtimeB = {};

const untagged = {};
const otherRuntime = { [RUNTIME_SCOPE_TAG]: runtimeB };
const sameRuntime = { [RUNTIME_SCOPE_TAG]: runtimeA };
const otherSession = { [RUNTIME_SCOPE_TAG]: runtimeA, [SESSION_SCOPE_TAG]: sessionB };
const sameSession = { [RUNTIME_SCOPE_TAG]: runtimeA, [SESSION_SCOPE_TAG]: sessionA };
const samePreset = { [RUNTIME_SCOPE_TAG]: runtimeA, [PRESET_SCOPE_TAG]: preset1 };

describe("runtime scope filtering", () => {
	it("drops a listener another runtime registered", () => {
		const accept = filterOf(sessionCarrier(sessionA, undefined, runtimeA));
		expect(accept(otherRuntime)).toBe(false);
		expect(accept(sameRuntime)).toBe(true);
	});

	it("keeps an untagged host listener global", () => {
		// A host-level listener registered on the root is nobody's instance, which is
		// the dsh semantics instance-scope plugins rely on.
		const accept = filterOf(sessionCarrier(sessionA, undefined, runtimeA));
		expect(accept(untagged)).toBe(true);
	});

	it("keeps session filtering inside one runtime", () => {
		const accept = filterOf(sessionCarrier(sessionA, undefined, runtimeA));
		expect(accept(sameSession)).toBe(true);
		expect(accept(otherSession)).toBe(false);
	});

	it("accepts a preset listener of the same runtime when the preset matches", () => {
		expect(filterOf(sessionCarrier(sessionA, preset1, runtimeA))(samePreset)).toBe(true);
		expect(filterOf(sessionCarrier(sessionA, preset2, runtimeA))(samePreset)).toBe(false);
	});

	it("does not filter by runtime when the dispatch carries no key", () => {
		// Every dispatch without a session key keeps its previous behavior: the coarse
		// filter must not drop a runtime-tagged listener as a side effect.
		const accept = filterOf(sessionCarrier(sessionA));
		expect(accept(otherRuntime)).toBe(true);
		expect(accept(sameSession)).toBe(true);
	});
});

describe("runtime scope tag", () => {
	it("tags the derived context, not the one it came from", () => {
		const parent = new Context();
		const key = {};
		const tagged = tagRuntimeScope(parent.extend() as Context, key);
		expect((tagged as unknown as Record<symbol, unknown>)[RUNTIME_SCOPE_TAG]).toBe(key);
		expect((parent as unknown as Record<symbol, unknown>)[RUNTIME_SCOPE_TAG]).toBeUndefined();
	});
});
