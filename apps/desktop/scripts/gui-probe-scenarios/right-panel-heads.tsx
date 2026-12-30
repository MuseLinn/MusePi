import type { RpcClient } from "@musepi/client-core";
import { filePreviewBuffers } from "@musepi/client-core/src/lib/file-workspace";
import { SurfaceTabStrip } from "@musepi/client-ui-layout/src/client/surface-tabs";
import { Icon } from "@musepi/client-ui-primitives";
import type { SessionEntry } from "@musepi/pi-wire";
import { act } from "react";
import { FilePane } from "../../src/plugins/file-workspace/FilePane";
import { ArtifactsPanel } from "../../src/plugins/panel-artifacts/panel";
import { GitPanel } from "../../src/plugins/panel-git/GitPanel";
import { NotesPane } from "../../src/plugins/panel-notes/NotesPane";
import { ReviewPane } from "../../src/plugins/panel-review/ReviewPane";
import { clickText, countAll, type GuiScenario, measure, mount, sleep } from "../gui-probe-helpers";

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

const emptyKnowledgeRpc = {
	request: async (method: string) => {
		if (method === "notes.list") return { notes: [] };
		if (method === "plans.list") return { plans: [] };
		if (method === "todos.list") return { todos: [] };
		if (method === "memory.entries") return { supported: false, entries: [] };
		if (method === "memory.journal") return { supported: false, batches: [] };
		return {};
	},
} as unknown as RpcClient;

