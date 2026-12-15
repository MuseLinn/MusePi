import { describe, expect, it } from "bun:test";
import { ComputerHolderRegistry, HOLDER_WAIT_MS } from "../../src/tools/computer/holder";
import type {
	ComputerSessionSnapshot,
	ComputerWorkerInbound,
	ComputerWorkerOutbound,
} from "../../src/tools/computer/protocol";
import { ComputerSupervisor, type ComputerWorkerHandle } from "../../src/tools/computer/supervisor";

/**
 * Cross-session computer holder (W337): one bot holds the desktop at a
 * time; contenders wait briefly then refuse by the holder's name; idle
 * holders expire after 60s of no activity; releases are token-scoped.
 */

describe("ComputerHolderRegistry", () => {
	it("acquires, touches, and releases; stale tokens are no-ops", async () => {
		let now = 1_000;
		const registry = new ComputerHolderRegistry(() => now);
		const lease = await registry.acquire({ botId: "b1", botName: "Hagen", level: "full" });
		expect(registry.current()).toMatchObject({ botId: "b1", botName: "Hagen", sinceTs: 1_000, level: "full" });
		expect(registry.touch(lease.token, "Code")).toBe(true);
		expect(registry.current()?.appName).toBe("Code");
		now += 1_000;
		lease.release();
		expect(registry.current()).toBeNull();
		// Stale second release + touch do nothing.
		expect(registry.touch(lease.token)).toBe(false);
	});

	it("a contender waits, then acquires after release; waiter row visible meanwhile", async () => {
		const registry = new ComputerHolderRegistry();
		const first = await registry.acquire({ botId: "b1", botName: "Hagen" });
		registry.touch(first.token, "Terminal");
		const waiting = registry.acquire({ botId: "b2", botName: "Marvin" }, { waitMs: 2_000 });
		await Bun.sleep(30);
		expect(registry.waiterFor("b2")).toMatchObject({ forBotId: "b1", forName: "Hagen", appName: "Terminal" });
		first.release();
		const second = await waiting;
		expect(registry.current()?.botId).toBe("b2");
		expect(registry.waiterFor("b2")).toBeNull();
		second.release();
	});

	it("a contender past the wait budget refuses naming the holder and app", async () => {
		const registry = new ComputerHolderRegistry();
		const first = await registry.acquire({ botId: "b1", botName: "Hagen" });
		registry.touch(first.token, "Terminal");
		await expect(registry.acquire({ botId: "b2" }, { waitMs: 40 })).rejects.toThrow("Hagen is operating Terminal");
		expect(registry.waiterFor("b2")).toBeNull();
		first.release();
	});

	it("same-bot re-acquire refreshes instead of queueing behind itself", async () => {
		const registry = new ComputerHolderRegistry();
		const first = await registry.acquire({ botId: "b1", botName: "Hagen" });
		const second = await registry.acquire({ botId: "b1" }, { waitMs: 10 });
		expect(registry.current()?.botId).toBe("b1");
		// The first lease's release is now stale and must not drop the holder.
		first.release();
		expect(registry.current()?.botId).toBe("b1");
		second.release();
		expect(registry.current()).toBeNull();
	});

	it("idle holders expire after 60s without activity", async () => {
		let now = 0;
		const registry = new ComputerHolderRegistry(() => now);
		const lease = await registry.acquire({ botId: "b1", botName: "Hagen" });
		now = 59_000;
		expect(registry.current()?.botId).toBe("b1");
		now = 61_000;
		expect(registry.current()).toBeNull();
		lease.release();
	});

	it("abort during the wait stops waiting", async () => {
		const registry = new ComputerHolderRegistry();
		const first = await registry.acquire({ botId: "b1" });
		const controller = new AbortController();
		const waiting = registry.acquire({ botId: "b2" }, { waitMs: 5_000, signal: controller.signal });
		await Bun.sleep(20);
		controller.abort();
		await expect(waiting).rejects.toThrow();
		expect(registry.waiterFor("b2")).toBeNull();
		first.release();
	});

	it("documents the production wait budget", () => {
		expect(HOLDER_WAIT_MS).toBe(5_000);
	});
});

class GatedWorker implements ComputerWorkerHandle {
	#handlers = new Set<(message: ComputerWorkerOutbound) => void>();
	readonly releases: Array<() => void> = [];
	send(message: ComputerWorkerInbound): void {
		if (message.type === "run") {
			this.releases.push(() =>
				this.#emit({
					type: "result",
					id: message.id,
					ok: true,
					payload: { displays: [], returnValue: "done", screenshots: [] },
				}),
			);
		} else if (message.type === "close") {
			queueMicrotask(() => this.#emit({ type: "closed" }));
		}
	}
	onMessage(handler: (message: ComputerWorkerOutbound) => void): () => void {
		this.#handlers.add(handler);
		queueMicrotask(() => this.#emit({ type: "ready" }));
		return () => this.#handlers.delete(handler);
	}
	onError(): () => void {
		return () => {};
	}
	async terminate(): Promise<void> {}
	#emit(message: ComputerWorkerOutbound): void {
		for (const handler of this.#handlers) handler(message);
	}
}

const SNAPSHOT: ComputerSessionSnapshot = {
	cwd: "/tmp",
	sessionId: "s",
	captureMaxWidth: 800,
	captureMaxHeight: 600,
	display: "all",
	readOnly: false,
	backgroundFallback: "takeover",
};

describe("ComputerSupervisor cross-session exclusion", () => {
	it("a second bot's run refuses by name while the first holds, then proceeds after release", async () => {
		const workerA = new GatedWorker();
		const workerB = new GatedWorker();
		const supA = new ComputerSupervisor({ cwd: "/tmp" } as never, () => workerA);
		const supB = new ComputerSupervisor({ cwd: "/tmp" } as never, () => workerB);
		const runA = supA.run("botA", 5_000, SNAPSHOT, undefined, undefined, undefined, {
			botId: "bot-a",
			botName: "Alpha",
		});
		await Bun.sleep(30);
		expect(workerA.releases).toHaveLength(1);

		// B aborts out of its holder wait quickly rather than waiting 5s.
		const controller = new AbortController();
		const runB = supB.run("botB", 5_000, SNAPSHOT, controller.signal, undefined, undefined, {
			botId: "bot-b",
			botName: "Beta",
		});
		await Bun.sleep(30);
		controller.abort();
		await expect(runB).rejects.toThrow();

		workerA.releases.shift()?.();
		await expect(runA).resolves.toMatchObject({ returnValue: "done" });

		// Holder free now: B's retry runs.
		const runB2 = supB.run("botB again", 5_000, SNAPSHOT, undefined, undefined, undefined, {
			botId: "bot-b",
			botName: "Beta",
		});
		await Bun.sleep(20);
		workerB.releases.shift()?.();
		await expect(runB2).resolves.toMatchObject({ returnValue: "done" });
		await Promise.all([supA.close(), supB.close()]);
	});
});
