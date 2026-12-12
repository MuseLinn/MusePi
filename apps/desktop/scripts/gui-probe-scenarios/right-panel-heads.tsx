import type { RpcClient } from "@musepi/client-core";
import { act } from "react";
import { NotesPane } from "../../src/components/notes-pane";
import { filePreviewBuffers } from "../../src/lib/file-workspace";
import { FilePane } from "../../src/plugins/file-workspace/FilePane";
import { clickText, countAll, measure, mount, sleep, type GuiScenario } from "../gui-probe-helpers";

/**
 * Right-panel tab heads at docked-panel widths. Two defects these pin down:
 * the Files head repeated the tab's "文件" title and squeezed it to one
 * wrapped character per line beside a hand-rolled search box; the Project
 * Knowledge head pinned a fixed 144px search input whose placeholder
 * clipped mid-word ("搜索笔记、待办、计…") beside a drag-resized vertical
 * section nav eating a quarter of the panel. Current shape (openchamber's
 * sidebar tree / ProjectNotesTodoPanel toolbar): search flexes or toggles
 * full-width, actions are icon buttons, section tabs are one row whose
 * labels collapse to icons on a narrow panel.
 */

const fileRpc = {
	request: async (method: string) =>
		method === "workspace.tree"
			? {
					entries: [
						{ path: "src", name: "src", isDir: true, size: 0, mtime: 0, depth: 1 },
						{ path: "README.md", name: "README.md", isDir: false, size: 10, mtime: 0, depth: 1 },
					],
				}
			: {},
} as unknown as RpcClient;

const knowledgeRpc = {
	request: async (method: string) => {
		if (method === "notes.list") {
			return {
				notes: [
					{
						id: "2026-01-01T00-00-00-note",
						body: "Daemon owns sessions; the panel and the knowledge tool share one store.",
						createdAt: "2026-01-01T00-00",
						updatedAt: "2026-01-01T00-00",
					},
				],
			};
		}
		if (method === "todos.list") {
			return { todos: [{ id: "t1", text: "Ship it", done: false, createdAt: 1 }] };
		}
		if (method === "plans.list") {
			return {
				plans: [
					{
						id: "2026-01-01T00-00-00-release-plan",
						title: "Release plan",
						createdAt: "2026-01-01T00-00",
						steps: { done: 2, total: 5 },
					},
				],
			};
		}
		if (method === "plans.get") return { title: "Release plan", body: "# Release plan\n\nsteps" };
		if (method === "memory.entries") {
			return {
				supported: true,
				entries: [
					{ id: "m1", text: "Prefers bun", scope: "project", added: "2026-01-02T00:00:00Z" },
					{ id: "m2", text: "Uses windows", scope: "global", added: "2026-01-03T00:00:00Z" },
				],
			};
		}
		return {};
	},
} as unknown as RpcClient;

async function openKnowledgeSearch(root: HTMLElement): Promise<void> {
	const toggle = root.querySelector<HTMLElement>(".gui-knowledge-tabs .gui-btn-icon");
	await act(async () => {
		toggle?.click();
		await sleep(80);
	});
}

export default {
	"files-head": {
		capture: ".gui-filepane-head",
		async render(root) {
			await mount(
				<div style={{ width: 340, height: 640 }}>
					<FilePane bufferStore={filePreviewBuffers} rpc={fileRpc} cwd="/workspace" />
				</div>,
				root,
			);
		},
		async measure(body) {
			return {
				elements: measure(body, {
					head: ".gui-filepane-head",
					search: ".gui-filepane-head .gui-search-input",
					addButton: '.gui-filepane-head button[aria-haspopup="menu"]',
				}),
				titleCount: countAll(body, ".gui-filepane-head .gui-sidebar-title"),
			};
		},
		expect: {
			// The repeated "文件" title is gone; the search field (shared
			// SearchField, flex-1) owns the slack instead of squeezing it.
			titleCount: 0,
			search: { "box.w": { min: 120 } },
			head: { "box.h": { max: 40 } },
		},
	},
	"knowledge-head": {
		capture: ".gui-knowledge-tabs",
		async render(root) {
			await mount(
				<div style={{ width: 340, height: 640 }}>
					<NotesPane rpc={knowledgeRpc} cwd="/workspace" />
				</div>,
				root,
			);
			await openKnowledgeSearch(root);
		},
		async measure(body) {
			return {
				elements: measure(body, {
					search: ".gui-knowledge-search-row .gui-search-input",
					firstTab: ".gui-knowledge-tab",
					firstLabel: ".gui-knowledge-tab-label",
				}),
				tabCount: countAll(body, ".gui-knowledge-tab"),
				navCount: countAll(body, ".gui-knowledge-nav"),
			};
		},
		expect: {
			// Toggle-opened search spans the panel instead of a clipped fixed
			// input; the old vertical nav is gone; at 340px labels still show.
			// Four tabs: notes / todos / plans / memory.
			navCount: 0,
			tabCount: 4,
			search: { "box.w": { min: 280 } },
			firstLabel: { display: "block" },
		},
	},
	"knowledge-split": {
		capture: ".gui-knowledge-tabs",
		async render(root) {
			await mount(
				<div style={{ width: 1100, height: 640 }}>
					<NotesPane rpc={knowledgeRpc} cwd="/workspace" />
				</div>,
				root,
			);
			await clickText(root, "button", "计划");
			await act(async () => {
				root.querySelector<HTMLElement>(".gui-notes-plan-open-btn")?.click();
				await sleep(120);
			});
		},
		async measure(body) {
			return {
				elements: measure(body, {
					listRow: ".gui-notes-plan-row",
					detailEditor: ".border-l .gui-notes-editor",
				}),
				planRowCount: countAll(body, ".gui-notes-plan-row"),
			};
		},
		expect: {
			// At ≥1040px the plan list stays visible beside its editor (the
			// reference split), instead of the editor replacing the list.
			planRowCount: 1,
			detailEditor: { "box.w": { min: 300 } },
			listRow: { "box.w": { min: 300 } },
		},
	},
	"knowledge-head-narrow": {
		capture: ".gui-knowledge-tabs",
		async render(root) {
			await mount(
				<div style={{ width: 280, height: 640 }}>
					<NotesPane rpc={knowledgeRpc} cwd="/workspace" />
				</div>,
				root,
			);
		},
		async measure(body) {
			return {
				elements: measure(body, {
					firstLabel: ".gui-knowledge-tab-label",
					searchToggle: ".gui-knowledge-tabs .gui-btn-icon",
				}),
				searchInputCount: countAll(body, ".gui-knowledge-search-row .gui-search-input"),
			};
		},
		expect: {
			// Narrow panel: labels collapse to icons (container query), and no
			// search input is mounted until the toggle opens one.
			searchInputCount: 0,
			firstLabel: { display: "none" },
			searchToggle: { "box.w": { min: 24 } },
		},
	},
} satisfies Record<string, GuiScenario>;
