import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { AgentSnapshot, SubagentLifecyclePayload, SubagentProgressPayload } from "@musepi/pi-wire";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const { setLocale } = await import("../src/i18n/index.js");
const { AgentsPanel } = await import("../src/components/agents/AgentsPanel");
const { buildSwarmGraph } = await import("../src/components/agents/rail-tree");
const {
	classifyAgentPhase,
	deriveSwarmBoard,
	deriveSwarmSummary,
	deriveSwarmThreads,
	isAgentStalled,
	tokenizeBoardText,
} = await import("../src/components/agents/status");

type SwarmBoardMessage = import("../src/components/agents/status").SwarmBoardMessage;
type SwarmThread = import("../src/components/agents/status").SwarmThread;

afterAll(() => {
	void GlobalRegistrator.unregister();
});

const NOW = 1_750_000_000_000;

function makeAgent(id: string, over: Partial<AgentSnapshot> = {}): AgentSnapshot {
	return {
		id,
		displayName: id,
		kind: "sub",
		status: "idle",
		hasSessionFile: true,
		createdAt: NOW - 60_000,
		lastActivity: NOW - 5_000,
		...over,
	};
}

function makeProgress(
	id: string,
	over: Partial<SubagentProgressPayload["progress"]> = {},
	payloadOver: Partial<SubagentProgressPayload> = {},
): SubagentProgressPayload {
	return {
		index: 0,
		agent: id,
		task: "task",
		...payloadOver,
		progress: {
			index: 0,
			id,
			agent: id,
			status: "running",
			task: "task",
			recentTools: [],
			recentOutput: [],
			toolCount: 2,
			requests: 2,
			tokens: 1200,
			cost: 0.04,
			durationMs: 3200,
			...over,
		},
	};
}

function click(el: Element): void {
	act(() => {
		el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
	});
}

function fireInput(input: HTMLInputElement, value: string): void {
	const propsKey = Object.keys(input).find(k => k.startsWith("__reactProps$"));
	const props = propsKey
		? (input as unknown as Record<string, { onChange?: (event: unknown) => void }>)[propsKey]
		: undefined;
	if (!props?.onChange) throw new Error("input has no React onChange handler");
	act(() => {
		input.value = value;
		props.onChange?.({ target: input, currentTarget: input });
	});
}

