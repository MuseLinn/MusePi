/**
 * The agents rail ticks per row, at the rate that row needs.
 *
 * The panel used to carry one 1 Hz clock, so every row re-rendered once a second — and each
 * row re-ran `renderAvatar` — even when every agent was idle. Measured at 24 agents: 24 row
 * renders and 24 avatar calls per tick. The tick now lives in the row and picks its rate: a
 * live tool needs seconds (its elapsed label changes), the "3m ago" label needs a minute.
 *
 * Both halves are asserted, because either alone is a bug: no ticking at all would freeze a
 * running tool's elapsed time, and ticking everything is what this change removed.
 */
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { AgentSnapshot, SubagentProgressPayload } from "@musepi/pi-wire";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const { AgentsPanel } = await import("../../src/components/agents/AgentsPanel");

afterAll(() => {
	void GlobalRegistrator.unregister();
});

const agent = (id: string, over: Partial<AgentSnapshot> = {}): AgentSnapshot => ({
	id,
	displayName: id,
	kind: "sub",
	status: "idle",
	hasSessionFile: false,
	createdAt: 1,
	lastActivity: Date.now() - 60_000,
	...over,
});

const runningPayload = (id: string): SubagentProgressPayload => ({
	index: 0,
	agent: id,
	task: "work",
	progress: {
		index: 0,
		id,
		agent: id,
		status: "running",
		task: "work",
		currentTool: "grep",
		// A start time is what makes the row's elapsed label live.
		currentToolStartMs: Date.now() - 5_000,
		recentTools: [],
		recentOutput: [],
		toolCount: 1,
		requests: 1,
		tokens: 1,
		cost: 0,
		durationMs: 1_000,
	},
});

/** Let real time pass inside `act`, so effects and their timers flush like a real tick. */
async function advance(ms: number): Promise<void> {
	await act(async () => {
		await new Promise(resolve => setTimeout(resolve, ms));
	});
}

describe("agents rail clock granularity", () => {
	let root: Root | null = null;
	let container: HTMLDivElement | null = null;

	afterEach(async () => {
		if (root) await act(async () => root?.unmount());
		container?.remove();
		root = null;
		container = null;
	});

	const mount = async (
		agents: AgentSnapshot[],
		progress: Map<string, SubagentProgressPayload>,
		counts: Map<string, number>,
	) => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		const renderAvatar = (a: AgentSnapshot) => {
			counts.set(a.id, (counts.get(a.id) ?? 0) + 1);
			return null;
		};
		await act(async () => {
			root?.render(
				createElement(AgentsPanel, {
					agents,
					progress,
					lifecycle: new Map(),
					selectedId: null,
					renderAvatar,
					onSelect: () => {},
				}),
			);
		});
	};

	test("an idle row does not re-render on the second tick, a running one does", async () => {
		const counts = new Map<string, number>();
		await mount(
			[agent("idle"), agent("busy", { status: "running" })],
			new Map([["busy", runningPayload("busy")]]),
			counts,
		);
		// Both rows rendered once on mount.
		expect(counts.get("idle")).toBe(1);
		expect(counts.get("busy")).toBe(1);

		await advance(1_100);

		// The idle row's inputs did not change and its 60s label is not due: no work at all.
		expect(counts.get("idle")).toBe(1);
		// The running row's elapsed label moved, so it re-rendered on the second.
		expect(counts.get("busy")).toBeGreaterThan(1);
	});
});
