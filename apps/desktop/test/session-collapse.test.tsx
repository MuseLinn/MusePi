import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import {
	hasCollapsedSubtrees,
	revealSessionInTree,
	SessionList,
	type SessionListNode,
	setAllSubtreesCollapsed,
} from "@musepi/client-ui-sidebar/src/client/SessionList";
import { SessionSidebar } from "@musepi/client-ui-sidebar/src/client/SessionSidebar";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const mounted = new Set<Root>();

function node(id: string, label: string, children: SessionListNode[] = []): SessionListNode {
	const timestamp = new Date().toISOString();
	return { entry: { type: "session", id, parentId: null, timestamp, updatedAt: timestamp, label }, children };
}

function parent(id: string, childId: string): SessionListNode {
	const child = node(childId, `Child ${childId}`);
	return { ...node(id, `Parent ${id}`, [child]), children: [child] };
}

async function flush(frames = 4): Promise<void> {
	await act(async () => {
		for (let index = 0; index < frames; index++) await Bun.sleep(10);
	});
}

async function mount(element: React.ReactNode): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	mounted.add(root);
	await act(async () => root.render(element));
	return container;
}

afterEach(async () => {
	setAllSubtreesCollapsed(false);
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
	window.localStorage.clear();
});

describe("session subtree collapse", () => {
	it("keeps the parent row visible after its children collapse and restores them on expansion", async () => {
		const container = await mount(<SessionList nodes={[parent("p1", "c1")]} selectedId={null} onSelect={() => {}} />);
		const parentRow = container.querySelector<HTMLElement>(".gui-session-row");
		expect(parentRow?.textContent).toContain("Parent p1");
		expect(container.querySelector("button button") === null).toBe(true);
		// Subtrees default-collapse: force that state first so the fold clicks
		// below are deterministic whatever earlier tests left expanded. The
		// first fold click expands, the second collapses (240ms prune flushed).
		await act(async () => setAllSubtreesCollapsed(true));
		await flush(40);
		expect(container.textContent).not.toContain("Child c1");
		await act(async () => container.querySelector<HTMLButtonElement>(".gui-tree-fold")?.click());
		await flush(40);
		expect(container.textContent).toContain("Child c1");
		await act(async () => container.querySelector<HTMLButtonElement>(".gui-tree-fold")?.click());
		const parentItem = parentRow?.closest("li") as HTMLElement | null;
		expect(parentItem?.style.height).not.toBe("0px");
		await flush(40);
		expect(container.textContent).toContain("Parent p1");
		expect(container.textContent).not.toContain("Child c1");
		expect(parentItem?.style.height).not.toBe("0px");
	});

	it("keeps the row's interactive controls siblings, never nested", async () => {
		const container = await mount(<SessionList nodes={[parent("p1", "c1")]} selectedId={null} onSelect={() => {}} />);
		const row = container.querySelector<HTMLElement>(".gui-session-row");
		// The row is a container now: the click and the focus ring belong to one
		// real button, so the fold control is not interactive content inside a
		// role="button" wrapper.
		expect(row?.getAttribute("role") === null).toBe(true);
		const main = row?.querySelector<HTMLElement>(".gui-session-row-main");
		expect(main?.tagName).toBe("BUTTON");
		// Boolean forms on purpose: a failing toBeNull(<node>) makes Bun's
		// reporter serialise the node and stall the run.
		expect(main?.querySelectorAll("button").length).toBe(0);
		expect(main?.querySelectorAll(".gui-tree-fold").length).toBe(0);
		// The time gutter stays outside the control: clicking the age must not
		// select the row.
		expect(main?.querySelectorAll(".gui-session-time").length).toBe(0);
		expect(row?.querySelectorAll(":scope > .gui-session-time").length).toBe(1);
	});

	it("keeps the whole title in the DOM so a long one can travel on hover", async () => {
		const long = "A very long session title that cannot fit the sidebar column in one line at all";
		const container = await mount(<SessionList nodes={[node("a", long)]} selectedId={null} onSelect={() => {}} />);
		const inner = container.querySelector<HTMLElement>(".gui-session-title");
		expect(inner?.textContent).toBe(long);
		expect(inner?.closest(".gui-session-row-main")?.tagName).toBe("BUTTON");
	});

	it("marks the open session as the current row, like the rail marks its destination", async () => {
		const container = await mount(
			<SessionList nodes={[node("a", "Alpha"), node("b", "Beta")]} selectedId="b" onSelect={() => {}} />,
		);
		// The row's control is the element that answers "which session am I on",
		// the same way the app rail's button answers it for a destination.
		const current = [...container.querySelectorAll<HTMLElement>(".gui-session-row-main")].filter(
			control => control.getAttribute("aria-current") === "true",
		);
		expect(current.length).toBe(1);
		expect(current[0]?.textContent).toContain("Beta");
	});

	it("keeps row selection off the fold control's keyboard event", async () => {
		let selected = "";
		const container = await mount(
			<SessionList nodes={[parent("p1", "c1")]} selectedId={null} onSelect={id => (selected = id)} />,
		);
		const fold = container.querySelector<HTMLButtonElement>(".gui-tree-fold");
		await act(async () => fold?.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true })));
		expect(selected).toBe("");
	});

	it("collapses and expands every registered subtree across independent list instances", async () => {
		const container = await mount(
			<>
				<SessionList nodes={[parent("p2", "c2")]} selectedId={null} onSelect={() => {}} />
				<SessionList nodes={[parent("p3", "c3")]} selectedId={null} onSelect={() => {}} />
			</>,
		);
		await flush();
		await act(async () => setAllSubtreesCollapsed(true));
		await flush(40);
		expect(container.textContent).toContain("Parent p2");
		expect(container.textContent).toContain("Parent p3");
		expect(container.textContent).not.toContain("Child c2");
		expect(container.textContent).not.toContain("Child c3");
		await act(async () => setAllSubtreesCollapsed(false));
		await flush(40);
		expect(container.textContent).toContain("Child c2");
		expect(container.textContent).toContain("Child c3");
	});

	it("drives the same global action from the sidebar header", async () => {
		// The nested tree lives in the project view; the by-status view flattens
		// rows, where there is no subtree to fold.
		window.localStorage.setItem("musepi-gui-proj-view", "project");
		const container = await mount(
			<SessionSidebar
				nodes={[parent("p4", "c4"), parent("p5", "c5")]}
				sessionMeta={new Map()}
				selectedId={null}
				onSelect={() => {}}
				onNewSession={() => {}}
				onDisconnect={() => {}}
				onOpenConnect={() => {}}
				onOpenSettings={() => {}}
				onOpenSearch={() => {}}
				collapsed={false}
				onDeleteArchived={async () => true}
				connected
				daemonUrl="ws://localhost:8300"
				onReconnect={() => {}}
				hosts={[]}
				onSwitchHost={() => {}}
				onAddHost={() => {}}
				onRemoveHost={() => {}}
			/>,
		);
		await flush();
		const toggle = container.querySelectorAll<HTMLButtonElement>(".gui-tab-action")[1];
		// Subtrees default-collapse, so the header action first expands all…
		await act(async () => toggle?.click());
		await flush(40);
		expect(container.textContent).toContain("Parent p4");
		expect(container.textContent).toContain("Parent p5");
		expect(container.textContent).toContain("Child c4");
		expect(container.textContent).toContain("Child c5");
		expect(hasCollapsedSubtrees()).toBe(false);
		// …and the next click collapses every subtree again.
		await act(async () => container.querySelectorAll<HTMLButtonElement>(".gui-tab-action")[1]?.click());
		await flush(40);
		expect(container.textContent).not.toContain("Child c4");
		expect(container.textContent).not.toContain("Child c5");
		expect(hasCollapsedSubtrees()).toBe(true);
	});

	it("reveals only the selected session's ancestor chain", async () => {
		const tree = [parent("p6", "c6"), parent("p7", "c7")];
		const container = await mount(<SessionList nodes={tree} selectedId={null} onSelect={() => {}} />);
		await flush();
		await act(async () => setAllSubtreesCollapsed(true));
		await flush(40);
		expect(container.textContent).not.toContain("Child c6");
		expect(container.textContent).not.toContain("Child c7");

		await act(async () => revealSessionInTree(tree, "c6"));
		await flush(40);
		expect(container.textContent).toContain("Child c6");
		expect(container.textContent).not.toContain("Child c7");
		expect(hasCollapsedSubtrees()).toBe(true);
	});

	it("cancels an in-flight collapse when the hidden child becomes selected", async () => {
		const tree = [parent("p8", "c8")];
		const container = await mount(<SessionList nodes={tree} selectedId={null} onSelect={() => {}} />);
		await flush();
		await act(async () => container.querySelector<HTMLButtonElement>(".gui-tree-fold")?.click());
		await act(async () => revealSessionInTree(tree, "c8"));
		await flush(40);
		expect(container.textContent).toContain("Child c8");
		expect(hasCollapsedSubtrees()).toBe(false);
	});
});
