import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { FORK_BOUNDARY_CUSTOM_TYPE, readForkBoundaryData, type SessionEntry } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { t } from "../../i18n/index.js";
import { ForkBoundaryCard } from "./fork-boundary-card";
import { transcriptNodeKind } from "./transcript-content";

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
});

function render(node: React.ReactNode): HTMLDivElement {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	act(() => root?.render(node));
	return host;
}

describe("readForkBoundaryData", () => {
	it("parses valid fork_boundary custom entries and rejects malformed or unrelated entries", () => {
		expect(
			readForkBoundaryData({
				type: "custom",
				customType: FORK_BOUNDARY_CUSTOM_TYPE,
				data: {
					source: "btw",
					parentSessionId: " parent-123 ",
					parentTitle: " parent-title-fixture ",
					workspaceMode: "worktree",
					worktreePath: "D:/repo/.worktrees/fork-1",
					worktreeBranch: "feat/fork-1",
				},
			}),
		).toEqual({
			source: "btw",
			parentSessionId: "parent-123",
			parentTitle: "parent-title-fixture",
			workspaceMode: "worktree",
			worktreePath: "D:/repo/.worktrees/fork-1",
			worktreeBranch: "feat/fork-1",
		});

		expect(
			readForkBoundaryData({
				type: "custom",
				customType: "other",
				data: { source: "session", parentSessionId: "p1" },
			}),
		).toBeNull();
		expect(
			readForkBoundaryData({
				type: "custom",
				customType: FORK_BOUNDARY_CUSTOM_TYPE,
				data: { source: "invalid", parentSessionId: "p1" },
			}),
		).toBeNull();
		expect(
			readForkBoundaryData({
				type: "custom",
				customType: FORK_BOUNDARY_CUSTOM_TYPE,
				data: { source: "session", parentSessionId: "   " },
			}),
		).toBeNull();
		expect(
			readForkBoundaryData({
				type: "message",
				customType: FORK_BOUNDARY_CUSTOM_TYPE,
				data: { source: "session", parentSessionId: "p1" },
			}),
		).toBeNull();
	});

	it("classifies custom fork_boundary entries distinctly for transcript node dispatch", () => {
		const entry = {
			type: "custom",
			customType: FORK_BOUNDARY_CUSTOM_TYPE,
			id: "fb1",
			parentId: "e0",
			timestamp: "2026-12-30T00:00:00.000Z",
			data: { source: "session", parentSessionId: "parent-1" },
		} as SessionEntry;
		expect(transcriptNodeKind(entry)).toBe("custom:fork_boundary");
	});
});

describe("ForkBoundaryCard", () => {
	it("starts collapsed, toggles open on click, displays worktree details, and navigates to parent session", () => {
		const opened: string[] = [];
		const container = render(
			<ForkBoundaryCard
				data={{
					source: "btw",
					parentSessionId: "sess-parent-99",
					parentTitle: "parent-plan-99",
					workspaceMode: "worktree",
					worktreeBranch: "fork/btw-99",
					worktreePath: "/repo/.worktrees/btw-99",
				}}
				onOpenParentSession={id => opened.push(id)}
			/>,
		);

		const toggle = container.querySelector<HTMLButtonElement>(".tr-fork-boundary-toggle");
		expect(toggle === null).toBe(false);
		expect(toggle!.getAttribute("aria-expanded")).toBe("false");
		expect(toggle!.textContent).toContain(t("transcript.conversationForked"));

		const collapse = container.querySelector<HTMLElement>(".tr-fork-boundary-collapse");
		expect(collapse?.getAttribute("aria-hidden")).toBe("true");

		act(() => {
			toggle!.click();
		});
		expect(toggle!.getAttribute("aria-expanded")).toBe("true");
		expect(collapse?.getAttribute("aria-hidden")).toBe("false");
		expect(container.textContent).toContain("parent-plan-99");
		expect(container.textContent).toContain("sess-parent-99");
		expect(container.textContent).toContain("fork/btw-99");
		expect(container.textContent).toContain("/repo/.worktrees/btw-99");
		expect(container.textContent).toContain(t("transcript.forkSourceBtw"));

		const parentBtn = container.querySelector<HTMLButtonElement>(".tr-fork-boundary-parent-btn");
		expect(parentBtn === null).toBe(false);
		act(() => {
			parentBtn!.click();
		});
		expect(opened).toEqual(["sess-parent-99"]);
	});

	it("renders legacy fallback note and resolved fallback label when no recorded title exists", () => {
		const container = render(
			<ForkBoundaryCard
				data={{ source: "session", parentSessionId: "legacy-parent" }}
				fallbackParentLabel="legacy-parent-label"
				legacy
			/>,
		);
		const toggle = container.querySelector<HTMLButtonElement>(".tr-fork-boundary-toggle");
		act(() => {
			toggle!.click();
		});
		expect(container.textContent).toContain("legacy-parent-label");
		expect(container.textContent).toContain("legacy-parent");
		expect(container.textContent).toContain(t("transcript.forkLegacySummary"));
	});
});
