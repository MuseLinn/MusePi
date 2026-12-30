import { describe, expect, test } from "bun:test";
import { ConnectorService } from "@musepi/pi-coding-agent/daemon/services/connector-service";
import type { MCPResourceEntry } from "@musepi/pi-coding-agent/mcp/manager";
import type { MCPCompletionParams } from "@musepi/pi-coding-agent/mcp/types";

const SAMPLE_RESOURCES: MCPResourceEntry[] = [
	{ serverName: "alpha", uri: "alpha://doc/1", name: "Alpha Doc" },
	{ serverName: "beta", uri: "beta://doc/2", name: "Beta Doc" },
];

describe("ConnectorService session allowlist isolation", () => {
	test("connectors.resources returns all entries when selection is null and filters when explicit", async () => {
		let selection: string[] | null = null;
		const service = new ConnectorService({
			connectorsSnapshot: () => ({ servers: [] }),
			connectorsSnapshotForCwd: async () => ({ servers: [] }),
			readSelection: () => selection,
			setSelection: async () => ({ ok: true, appliedToLive: true }),
			mcpResourcesSnapshot: async () => SAMPLE_RESOURCES,
		});

		const all = await service.resources({ sessionId: "s-1" });
		expect(all.resources.map(r => r.serverName)).toEqual(["alpha", "beta"]);

		selection = ["alpha"];
		const scoped = await service.resources({ sessionId: "s-1" });
		expect(scoped.resources.map(r => r.serverName)).toEqual(["alpha"]);

		selection = [];
		const empty = await service.resources({ sessionId: "s-1" });
		expect(empty.resources).toEqual([]);
	});

	test("connectors.complete blocks disallowed servers without invoking host mcpComplete", async () => {
		const forwarded: Array<{ serverName: string; params: MCPCompletionParams }> = [];
		const service = new ConnectorService({
			connectorsSnapshot: () => ({ servers: [] }),
			connectorsSnapshotForCwd: async () => ({ servers: [] }),
			readSelection: () => ["alpha"],
			setSelection: async () => ({ ok: true, appliedToLive: true }),
			mcpComplete: async (_sid, _cwd, serverName, params) => {
				forwarded.push({ serverName, params });
				return { completion: { values: ["v1"], total: 1, hasMore: false } };
			},
		});

		const blocked = await service.complete({
			sessionId: "s-1",
			serverName: "beta",
			ref: { type: "ref/resource", uri: "beta://doc/{id}" },
			argument: { name: "id", value: "2" },
		});
		expect(blocked).toEqual({ values: [] });
		expect(forwarded).toHaveLength(0);

		const allowed = await service.complete({
			sessionId: "s-1",
			serverName: "alpha",
			ref: { type: "ref/resource", uri: "alpha://doc/{id}" },
			argument: { name: "id", value: "1" },
		});
		expect(allowed).toEqual({ values: ["v1"], total: 1, hasMore: false });
		expect(forwarded).toHaveLength(1);
	});

	test("connectors.setSelected notifies onChanged after persisting selection", async () => {
		let changed = 0;
		const service = new ConnectorService({
			connectorsSnapshot: () => ({ servers: [] }),
			connectorsSnapshotForCwd: async () => ({ servers: [] }),
			readSelection: () => null,
			setSelection: async () => ({ ok: true, appliedToLive: true }),
			onChanged: () => {
				changed += 1;
			},
		});

		const res = await service.setSelected({ sessionId: "s-1", servers: ["alpha"] });
		expect(res).toEqual({ ok: true, appliedToLive: true });
		expect(changed).toBe(1);
	});
});
