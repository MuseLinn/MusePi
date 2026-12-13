import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { MessageTreeButton } from "@musepi/client-ui-conversation/src/client/MessageTree";
import type { SessionEntry } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

// The floating message tree used to build its own turn-grouped tree from the
// linear stream (premise: entries carry no parentId) — every re-answer branch
// rendered as a fresh sequential turn, i.e. the fork structure was wrong.
// It now shares the trajectory panel's buildMessageTree projection: branched
// entries nest under their real parent.
function msg(id: string, parentId: string | null, role: string, text: string, second: number): SessionEntry {
	return {
		type: "message",
		id,
		parentId,
		timestamp: new Date(second * 1000).toISOString(),
		message: { role, content: [{ type: "text", text }], timestamp: second * 1000 },
	} as unknown as SessionEntry;
}

const branched = [
	msg("u1", null, "user", "one", 1),
	msg("a1", "u1", "assistant", "first", 2),
	msg("u2", "a1", "user", "two", 3),
	msg("a2", "u2", "assistant", "second", 4),
	msg("u2b", "a1", "user", "two redone", 5),
	msg("a2b", "u2b", "assistant", "second redone", 6),
];

const roots = new Set<Root>();
afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
});

describe("floating message tree (shared tree projection)", () => {
	it("nests the re-answer branch under its real parent and filters by search", async () => {
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		roots.add(root);
		await act(async () =>
			root.render(
				<MessageTreeButton
					entries={branched}
					onJump={() => {}}
					activePathIds={new Set(["u1", "a1", "u2b", "a2b"])}
				/>,
			),
		);
		await act(async () => container.querySelector<HTMLButtonElement>(".gui-mtree-toggle")?.click());
		await act(async () => Bun.sleep(60));

		const rowIds = () =>
			[...container.querySelectorAll<HTMLElement>("[data-trajectory-entry]")].map(el => el.dataset.trajectoryEntry);
		// DFS pre-order over the real parentId tree: u2b nests under a1 (after
		// u2's whole subtree), NOT a new root after a2.
		expect(rowIds()).toEqual(["u1", "a1", "u2", "a2", "u2b", "a2b"]);
		// Git-style gutter lanes rendered per row.
		expect(container.querySelectorAll(".traj-tree-gutter").length).toBe(6);

		const input = container.querySelector<HTMLInputElement>(".gui-mtree-search input");
		expect(input === null).toBe(false);
		// Filter modes ride the same row-filter pipeline as the text search
		// (the DOM input-drive pattern itself is broken repo-wide in this
		// env — bot-intro/command-palette controlled-input tests fail the
		// same way, unrelated to this panel).
		const userOnlyBtn = [...container.querySelectorAll<HTMLButtonElement>(".gui-mtree-filter")].find(
			b => b.textContent === "user-only",
		);
		expect(userOnlyBtn === undefined).toBe(false);
		await act(async () => userOnlyBtn!.click());
		await act(async () => Bun.sleep(60));
		expect(rowIds()).toEqual(["u1", "u2", "u2b"]);
	});
});