const artifactRpc = {
	request: async (method: string) =>
		method === "artifact.list"
			? {
					rootPath: "/workspace",
					truncated: false,
					artifacts: [
						{ dir: "home", dirName: "home", title: "Home", entry: "index.html", kind: "page", renderer: "html" },
						{
							dir: "card",
							dirName: "card",
							title: "Card",
							entry: "index.html",
							kind: "component",
							renderer: "html",
						},
					],
				}
			: {},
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
	"turn-review": {
		async render(root) {
			const base = { parentId: null, timestamp: "0" };
			let seq = 0;
			const entry = (overrides: object): SessionEntry =>
				({ ...base, id: `e${++seq}`, ...overrides }) as unknown as SessionEntry;
			const entries: SessionEntry[] = [
				entry({ type: "message", message: { role: "user", content: "hi", timestamp: 100 } }),
				entry({
					type: "message",
					message: {
						role: "assistant",
						content: [{ type: "toolCall", id: "c1", name: "edit", arguments: { content: "[src/a.ts]" } }],
						timestamp: 101,
					},
				}),
				entry({
					type: "message",
					message: {
						role: "toolResult",
						toolCallId: "c1",
						toolName: "edit",
						content: [{ type: "text", text: "ok" }],
						details: { path: "src/a.ts", diff: "@@ -1 +1 @@\n-old\n+new\n" },
						isError: false,
						timestamp: 102,
					},
				}),
			];
			await mount(
				<div style={{ width: 340, height: 640 }}>
					<ReviewPane rpc={knowledgeRpc} cwd="/workspace" entries={entries} onOpenFile={() => {}} />
				</div>,
				root,
			);
		},
		async measure(body) {
			return {
				elements: measure(body, {
					selector: "button[aria-haspopup='menu']",
				}),
				reviewBodyText: (body.textContent ?? "").includes("+new") ? 1 : 0,
				emptyHintCount: countAll(body, ".gui-pane-tab-empty"),
			};
		},
		expect: {
			// The turn's edit renders as its carried diff behind a file selector.
			reviewBodyText: 1,
			selector: { "box.w": { min: 40 } },
		},
	},
	"git-changes": {
		capture: ".gui-changes-rootbar",
		async render(root) {
			const gitRpc = {
				request: async (method: string) => {
					if (method === "git.context") {
						return {
							available: true,
							root: "/workspace",
							worktree: {
								linked: true,
								gitDir: "/workspace/.git/worktrees/wt",
								commonDir: "/workspace/.git",
								mainRoot: "/workspace",
							},
							head: { branch: "feature/review", detached: false, commit: "1111111", shortCommit: "1111111" },
							base: { ref: "refs/heads/main", source: "local", forkPoint: "2222222" },
							upstream: { ahead: 2, behind: 1 },
							files: [
								{ path: "src/b.ts", status: " M", additions: 3, deletions: 1, kind: "code" },
								{ path: "src/a.ts", status: "M ", additions: 5, deletions: 0, kind: "code" },
							],
							truncated: false,
							timedOut: false,
							limits: { maxFiles: 2000, timeoutMs: 10_000 },
						};
					}
					if (method === "git.diff") return { staged: "", unstaged: "" };
					if (method === "git.status") return { branch: "feature/review", ahead: 2, behind: 1 };
					return {};
				},
			} as unknown as RpcClient;
			await mount(
				<div style={{ width: 340, height: 640 }}>
					<GitPanel rpc={gitRpc} cwd="/workspace" />
				</div>,
				root,
			);
		},
		async measure(body) {
			return {
				elements: measure(body, {
					search: ".gui-search-input",
					rootbar: ".gui-changes-rootbar",
				}),
				worktreeChipCount: (body.textContent ?? "").includes("Worktree") ? 1 : 0,
				branchText: (body.textContent ?? "").includes("feature/review") ? 1 : 0,
			};
		},
		expect: {
			// Redesigned changes head: search field present, one muted branch
			// line (no worktree chip, no duplicated divergence counts).
			worktreeChipCount: 0,
			branchText: 1,
			search: { "box.w": { min: 200 } },
		},
	},
	"knowledge-composer-empty": {
		async render(root) {
			// The split scenario above persisted its section; start on notes.
			localStorage.removeItem("musepi-gui-notes-section");
			await mount(
				<div style={{ width: 340, height: 640 }}>
					<NotesPane rpc={emptyKnowledgeRpc} cwd="/workspace" />
				</div>,
				root,
			);
		},
		async measure(body) {
			return {
				elements: measure(body, {
					composer: ".gui-notes-composer-input",
					empty: ".gui-knowledge-empty",
				}),
				resizeHandleCount: countAll(body, ".gui-notes-resize-y"),
				badgeCount: countAll(body, ".gui-knowledge-tab-count"),
				// The content column is the one scroller: it names overflow-x
				// clip instead of computing the phantom horizontal bar.
				contentOverflowX: (() => {
					const el = body.querySelector(".gui-knowledge-content");
					return el ? getComputedStyle(el).overflowX : "";
				})(),
			};
		},
		expect: {
			// Empty project: the composer is a one-line field (the fixed 160px
			// box spent a fifth of the panel), no drag handle remains, zero
			// count badges render, and the empty desk is centered below.
			resizeHandleCount: 0,
			badgeCount: 0,
			contentOverflowX: "clip",
			composer: { "box.h": { max: 72 } },
			empty: { display: "flex" },
		},
	},
	"pane-tab-glass": {
		capture: ".gui-pane-head",
		async render(root) {
			await mount(
				<div style={{ width: 340 }}>
					<div className="gui-pane-head">
						<div className="gui-pane-head-strip">
							<SurfaceTabStrip
								tabs={[
									{ id: "notes", title: "项目知识", icon: <Icon name="book-open" className="h-3.5 w-3.5" /> },
									{ id: "files", title: "文件", icon: <Icon name="folder" className="h-3.5 w-3.5" /> },
								]}
								activeId="notes"
								onActivate={() => {}}
								onClose={() => {}}
								onReorder={() => {}}
							/>
						</div>
					</div>
				</div>,
				root,
			);
		},
		async measure(body) {
			const active = body.querySelector<HTMLElement>(".gui-surface-tab--active");
			const style = active ? getComputedStyle(active) : null;
			return {
				elements: measure(body, { activeTab: ".gui-surface-tab--active" }),
				// Liquid-glass selection is the on-pane edge: inset lit bands in
				// the computed shadow stack, never a flat accent fill.
				activeHasInsetEdge: style && style.boxShadow.includes("inset") ? 1 : 0,
				activeRadiusFull: style && Number.parseFloat(style.borderTopLeftRadius) >= 100 ? 1 : 0,
			};
		},
		expect: {
			activeHasInsetEdge: 1,
			activeRadiusFull: 1,
			activeTab: { "box.h": { min: 24 } },
		},
	},
	"artifacts-panel": {
		capture: ".gui-art-root",
		async render(root) {
			await mount(
				<div style={{ width: 340, height: 640 }}>
					<ArtifactsPanel
						rpc={artifactRpc}
						cwd="/workspace"
						sessionFiles={[{ path: "src/out.html", added: 4, removed: 1, hasDiff: true }]}
						onOpenFile={() => {}}
						onBrowseFolder={() => {}}
						onOpenLibrary={() => {}}
					/>
				</div>,
				root,
			);
		},
		async measure(body) {
			return {
				elements: measure(body, {
					firstCard: ".gui-art-library .gui-art-card",
					search: ".gui-art-library .gui-search-input",
				}),
				sessionRowCount: countAll(body, ".gui-art-session-row"),
				libraryCardCount: countAll(body, ".gui-art-library .gui-art-card"),
				sessionEmptyCount: countAll(body, ".gui-art-session-empty"),
			};
		},
		expect: {
			// Two identified sources: the chat's own file row on top, the
			// searchable library below — and no empty-chat placeholder when
			// the chat did produce something.
			sessionRowCount: 1,
			libraryCardCount: 2,
			sessionEmptyCount: 0,
			search: { "box.w": { min: 200 } },
			firstCard: { "box.w": { min: 200 } },
		},
	},
} satisfies Record<string, GuiScenario>;