describe("Swarm Hub pure derivation & graph projection", () => {
	test("classifies working, reviewing, waiting, done, and error phases + detects stalled agents", () => {
		const worker = makeAgent("w1", { agentName: "builder", status: "running", lastActivity: NOW - 3_000 });
		const reviewer = makeAgent("r1", { agentName: "verifier", status: "running", lastActivity: NOW - 2_000 });
		const waiter = makeAgent("p1", { agentName: "ops", status: "running" });
		const failed = makeAgent("f1", { agentName: "lint", status: "aborted" });
		const done = makeAgent("d1", { agentName: "docs", status: "idle" });
		const stalled = makeAgent("s1", { agentName: "scout", status: "running", lastActivity: NOW - 300_000 });

		const progress = new Map<string, SubagentProgressPayload>([
			["w1", makeProgress("w1", { currentTool: "edit", currentToolStartMs: NOW - 1500 })],
			["p1", makeProgress("p1", { awaitingApproval: true })],
		]);
		const lifecycle = new Map<string, SubagentLifecyclePayload>([
			["d1", { id: "d1", agent: "docs", status: "completed", index: 0 }],
		]);

		expect(classifyAgentPhase(worker, progress.get("w1"), undefined)).toBe("working");
		expect(classifyAgentPhase(reviewer, undefined, undefined)).toBe("reviewing");
		expect(classifyAgentPhase(waiter, progress.get("p1"), undefined)).toBe("waiting");
		expect(classifyAgentPhase(failed, undefined, undefined)).toBe("error");
		expect(classifyAgentPhase(done, undefined, lifecycle.get("d1"))).toBe("done");

		expect(isAgentStalled(stalled, undefined, NOW)).toBe(true);
		expect(isAgentStalled(worker, progress.get("w1"), NOW)).toBe(false);
		expect(isAgentStalled(waiter, progress.get("p1"), NOW)).toBe(false);

		const summary = deriveSwarmSummary(
			[worker, reviewer, waiter, failed, done, stalled],
			progress,
			lifecycle,
			undefined,
			NOW,
		);
		expect(summary.total).toBe(6);
		expect(summary.completed).toBe(1);
		expect(summary.working).toBe(2);
		expect(summary.reviewing).toBe(1);
		expect(summary.waiting).toBe(1);
		expect(summary.errored).toBe(1);
		expect(summary.stalled).toBe(1);
		expect(summary.liveState).toBe("attention");
		expect(summary.attentionAgents.map(a => a.id).sort()).toEqual(["f1", "p1", "s1"]);
	});

	test("tokenizes @member, @all, and #seq citations without misparsing email addresses", () => {
		const tokens = tokenizeBoardText("@all check #3 and ask @verifier (not dev@example.com) about #12.");
		expect(tokens.filter(tok => tok.kind === "mention")).toEqual([
			{ kind: "mention", handle: "all", isAll: true },
			{ kind: "mention", handle: "verifier", isAll: false },
		]);
		expect(tokens.filter(tok => tok.kind === "citation")).toEqual([
			{ kind: "citation", seq: 3, raw: "#3" },
			{ kind: "citation", seq: 12, raw: "#12" },
		]);
	});

	test("derives board messages and builds replayable weighted collaboration graph", () => {
		const coord = makeAgent("coord", {
			kind: "main",
			displayName: "Coordinator",
			agentName: "coordinator",
			status: "running",
		});
		const alpha = makeAgent("a1", {
			parentId: "coord",
			displayName: "UI Stream",
			agentName: "swarm-hub",
			status: "running",
			createdAt: NOW - 50_000,
			lastActivity: NOW - 10_000,
		});
		const beta = makeAgent("b1", {
			parentId: "coord",
			displayName: "Audit Stream",
			agentName: "verifier",
			status: "idle",
			createdAt: NOW - 40_000,
			lastActivity: NOW - 5_000,
		});
		const progress = new Map<string, SubagentProgressPayload>([
			[
				"a1",
				makeProgress(
					"a1",
					{
						description: "Build 4-tab hub",
						currentTool: "edit",
						currentToolArgs: "AgentsPanel.tsx",
						recentTools: [{ tool: "read", args: "agents.css", endMs: NOW - 30_000 }],
					},
					{ assignment: "Implement Swarm Hub" },
				),
			],
		]);
		const lifecycle = new Map<string, SubagentLifecyclePayload>([
			["b1", { id: "b1", agent: "verifier", status: "completed", index: 1 }],
		]);

		const derived = deriveSwarmBoard([coord, alpha, beta], progress, lifecycle);
		expect(derived.length).toBeGreaterThanOrEqual(4);
		expect(derived[0]?.seq).toBe(1);
		expect(derived.some(m => m.text.includes("@swarm-hub"))).toBe(true);
		expect(derived.some(m => m.kind === "done" && m.text.includes("@coordinator"))).toBe(true);

		const threads = deriveSwarmThreads([coord, alpha, beta], progress, lifecycle, NOW);
		expect(threads.some(th => th.status === "active")).toBe(true);
		expect(threads.some(th => th.status === "completed")).toBe(true);

		const explicitBoard: SwarmBoardMessage[] = [
			{ seq: 1, agent: "coord", text: "@swarm-hub build overview" },
			{ seq: 2, agent: "a1", text: "@verifier ready for audit (#1)" },
			{ seq: 3, agent: "b1", text: "@swarm-hub looks solid (#2)" },
			{ seq: 4, agent: "a1", text: "@verifier follow-up check (#3)" },
		];

		const step1 = buildSwarmGraph({
			agents: [coord, alpha, beta],
			progress,
			lifecycle,
			messages: explicitBoard,
			replayStep: 1,
		});
		expect(step1.activeStepMessage?.seq).toBe(1);
		const step1Mentions = step1.edges.filter(e => e.kind === "mention");
		expect(step1Mentions.length).toBe(1);
		expect(step1Mentions[0]?.from).toBe("coord");
		expect(step1Mentions[0]?.to).toBe("a1");
		expect(step1Mentions[0]?.activeAtStep).toBe(true);

		const full = buildSwarmGraph({
			agents: [coord, alpha, beta],
			progress,
			lifecycle,
			messages: explicitBoard,
			replayStep: 4,
		});
		const aToB = full.edges.find(e => e.kind === "mention" && e.from === "a1" && e.to === "b1");
		expect(aToB?.weight).toBe(2);
		expect(aToB?.activeAtStep).toBe(true);
	});
});

