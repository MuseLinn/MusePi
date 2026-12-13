/**
 * `ctx.session` — the per-session registration scope.
 *
 * dsh gives every agent a scoped context, so a listener wired when the agent is
 * created dies with it. MusePi's equivalent is the session: the runner opens
 * the scope before `session_start` and closes it at teardown. Without this, a
 * plugin that registers listeners in `session_start` either leaks them across
 * sessions or has to track every disposer itself.
 *
 * The probe is a native plugin (`export function apply(ctx)`), which is the only
 * plugin shape MusePi has; `ctx.session.on` is the service spelling.
 */

import { beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { ExtensionRuntime } from "@musepi/pi-coding-agent/extensibility/extensions/loader";
import {
	ExtensionRunner,
	emitSessionShutdownEvent,
	emitSessionStartEvent,
} from "@musepi/pi-coding-agent/extensibility/extensions/runner";
import type { Extension } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import { disposePluginPrimitives } from "@musepi/pi-coding-agent/extensibility/plugins/runtime/cordis-primitives";
import { loadSessionPlugins } from "@musepi/pi-coding-agent/extensibility/plugins/runtime/session-loader";
import { SessionManager } from "@musepi/pi-coding-agent/session/session-manager";
import { TempDir } from "@musepi/pi-utils";
import { EventBus } from "../src/utils/event-bus";

describe("ctx.session", () => {
	let tempDir: TempDir;
	let extensionsDir: string;
	let sequence = 0;

	beforeEach(() => {
		tempDir = TempDir.createSync("@pi-session-scope-case-");
		extensionsDir = path.join(tempDir.path(), "extensions");
		fs.mkdirSync(extensionsDir, { recursive: true });
	});

	/** A native plugin package whose `apply` body is the test's own code. */
	function writePlugin(body: string): string {
		const entry = path.join(extensionsDir, `session-scope-${sequence++}.ts`);
		fs.writeFileSync(
			entry,
			`export const name = "session-scope-${sequence}";
export const inject = ["session"] as const;

export function apply(ctx) {
${body}
}
`,
		);
		return entry;
	}

	const makeRunner = async (
		body: string,
	): Promise<{ runner: ExtensionRunner; extension: Extension; runtime: ExtensionRuntime }> => {
		const runtime = new ExtensionRuntime();
		const result = await loadSessionPlugins([writePlugin(body)], tempDir.path(), new EventBus(), { runtime });
		expect(result.errors).toEqual([]);
		const extension = result.extensions[0];
		expect(extension).toBeDefined();
		// No model lookups in this file; the null registry keeps the fixture free
		// of a sqlite auth store (and its Windows file-lock flakes).
		const runner = new ExtensionRunner(
			[extension!],
			runtime,
			tempDir.path(),
			SessionManager.inMemory(),
			null as never,
		);
		return { runner, extension: extension!, runtime };
	};

	it("refuses a session listener outside a session", async () => {
		const probe = { error: "" };
		(globalThis as { __scopeProbe?: typeof probe }).__scopeProbe = probe;
		const { runner } = await makeRunner(`
	try {
		ctx.session.on("agent_end", () => {});
	} catch (caught) {
		globalThis.__scopeProbe.error = caught instanceof Error ? caught.message : String(caught);
	}
`);
		expect(probe.error).toContain("inside a session");
		expect(runner.hasHandlers("agent_end")).toBe(false);
		tempDir.removeSync();
	});

	it("keeps a listener for the session it was wired in and drops it at teardown", async () => {
		const probe = { calls: 0 };
		(globalThis as { __scopeProbe?: typeof probe }).__scopeProbe = probe;
		const { runner } = await makeRunner(`
	ctx.on("session_start", () => {
		ctx.session.on("agent_end", () => {
			globalThis.__scopeProbe.calls += 1;
		});
	});
`);

		await emitSessionStartEvent(runner);
		await runner.emit({ type: "agent_end", messages: [] });
		expect(probe.calls).toBe(1);

		await emitSessionShutdownEvent(runner);
		await runner.emit({ type: "agent_end", messages: [] });
		expect(probe.calls).toBe(1);
		tempDir.removeSync();
	});

	it("re-registers instead of stacking when session_start is replayed", async () => {
		const probe = { calls: 0 };
		(globalThis as { __scopeProbe?: typeof probe }).__scopeProbe = probe;
		const { runner } = await makeRunner(`
	ctx.on("session_start", () => {
		ctx.session.on("agent_end", () => {
			globalThis.__scopeProbe.calls += 1;
		});
	});
`);

		await emitSessionStartEvent(runner);
		// `refreshSessionStart` after a plugin reload replays the event on the
		// same runner; the previous scope must not keep its listener.
		await emitSessionStartEvent(runner);
		await runner.emit({ type: "agent_end", messages: [] });

		expect(probe.calls).toBe(1);
		tempDir.removeSync();
	});

	it("stops counting handlers once the session ends", async () => {
		const { runner } = await makeRunner(`
	ctx.on("session_start", () => {
		ctx.session.on("agent_end", () => {});
	});
`);

		await emitSessionStartEvent(runner);
		expect(runner.hasHandlers("agent_end")).toBe(true);

		await emitSessionShutdownEvent(runner);
		expect(runner.hasHandlers("agent_end")).toBe(false);
		tempDir.removeSync();
	});

	it("lets the listener be removed early, and a second dispose is a no-op", async () => {
		const probe: { calls: number; removeEarly?: () => void } = { calls: 0 };
		(globalThis as { __scopeProbe?: typeof probe }).__scopeProbe = probe;
		const { runner, extension } = await makeRunner(`
	ctx.on("session_start", () => {
		globalThis.__scopeProbe.removeEarly = ctx.session.on("agent_end", () => {
			globalThis.__scopeProbe.calls += 1;
		});
	});
`);

		await emitSessionStartEvent(runner);
		probe.removeEarly?.();
		await runner.emit({ type: "agent_end", messages: [] });
		expect(probe.calls).toBe(0);

		// Session close and extension unload both reach the same disposer; a
		// second pass must not decrement the listener count below zero.
		await emitSessionShutdownEvent(runner);
		await disposePluginPrimitives(extension);
		expect(runner.hasHandlers("agent_end")).toBe(false);
		tempDir.removeSync();
	});

	it("routes each session's events only to that session's listeners on a shared runtime", async () => {
		// The carrier is what makes shared instances safe: two sessions on one
		// bus each register an untagged `session_start` handler, and each
		// dispatch of `agent_end` must reach only the dispatching session.
		const probe = { calls: 0 };
		(globalThis as { __scopeProbe?: typeof probe }).__scopeProbe = probe;
		const { runtime, extension } = await makeRunner(`
	ctx.on("session_start", () => {
		ctx.session.on("agent_end", () => {
			globalThis.__scopeProbe.calls += 1;
		});
	});
`);
		const runnerA = new ExtensionRunner(
			[extension],
			runtime,
			tempDir.path(),
			SessionManager.inMemory(),
			null as never,
		);
		const runnerB = new ExtensionRunner(
			[extension],
			runtime,
			tempDir.path(),
			SessionManager.inMemory(),
			null as never,
		);

		await emitSessionStartEvent(runnerA);
		await emitSessionStartEvent(runnerB);

		await runnerA.emit({ type: "agent_end", messages: [] });
		expect(probe.calls).toBe(1);
		await runnerB.emit({ type: "agent_end", messages: [] });
		expect(probe.calls).toBe(2);

		await emitSessionShutdownEvent(runnerA);
		await runnerA.emit({ type: "agent_end", messages: [] });
		expect(probe.calls).toBe(2);
		await emitSessionShutdownEvent(runnerB);
		expect(runnerA.hasHandlers("agent_end")).toBe(false);
		tempDir.removeSync();
	});

	it("ties an effect to the scope it was registered in", async () => {
		// dsh semantics: register where you are. `apply` owns the instance;
		// a `session_start` handler owns the session.
		const order: string[] = [];
		(globalThis as { __scopeProbe?: { order: string[] } }).__scopeProbe = { order };
		const { runner, extension } = await makeRunner(`
	ctx.effect(() => () => {
		globalThis.__scopeProbe.order.push("instance");
	});
	ctx.on("session_start", () => {
		ctx.effect(() => () => {
			globalThis.__scopeProbe.order.push("session");
		});
	});
`);

		await emitSessionStartEvent(runner);
		await emitSessionShutdownEvent(runner);
		expect(order).toEqual(["session"]);

		await disposePluginPrimitives(extension);
		expect(order).toEqual(["session", "instance"]);
		tempDir.removeSync();
	});

	it("owns instance listeners with the extension's own fiber", async () => {
		// dsh's plugin instance is a fiber; the fiber owns its registrations, so
		// unload is one dispose.
		const probe = { calls: 0 };
		(globalThis as { __scopeProbe?: typeof probe }).__scopeProbe = probe;
		const { runner, extension } = await makeRunner(`
	ctx.on("agent_end", () => {
		globalThis.__scopeProbe.calls += 1;
	});
`);

		expect(extension.fiber).toBeDefined();
		await runner.emit({ type: "agent_end", messages: [] });
		expect(probe.calls).toBe(1);

		await disposePluginPrimitives(extension);
		expect(runner.hasHandlers("agent_end")).toBe(false);
		await runner.emit({ type: "agent_end", messages: [] });
		expect(probe.calls).toBe(1);
		tempDir.removeSync();
	});
});
