import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import type { MessageTreeNode } from "@musepi/client-core/src/lib/message-tree";
import { buildTrajectoryTree } from "@musepi/client-core/src/lib/trajectory-data";
import { TimelineOverview } from "@musepi/client-ui-conversation/src/client/TimelineOverview";
import { TreeNodeRow } from "@musepi/client-ui-conversation/src/client/trajectory-tree";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { TrajectoryView } from "../src/plugins/panel-trajectory/TrajectoryView";

const roots = new Set<Root>();
afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
});

function msg(id: string, parentId: string | null, role: string, text: string, second: number): unknown {
	return {
		type: "message",
		id,
		parentId,
		timestamp: new Date(second * 1000).toISOString(),
		message: { role, content: [{ type: "text", text }] },
	};
}

const older = [msg("u1", null, "user", "one", 1), msg("a1", "u1", "assistant", "first", 2)];
const tail = [msg("u2", "a1", "user", "two", 3), msg("a2", "u2", "assistant", "second", 4)];

async function mount(element: React.ReactNode): Promise<{ container: HTMLElement; root: Root }> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	roots.add(root);
	await act(async () => root.render(element));
	return { container, root };
}

describe("trajectory history-window state", () => {
	it("keeps the same turn collapsed after older history is prepended", async () => {
		const { container, root } = await mount(<TrajectoryView entries={tail} />);
		await act(async () => container.querySelector<HTMLButtonElement>(".traj-turn-head")?.click());
		expect(container.querySelector(".traj-turn-events") === null).toBe(true);

		await act(async () => root.render(<TrajectoryView entries={tail} fullEntries={[...older, ...tail]} />));
		const groups = [...container.querySelectorAll<HTMLElement>(".traj-turn-group")];
		expect(groups[0]?.textContent).toContain("first");
		expect(groups[0]?.querySelector(".traj-turn-events") === null).toBe(false);
		expect(groups[1]?.textContent).toContain("second");
		expect(groups[1]?.querySelector(".traj-turn-events") === null).toBe(true);
	});

	it("selects an event with the keyboard and shows its inspector", async () => {
		const { container } = await mount(<TrajectoryView entries={tail} />);
		const row = container.querySelector<HTMLElement>(".traj-row");
		expect(row?.getAttribute("role")).toBe("button");
		await act(async () =>
			row?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })),
		);
		expect(container.querySelector(".traj-inspector")?.textContent).toContain("two");
	});

	it("shows paging status and terminal failure with entries already present", async () => {
		const { container, root } = await mount(<TrajectoryView entries={tail} fullEntries={tail} fullLoading />);
		expect(container.querySelector(".traj-loading-note")?.textContent).toContain("Loading older history");

		await act(async () => root.render(<TrajectoryView entries={tail} fullEntries={tail} fullError />));
		const error = container.querySelector(".traj-error-note");
		expect(error?.textContent).toContain("Older history is unavailable");
		expect(error?.tagName).toBe("DIV");
	});
});

describe("trajectory tree-mode gutter", () => {
	it("renders git-style lanes: every row has a dot, branch children get a fork path", async () => {
		// Regression: tree mode computed lane assignments then rendered a flat
		// depth-indent list (the lanes were dead code) — branches read as plain
		// indented rows with no lineage lines. The gutter must actually draw.
		const branched = [
			msg("u1", null, "user", "one", 1),
			msg("a1", "u1", "assistant", "first", 2),
			msg("u2", "a1", "user", "two", 3),
			msg("a2", "u2", "assistant", "second", 4),
			// Re-answer branch: parent is a1 (not the journal predecessor a2).
			msg("u2b", "a1", "user", "two redone", 5),
			msg("a2b", "u2b", "assistant", "second redone", 6),
		];
		const { container } = await mount(<TrajectoryView entries={branched} />);
		const tabs = [...container.querySelectorAll<HTMLButtonElement>("button[role='tab']")];
		expect(tabs.length).toBeGreaterThanOrEqual(2);
		await act(async () => tabs[1]!.click());
		await act(async () => Bun.sleep(60));

		const gutters = container.querySelectorAll(".traj-tree-gutter");
		const rows = container.querySelectorAll("[data-trajectory-entry]");
		expect(rows.length).toBe(6);
		expect(gutters.length).toBe(6);
		// Every row carries its lane dot; the re-answer branch child (u2b/a2b
		// rows) additionally draws the fork elbow from the parent lane.
		expect(container.querySelectorAll(".traj-tree-dot").length).toBe(6);
		expect(container.querySelectorAll("path.traj-tree-line").length).toBeGreaterThan(0);
		// 父车道(lane 0,x=8)只在分叉行出现折线,不直通子分支的后续行——
		// 直通会画出一条不存在的延续线,读起来像错误的分叉。
		const lastGutter = gutters[gutters.length - 1]!;
		const lane0Lines = [...lastGutter.querySelectorAll("line")].filter(l => l.getAttribute("x1") === "8");
		expect(lane0Lines).toHaveLength(0);
	});
});

describe("trajectory keyboard controls", () => {
	it("exposes overview turn segments as keyboard buttons", () => {
		const turns = buildTrajectoryTree([...older, ...tail]).turns;
		const html = renderToStaticMarkup(
			<TimelineOverview turns={turns} selection={null} onSelectionChange={() => {}} />,
		);
		expect(html.match(/class="traj-ov-segment" role="button" tabindex="0"/g)).toHaveLength(2);
	});

	it("renders branch collapse as a real button outside the jump button", () => {
		const node: MessageTreeNode = {
			id: "u1",
			parentId: null,
			timestamp: new Date(1000).toISOString(),
			entry: older[0],
			children: [],
		};
		const html = renderToStaticMarkup(
			<TreeNodeRow
				node={node}
				depth={0}
				isLeaf={false}
				onPath
				childCount={2}
				isCollapsed={false}
				onToggleCollapse={() => {}}
				onJump={() => {}}
			/>,
		);
		expect(html).toContain('<button type="button" class="traj-trow-badge"');
		expect(html).not.toContain("button button");
	});
});