describe("AgentsPanel 4-Tab Swarm Collaboration Hub UI", () => {
	let root: Root | null = null;
	let container: HTMLDivElement | null = null;

	afterEach(async () => {
		if (root) await act(async () => root?.unmount());
		container?.remove();
		root = null;
		container = null;
		setLocale("en-US");
	});

	function mountHub(props: Parameters<typeof AgentsPanel>[0]) {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		act(() => {
			root?.render(createElement(AgentsPanel, props));
		});
		return container;
	}

	test("switches cleanly across Overview, Board, Members, and Graph via clicks and keyboard", () => {
		setLocale("en-US");
		const coord = makeAgent("coord", {
			kind: "main",
			displayName: "Coordinator",
			agentName: "coordinator",
			status: "running",
		});
		const worker = makeAgent("w1", {
			parentId: "coord",
			displayName: "Swarm Hub Worker",
			agentName: "swarm-hub",
			status: "running",
		});

		const host = mountHub({
			agents: [coord, worker],
			progress: new Map([["w1", makeProgress("w1", { currentTool: "read", currentToolArgs: "AgentsPanel.tsx" })]]),
			lifecycle: new Map(),
			selectedId: null,
			onSelect: () => {},
		});

		const tabs = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
		expect(tabs.length).toBe(4);
		expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
		expect(host.querySelector(".ag-ov") === null).toBe(false);

		// Keyboard ArrowRight moves from Overview -> Board.
		act(() => {
			tabs[0]?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
		});
		expect(tabs[1]?.getAttribute("aria-selected")).toBe("true");
		expect(host.querySelector(".ag-board") === null).toBe(false);

		// Click Members -> renders lineage tree with indentation branches.
		click(tabs[2]!);
		expect(tabs[2]?.getAttribute("aria-selected")).toBe("true");
		expect(host.querySelector(".ag-members-list") === null).toBe(false);
		expect(host.querySelectorAll(".ag-row-indent").length).toBe(1);

		// Click Graph -> renders SVG nodes & edges.
		click(tabs[3]!);
		expect(tabs[3]?.getAttribute("aria-selected")).toBe("true");
		expect(host.querySelector("svg.ag-graph-svg") === null).toBe(false);
		expect(host.querySelectorAll(".ag-graph-node").length).toBe(2);
	});

	test("Overview derives progress, attention banner, collapsible Threads, and interactive Team Roster", () => {
		setLocale("en-US");
		const selected: (string | null)[] = [];
		const worker = makeAgent("w1", {
			displayName: "Build Tabs",
			agentName: "builder",
			status: "running",
			lastActivity: Date.now() - 2_000,
		});
		const reviewer = makeAgent("r1", {
			displayName: "Verify Diff",
			agentName: "verifier",
			status: "running",
			lastActivity: Date.now() - 1_000,
		});
		const failed = makeAgent("e1", {
			displayName: "Broken Runner",
			agentName: "runner",
			status: "aborted",
		});
		const done = makeAgent("d1", {
			displayName: "Locale Sync",
			agentName: "i18n",
			status: "idle",
		});

		const host = mountHub({
			agents: [worker, reviewer, failed, done],
			progress: new Map([
				["w1", makeProgress("w1", { currentTool: "edit", currentToolArgs: "agents.css" })],
				["r1", makeProgress("r1", { lastIntent: "Auditing motion tokens" })],
			]),
			lifecycle: new Map([["d1", { id: "d1", agent: "i18n", status: "completed", index: 3 }]]),
			selectedId: null,
			swarmGoal: { title: "Wave-5 Collaboration Hub", subtitle: "4 streams active" },
			onSelect: id => selected.push(id),
		});

		// Header renders goal title and attention badge (because e1 is aborted).
		expect(host.textContent).toContain("Wave-5 Collaboration Hub");
		expect(host.querySelector('[role="alert"]') === null).toBe(false);
		expect(host.textContent).toContain("Broken Runner");

		// Progress summary shows 1 / 4 tasks completed.
		expect(host.textContent).toContain("1 / 4 tasks completed");
		expect(host.textContent).toContain("1 reviewing");

		// Collapsible thread toggles cleanly.
		const threadToggle = host.querySelector<HTMLButtonElement>(".ag-thread-head");
		expect(threadToggle?.getAttribute("aria-expanded")).toBe("true");
		click(threadToggle!);
		expect(threadToggle?.getAttribute("aria-expanded")).toBe("false");
		click(threadToggle!);
		expect(threadToggle?.getAttribute("aria-expanded")).toBe("true");

		// Team roster: All + 4 agents = 5 tiles.
		const rosterTiles = [...host.querySelectorAll<HTMLButtonElement>(".ag-roster-tile")];
		expect(rosterTiles.length).toBe(5);

		// First click on a member filters Overview & shows focus bar; second click inspects (calls onSelect).
		const builderTile = rosterTiles.find(tile => tile.textContent?.includes("@builder"));
		expect(builderTile === undefined).toBe(false);
		click(builderTile!);
		expect(host.querySelector(".ag-roster-focus") === null).toBe(false);
		expect(host.querySelector(".ag-roster-focus")?.textContent).toContain("Build Tabs");
		expect(selected.length).toBe(0);

		click(builderTile!);
		expect(selected).toEqual(["w1"]);

		// Clicking All clears the focus filter.
		click(rosterTiles[0]!);
		expect(host.querySelector(".ag-roster-focus") === null).toBe(true);
	});

	test("Board renders #seq citations, filters by member/search, and jumps + flashes cited post even across active filters", () => {
		setLocale("en-US");
		const board: SwarmBoardMessage[] = [
			{ seq: 1, agent: "coordinator", text: "@all Kick off Wave-5 Hub build." },
			{ seq: 2, agent: "swarm-hub", text: "@verifier Hub ready, see #1 for scope.", kind: "done" },
			{ seq: 3, agent: "verifier", text: "@swarm-hub Verified #2 and #1 cleanly.", kind: "review" },
		];

		const host = mountHub({
			agents: [makeAgent("swarm-hub", { displayName: "swarm-hub", agentName: "swarm-hub", status: "running" })],
			progress: new Map(),
			lifecycle: new Map(),
			selectedId: null,
			swarmBoard: board,
			defaultTab: "board",
			onSelect: () => {},
		});

		expect(host.querySelectorAll(".ag-board-post").length).toBe(3);
		expect(host.querySelectorAll(".ag-mention--all").length).toBe(1);

		// Search filters to post #3 only.
		const search = host.querySelector<HTMLInputElement>('input[type="search"]');
		expect(search === null).toBe(false);
		fireInput(search!, "Verified");
		expect(host.querySelectorAll(".ag-board-post").length).toBe(1);

		// Clicking citation #1 inside post #3 clears the hiding filter and flashes post #1.
		const citeBtn = [...host.querySelectorAll<HTMLButtonElement>(".ag-cite")].find(btn => btn.textContent === "#1");
		expect(citeBtn === undefined).toBe(false);
		click(citeBtn!);

		expect(host.querySelectorAll(".ag-board-post").length).toBe(3);
		const post1 = host.querySelector<HTMLElement>('[data-board-seq="1"]');
		expect(post1?.classList.contains("ag-board-post--flash")).toBe(true);

		// Clicking a member filter pill narrows to posts authored by or mentioning that member.
		const verifierPill = [...host.querySelectorAll<HTMLButtonElement>(".ag-filter-pill")].find(pill =>
			pill.textContent?.includes("@verifier"),
		);
		expect(verifierPill === undefined).toBe(false);
		click(verifierPill!);
		// #1 mentions @all, #2 mentions @verifier, #3 is by verifier -> all 3 match; search for unmatched text shows empty state.
		fireInput(search!, "zz-nonexistent-zz");
		expect(host.textContent).toContain("No matching posts");
	});

	test("Graph renders directed SVG topology, supports timeline replay scrubbing, and jumps to Board", () => {
		setLocale("en-US");
		const selected: (string | null)[] = [];
		const coord = makeAgent("coord", {
			kind: "main",
			displayName: "Coordinator",
			agentName: "coordinator",
			status: "running",
		});
		const worker = makeAgent("w1", {
			parentId: "coord",
			displayName: "Worker One",
			agentName: "worker-1",
			status: "running",
		});
		const verifier = makeAgent("v1", {
			parentId: "coord",
			displayName: "Verifier",
			agentName: "verifier",
			status: "idle",
		});
		const board: SwarmBoardMessage[] = [
			{ seq: 1, agent: "coord", text: "@worker-1 start task" },
			{ seq: 2, agent: "w1", text: "@verifier please audit #1" },
			{ seq: 3, agent: "v1", text: "@coord approved #2", kind: "done" },
		];

		const host = mountHub({
			agents: [coord, worker, verifier],
			progress: new Map([["w1", makeProgress("w1", { currentTool: "bash" })]]),
			lifecycle: new Map(),
			selectedId: null,
			swarmBoard: board,
			defaultTab: "graph",
			onSelect: id => selected.push(id),
		});

		// Active working nodes have pure-CSS pulsing status ring.
		expect(host.querySelectorAll(".ag-graph-ring").length).toBeGreaterThanOrEqual(1);
		expect(host.querySelectorAll('[data-edge-kind="mention"]').length).toBe(3);

		// Scrubbing slider to step 1 restricts mention edges to only #1 (coord -> w1).
		const slider = host.querySelector<HTMLInputElement>(".ag-replay-slider");
		expect(slider === null).toBe(false);
		expect(slider?.value).toBe("3");
		fireInput(slider!, "1");
		expect(host.querySelectorAll('[data-edge-kind="mention"]').length).toBe(1);
		expect(host.querySelector(".ag-replay-caption")?.textContent).toContain("#1");

		// Next step button advances to step 2 (2 mention edges).
		const nextBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Next step"]');
		expect(nextBtn === null).toBe(false);
		click(nextBtn!);
		expect(slider?.value).toBe("2");
		expect(host.querySelectorAll('[data-edge-kind="mention"]').length).toBe(2);

		// Clicking a graph node invokes onSelect with that agent's id.
		const workerNode = host.querySelector<SVGGElement>('[data-node-id="w1"]');
		expect(workerNode === null).toBe(false);
		click(workerNode!);
		expect(selected).toEqual(["w1"]);

		// Clicking "Open in Board" jumps to Board tab and flashes #2.
		const jumpBtn = host.querySelector<HTMLButtonElement>(".ag-replay-jump");
		expect(jumpBtn === null).toBe(false);
		click(jumpBtn!);
		expect(host.querySelector(".ag-board") === null).toBe(false);
		const post2 = host.querySelector<HTMLElement>('[data-board-seq="2"]');
		expect(post2?.classList.contains("ag-board-post--flash")).toBe(true);
	});

	test("supports explicit swarmThreads and zh-CN localization cleanly", () => {
		setLocale("zh-CN");
		const threads: SwarmThread[] = [
			{
				id: "t-wave",
				title: "核心交付线程",
				status: "active",
				items: [
					{ id: "i1", title: "构建 4-Tab 协作中心", agentId: "a1", agentLabel: "swarm-hub", status: "working" },
					{ id: "i2", title: "双语词条对齐", agentId: "a2", agentLabel: "i18n", status: "done" },
				],
			},
		];

		const host = mountHub({
			agents: [
				makeAgent("a1", { displayName: "swarm-hub", agentName: "swarm-hub", status: "running" }),
				makeAgent("a2", { displayName: "i18n", agentName: "i18n", status: "idle" }),
			],
			progress: new Map(),
			lifecycle: new Map(),
			selectedId: null,
			swarmThreads: threads,
			onSelect: () => {},
		});

		expect(host.textContent).toContain("概览");
		expect(host.textContent).toContain("消息板");
		expect(host.textContent).toContain("成员");
		expect(host.textContent).toContain("关系图");
		expect(host.textContent).toContain("核心交付线程");
		expect(host.textContent).toContain("1 / 2 项任务已完成");
	});
});
