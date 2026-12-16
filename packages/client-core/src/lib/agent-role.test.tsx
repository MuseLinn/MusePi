import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, it, spyOn } from "bun:test";
import type { RpcClient } from "@musepi/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { seedAgentRole, useAgentRole } from "./agent-role";

afterAll(() => {
	void GlobalRegistrator.unregister();
});

let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(() => {
	act(() => root?.unmount());
	host?.remove();
	root = null;
	host = null;
	nowSpy?.mockRestore();
	nowSpy = null;
});

let nowSpy: ReturnType<typeof spyOn> | null = null;
let nowMs = 1_700_000_000_000;
function mockNow(start: number): void {
	nowMs = start;
	nowSpy = spyOn(Date, "now").mockImplementation(() => nowMs);
}

function Probe({ sessionId, rpc }: { sessionId: string; rpc: RpcClient }) {
	const role = useAgentRole(rpc, sessionId);
	return (
		<div
			data-role={role.id}
			data-owner={role.ownerId ?? ""}
			data-dm={role.dm === true ? "1" : "0"}
			data-session={sessionId}
		/>
	);
}

function renderProbe(sessionId: string, rpc: RpcClient): HTMLDivElement {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	act(() => root?.render(<Probe sessionId={sessionId} rpc={rpc} />));
	return host;
}

describe("resolved role cache across seed expiry (#W407)", () => {
	it("a session whose row landed keeps its lane on revisit after the seed expires", async () => {
		mockNow(1_700_000_000_000);
		seedAgentRole("sess-bot", { id: "bot", name: "Kimi", ownerId: "kimi" });
		let releaseRow: (rows: unknown) => void = () => {};
		const rowGate = new Promise<unknown>(resolve => {
			releaseRow = resolve;
		});
		const rpc = {
			request: (method: string, params?: Record<string, unknown>) => {
				if (method !== "session.list") return Promise.resolve({});
				// The gated first read is only the bot session's; the workbench
				// session answers immediately with its own coder row.
				if (params?.sessionId === "sess-wb") return Promise.resolve([{ agentRole: { id: "coder" } }]);
				return rowGate;
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;
		const div = renderProbe("sess-bot", rpc);
		// Seeded first frame: bot lane synchronously.
		expect(div.querySelector("[data-role]")?.getAttribute("data-role")).toBe("bot");
		// Row lands with the authoritative role.
		await act(async () => {
			releaseRow([{ agentRole: { id: "bot", name: "Kimi", ownerId: "kimi" } }]);
			await Promise.resolve();
		});
		expect(div.querySelector("[data-role]")?.getAttribute("data-role")).toBe("bot");
		// Switch away to a workbench session.
		await act(async () => root?.render(<Probe sessionId="sess-wb" rpc={rpc} />));
		expect(div.querySelector("[data-role]")?.getAttribute("data-role")).toBe("coder");
		// Revisit after the seed's 30s TTL has lapsed, row read now gated
		// again (slow daemon): the lane must NOT fall back to coder.
		nowMs += 31_000;
		let releaseRow2: (rows: unknown) => void = () => {};
		const rowGate2 = new Promise<unknown>(resolve => {
			releaseRow2 = resolve;
		});
		const slowRpc = {
			request: (method: string) => (method === "session.list" ? rowGate2 : Promise.resolve({})),
			addEventListener: () => () => {},
		} as unknown as RpcClient;
		await act(async () => root?.render(<Probe sessionId="sess-bot" rpc={slowRpc} />));
		expect(div.querySelector("[data-role]")?.getAttribute("data-role")).toBe("bot");
		expect(div.querySelector("[data-role]")?.getAttribute("data-owner")).toBe("kimi");
		// And the row still wins when it lands.
		await act(async () => {
			releaseRow2([{ agentRole: { id: "bot", name: "Kimi Renamed", ownerId: "kimi" } }]);
			await Promise.resolve();
		});
		expect(div.querySelector("[data-role]")?.getAttribute("data-role")).toBe("bot");
	});
});

describe("dm flag on resolved group roles (W447)", () => {
	it("keeps the daemon's dm flag from the session row", async () => {
		const rpc = {
			request: (method: string) =>
				method === "session.list"
					? Promise.resolve([{ agentRole: { id: "group", name: "我 ↔ Leo", ownerId: "dm-hagen-leo", dm: true } }])
					: Promise.resolve({}),
			addEventListener: () => () => {},
		} as unknown as RpcClient;
		const div = renderProbe("sess-dm", rpc);
		await act(async () => {
			await Promise.resolve();
		});
		expect(div.querySelector("[data-role]")?.getAttribute("data-role")).toBe("group");
		expect(div.querySelector("[data-owner]")?.getAttribute("data-owner")).toBe("dm-hagen-leo");
		expect(div.querySelector("[data-role]")?.getAttribute("data-dm")).toBe("1");

		const plain = {
			request: (method: string) =>
				method === "session.list"
					? Promise.resolve([{ agentRole: { id: "group", name: "设计组", ownerId: "design" } }])
					: Promise.resolve({}),
			addEventListener: () => () => {},
		} as unknown as RpcClient;
		await act(async () => root?.render(<Probe sessionId="sess-group" rpc={plain} />));
		await act(async () => {
			await Promise.resolve();
		});
		expect(div.querySelector("[data-role]")?.getAttribute("data-dm")).toBe("0");
	});
});
