import { describe, expect, test } from "bun:test";
import { migrateBotBetweenNodes } from "../src/lib/connection/bot-migrate";
import { NodeConnectionPool, type NodeRpcLike } from "../src/lib/connection/node-pool";
import type { ConnectionTarget } from "../src/lib/connection/targets";
import type { StreamEvent } from "../src/lib/rpc";

class FakeNodeRpc implements NodeRpcLike {
	readonly connectedUrl: string;
	onStatus: ((phase: "connecting" | "open" | "closed") => void) | null = null;
	closed = false;
	runCalls = 0;
	readonly calls: Array<{ method: string; params: unknown }> = [];
	readonly #listeners = new Set<(event: StreamEvent) => void>();
	readonly #handler: (method: string, params: unknown) => unknown;

	constructor(urls: readonly string[], handler: (method: string, params: unknown) => unknown = () => ({})) {
		this.connectedUrl = urls[0] ?? "ws://127.0.0.1:8300";
		this.#handler = handler;
	}

	async connect(): Promise<void> {
		this.onStatus?.("open");
	}

	run(): void {
		this.runCalls += 1;
	}

	close(): void {
		this.closed = true;
		this.onStatus?.("closed");
	}

	async request<T = unknown>(method: string, params?: unknown): Promise<T> {
		this.calls.push({ method, params });
		return this.#handler(method, params) as T;
	}

	addEventListener(handler: (event: StreamEvent) => void): () => void {
		this.#listeners.add(handler);
		return () => this.#listeners.delete(handler);
	}

	emit(event: StreamEvent): void {
		for (const listener of this.#listeners) listener(event);
	}
}

const LOCAL_NODE: ConnectionTarget = {
	id: "local",
	label: "This computer",
	url: "ws://127.0.0.1:8300",
	kind: "local",
};

const VPS_NODE: ConnectionTarget = {
	id: "vps-tokyo",
	label: "Tokyo VPS",
	url: "ws://192.168.1.50:8300",
	candidates: ["ws://100.88.12.3:8300"],
	token: "vps-tok",
	kind: "manual",
};

describe("NodeConnectionPool", () => {
	test("maintains concurrent connections and routes RPCs & events per node", async () => {
		const clients = new Map<string, FakeNodeRpc>();
		const pool = new NodeConnectionPool({
			clientFactory: urls => {
				const client = new FakeNodeRpc(urls, method => ({ from: urls[0], method }));
				clients.set(urls[0] ?? "", client);
				return client;
			},
		});

		pool.syncTargets([LOCAL_NODE, VPS_NODE]);
		const received: Array<{ nodeId: string; type: string }> = [];
		pool.onNodeEvent((nodeId, ev) => received.push({ nodeId, type: String((ev as { type?: string }).type ?? "") }));

		const [localRes, vpsRes] = await Promise.all([
			pool.request<{ from: string }>("local", "session.list", {}),
			pool.request<{ from: string }>("vps-tokyo", "session.list", {}),
		]);

		expect(localRes.from).toBe("ws://127.0.0.1:8300");
		expect(vpsRes.from).toContain("ws://192.168.1.50:8300");
		expect(pool.status("local")).toBe("open");
		expect(pool.status("vps-tokyo")).toBe("open");

		// Both nodes stay live simultaneously and tag events with their nodeId.
		const localClient = pool.getClient("local") as FakeNodeRpc;
		const vpsClient = pool.getClient("vps-tokyo") as FakeNodeRpc;
		expect(localClient.runCalls).toBe(1);
		expect(vpsClient.runCalls).toBe(1);
		localClient.emit({ type: "delta", text: "a" } as unknown as StreamEvent);
		vpsClient.emit({ type: "delta", text: "b" } as unknown as StreamEvent);
		expect(received).toEqual([
			{ nodeId: "local", type: "delta" },
			{ nodeId: "vps-tokyo", type: "delta" },
		]);

		// Pruning a removed target closes only that target's socket.
		pool.syncTargets([LOCAL_NODE]);
		expect(vpsClient.closed).toBe(true);
		expect(localClient.closed).toBe(false);
		pool.dispose();
	});
});

describe("migrateBotBetweenNodes", () => {
	test("exports portable bot, strips host paths, transfers persona/skills/avatar, and pauses source IM channels", async () => {
		const nodeCalls: Record<string, Array<{ method: string; params: unknown }>> = {
			local: [],
			"vps-tokyo": [],
		};

		const pool = new NodeConnectionPool({
			clientFactory: urls => {
				const isLocal = (urls[0] ?? "").includes("127.0.0.1");
				const key = isLocal ? "local" : "vps-tokyo";
				return new FakeNodeRpc(urls, (method, params) => {
					nodeCalls[key]?.push({ method, params });
					if (isLocal && method === "bot.exportPackage") {
						return {
							identity: {
								id: "xiaozi",
								name: "小紫",
								workspace: "D:\\Projects\\Secret",
								extraWorkspaces: ["D:\\Other"],
								model: "deepseek/v4",
							},
							persona: { identity: "我是小紫", soul: "温和简洁", user: "" },
							skills: [{ name: "daily-brief", instructions: "Summarize morning news." }],
							routines: [],
						};
					}
					if (isLocal && method === "bot.avatarRead") {
						return { dataUrl: "data:image/png;base64,AAAA" };
					}
					if (isLocal && method === "channels.list") {
						return [
							{ kind: "feishu", state: "connected", botId: "xiaozi" },
							{ kind: "telegram", state: "off", botId: "xiaozi" },
							{ kind: "discord", state: "connected", botId: "other-bot" },
						];
					}
					if (!isLocal && method === "bot.importSkills") {
						return { parked: ["daily-brief"], skipped: [] };
					}
					return { ok: true };
				});
			},
		});

		pool.syncTargets([LOCAL_NODE, VPS_NODE]);

		const result = await migrateBotBetweenNodes(pool, {
			botId: "xiaozi",
			sourceNodeId: "local",
			targetNodeId: "vps-tokyo",
		});

		expect(result.migratedSkills).toBe(1);
		expect(result.avatarTransferred).toBe(true);
		expect(result.pausedSourceChannels).toEqual(["feishu"]);
		expect(result.channelsNeedingCredentials).toEqual(["feishu", "telegram"]);

		// Target received portable identity without Windows workspace paths.
		const upsert = nodeCalls["vps-tokyo"]?.find(c => c.method === "bot.upsert");
		expect(upsert?.params).toEqual({ id: "xiaozi", name: "小紫", model: "deepseek/v4" });

		// Only non-empty persona files were written.
		const personaWrites = nodeCalls["vps-tokyo"]?.filter(c => c.method === "bot.personaWrite") ?? [];
		expect(personaWrites.map(c => (c.params as { part: string }).part)).toEqual(["identity", "soul"]);

		// Source paused only the active channel owned by this bot, leaving other-bot's discord untouched.
		const sourceStops = nodeCalls.local?.filter(c => c.method === "channels.stop") ?? [];
		expect(sourceStops.map(c => (c.params as { kind: string }).kind)).toEqual(["feishu"]);

		pool.dispose();
	});
});
