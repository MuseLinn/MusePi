/**
 * The PR/issue board as a reader meets it: filter rail, card list and the
 * detail pane with its metadata rail, rendered from the REAL PrCenter
 * against a stub RPC (the pr-workspace scenario hand-copies markup; this
 * one cannot drift from the component).
 *
 * The claims a screenshot alone would leave to eyeballing:
 *  - the detail title is a title (20px), not another meta line;
 *  - checks render ONCE — the old detail stacked a flat rollup under a
 *    collapsed toggle, so `.gui-pr-check-item` must stay at zero;
 *  - agent HTML markers in the body never reach the reader;
 *  - the metadata rail and the footbar (count + updated time) exist.
 */
import { ensureLiquidGlass } from "@musepi/client-core/src/lib/liquid-glass";
import { PrCenter } from "../../src/plugins/pr-board/pr-center";
import type { GuiScenario } from "../gui-probe-helpers";
import { countAll, measure, mount } from "../gui-probe-helpers";

const pr = (number: number, title: string, over: Record<string, unknown> = {}) => ({
	number,
	title,
	author: { login: "MuseLinn" },
	isDraft: false,
	state: "OPEN",
	headRefName: "cursor/model-pick-identity-5f00",
	baseRefName: "main",
	url: `https://github.com/MuseLinn/MusePi/pull/${number}`,
	comments: [{}],
	statusCheckRollup: [{ conclusion: "SUCCESS" }],
	mergeable: true,
	mergeStateStatus: "CLEAN",
	reviewDecision: "APPROVED",
	additions: 209,
	deletions: 65,
	changedFiles: 9,
	reviewRequests: [],
	assignees: [{ login: "MuseLinn" }],
	labels: [{ name: "bug", color: "d73a4a" }],
	createdAt: "2026-12-01T00:00:00Z",
	updatedAt: "2026-12-06T00:00:00Z",
	...over,
});

const current = pr(57, "fix(desktop): pass a model pick as one provider/id", {
	statusCheckRollup: [
		{ conclusion: "SUCCESS" },
		{ conclusion: "SUCCESS" },
		{ conclusion: "SUCCESS" },
		{ conclusion: "FAILURE" },
	],
});
const detail = {
	...current,
	body: "<!-- CURSOR_AGENT_PR_BODY_BEGIN -->\n\n## What\n\nA model selector now hands its parent one `provider/id`.",
	labels: [{ name: "bug", color: "d73a4a" }],
	reviewers: [{ login: "reviewer-one" }],
	milestone: { title: "v1.0" },
	comments: [],
	reviews: [],
	reviewComments: [],
};

const stubRpc = {
	request(method: string, params?: { cwd?: string; repo?: string }): Promise<unknown> {
		switch (method) {
			case "github.prStatus":
				return Promise.resolve({ pr: current });
			case "github.prs": {
				// Aggregate fan-out is per-repo: ghost/repo fails (its failure must
				// stay a list-area note), other/repo collides on PR number 57.
				if (params?.repo === "ghost/repo") return Promise.resolve({ error: "Could not resolve to a Repository" });
				if (params?.repo === "other/repo") {
					return Promise.resolve({ prs: [pr(57, "other repo pull request fifty-seven")] });
				}
				return Promise.resolve({
					prs: [
						current,
						pr(44, "DRAFT: replace software icons with the approved headset master", { isDraft: true }),
						pr(27, "fix(desktop-app): restore main window on win32 tray click"),
					],
				});
			}
			case "git.status":
				return Promise.resolve({ branch: "cursor/model-pick-identity-5f00", ahead: 0 });
			case "git.branches":
				return Promise.resolve({ branches: ["main", "cursor/model-pick-identity-5f00"] });
			case "github.authStatus":
				return Promise.resolve({ authenticated: true, login: "MuseLinn" });
			case "github.prView":
				return Promise.resolve({ pr: detail });
			case "github.prChecks":
				return Promise.resolve({
					checks: [
						{ name: "lint", bucket: "pass" },
						{ name: "test", bucket: "fail" },
					],
				});
			case "settings.get":
				return Promise.resolve({
					"session.summary.model": "",
					knownRoleIds: ["smol", "tiny"],
					resolvedRoleModels: {
						smol: { id: "gpt-5-mini", provider: "openai" },
						tiny: { id: "haiku-4", provider: "anthropic" },
					},
				});
			case "models.listAvailable":
				return Promise.resolve([
					{ id: "gpt-5-mini", provider: "openai" },
					{ id: "haiku-4", provider: "anthropic" },
				]);
			case "github.repoInfo":
				// Origin slug per project dir: /repo has one, the rest fall back
				// to their directory basename in the picker.
				return Promise.resolve({
					slug: params?.cwd === "/repo" ? "MuseLinn/MusePi" : null,
					host: "github.com",
				});
			default:
				return Promise.resolve({});
		}
	},
};

const scenarios = {
	"pr-board-detail": {
		capture: ".pr-board-probe",
		async render(root: HTMLElement) {
			await mount(
				<div className="pr-board-probe" style={{ width: 1480, height: 760 }}>
					{/* biome-ignore lint/suspicious/noExplicitAny: probe stub, not the product RPC */}
					<PrCenter rpc={stubRpc as any} cwd="/repo" />
				</div>,
				root,
			);
			// The stub resolves on microtasks; wait until the detail lands.
			for (let i = 0; i < 40; i++) {
				if (root.querySelector(".gui-pr-detail-title")) break;
				await new Promise(r => setTimeout(r, 50));
			}
			// Slide the sort thumb: click the by-number row (third in its
			// group) and let the 220ms glide settle before measuring.
			const sortRow = [...root.querySelectorAll<HTMLButtonElement>(".gui-pr-thumb-group .gui-side-panel-row")].find(
				r => r.textContent.trim() === "编号",
			);
			sortRow?.click();
			await new Promise(r => setTimeout(r, 420));
		},
		async measure(body: ParentNode) {
			const detailBody = body.querySelector(".gui-pr-detail-body");
			const sortThumb = body.querySelector<HTMLElement>(".gui-pr-thumb-group .gui-slide-thumb");
			const sortActive = body.querySelector<HTMLElement>(".gui-pr-thumb-group [data-thumb-active]");
			const st = sortThumb?.getBoundingClientRect();
			const sa = sortActive?.getBoundingClientRect();
			return {
				// Settled sort thumb sits on the by-number row (its box), and
				// its travel is a declared transform transition.
				sortThumbDy: st && sa ? Math.round(Math.abs(st.top - sa.top)) : -1,
				sortThumbTransition: sortThumb ? getComputedStyle(sortThumb).transitionProperty : "",
				elements: measure(body, {
					title: ".gui-pr-detail-title",
					rail: ".gui-pr-meta-rail",
					footbar: ".gui-pr-footbar",
					list: ".gui-pr-list",
				}),
				rows: countAll(body, ".gui-pr-list-row"),
				aiGenerate: countAll(body, ".gui-pr-ai-summary-idle button.gui-pbtn"),
				aiModelChip: countAll(body, ".gui-pr-ai-model-chip"),
				checkItems: countAll(body, ".gui-pr-check-item"),
				checkToggles: countAll(body, ".gui-pr-checks-toggle"),
				labelChips: countAll(body, ".gui-pr-label-chip"),
				markerLeaks: detailBody && (detailBody.textContent ?? "").includes("CURSOR_AGENT") ? 1 : 0,
				railHasMilestone: body.querySelector(".gui-pr-meta-rail")?.textContent.includes("v1.0") ? 1 : 0,
			};
		},
		expect: {
			// One-line 20px title: computed line box must clear the old 13px
			// meta-line height by a wide margin, whatever the title wraps to.
			title: { "box.h": { min: 24 } },
			// Open scope: the draft is in the fetch but not in this list.
			rows: 2,
			// AI summary is manual-only: on open there is exactly the
			// generate button and no generated text (and no RPC — the
			// unit test locks the no-call-on-mount half).
			aiGenerate: 1,
			aiModelChip: 1,
			sortThumbDy: { max: 2 },
			sortThumbTransition: "transform, opacity",
			// The flat duplicate rollup list is gone; the single toggle list
			// is the only CI rendering.
			checkItems: 0,
			checkToggles: 1,
			labelChips: 1,
			markerLeaks: 0,
			railHasMilestone: 1,
		},
	},
	/**
	 * Pane layout: the three columns own their scrolls (frames pinned to the
	 * workspace box even when the rail's content is taller than the pane), the
	 * list column keeps its readable floor, and the repo picker shows the
	 * origin slug. A 2000px spacer injected into the rail is the dent: before
	 * the bounded-row fix this stretched the grid row and the whole page
	 * scrolled under the frames.
	 */
	"pr-board-layout": {
		capture: ".pr-board-probe",
		async render(root: HTMLElement) {
			await mount(
				<div className="pr-board-probe" style={{ width: 1480, height: 760 }}>
					{/* biome-ignore lint/suspicious/noExplicitAny: probe stub, not the product RPC */}
					<PrCenter
						rpc={stubRpc as any}
						cwd="/repo"
						repoSlug="MuseLinn/MusePi"
						picker={{
							selection: "MuseLinn/MusePi",
							repos: [{ slug: "MuseLinn/MusePi", dir: "/repo" }],
							locals: ["/local/notes"],
							onSwitch: () => undefined,
						}}
					/>
				</div>,
				root,
			);
			for (let i = 0; i < 40; i++) {
				if (root.querySelector(".gui-pr-detail-title")) break;
				await new Promise(r => setTimeout(r, 50));
			}
			// Picker slug resolves async; wait for the summary face to show it.
			for (let i = 0; i < 40; i++) {
				if (root.querySelector(".gui-pr-repo-picker-trigger")?.textContent.includes("MuseLinn/MusePi")) break;
				await new Promise(r => setTimeout(r, 50));
			}
			// Dent: an over-tall rail (many label chips in real use).
			const rail = root.querySelector(".gui-pr-scope");
			if (rail) {
				const spacer = document.createElement("div");
				spacer.style.height = "2000px";
				spacer.style.flexShrink = "0";
				rail.append(spacer);
			}
			// Open the picker menu and scroll the list inside its own frame
			// (a spacer makes the short stub list overflow like a long one).
			root.querySelector<HTMLElement>(".gui-pr-repo-picker-trigger")?.click();
			const list = root.querySelector<HTMLElement>(".gui-pr-list");
			if (list) {
				const spacer = document.createElement("div");
				spacer.style.height = "2000px";
				spacer.style.flexShrink = "0";
				list.append(spacer);
				list.scrollTop = 80;
			}
			await new Promise(r => setTimeout(r, 420));
		},
		async measure(body: ParentNode) {
			const rect = (sel: string) => body.querySelector(sel)?.getBoundingClientRect();
			const workspace = rect(".gui-pr-workspace");
			const list = rect(".gui-pr-list");
			const detail = rect(".gui-pr-detail-pane");
			const railEl = body.querySelector<HTMLElement>(".gui-pr-scope-tree");
			const listEl = body.querySelector<HTMLElement>(".gui-pr-list");
			const summary = body.querySelector(".gui-pr-repo-picker-trigger");
			const menu = body.querySelector(".gui-pr-repo-picker-menu");
			return {
				elements: measure(body, { list: ".gui-pr-list", rail: ".gui-pr-scope-tree" }),
				// List column keeps the clamp floor at this width.
				listW: list ? Math.round(list.width) : -1,
				// Frames pinned: all three columns share the workspace box height.
				framePinOk:
					workspace && list && detail
						? Math.abs(list.bottom - workspace.bottom) <= 2 && Math.abs(detail.bottom - workspace.bottom) <= 2
							? 1
							: 0
						: -1,
				// The over-tall rail scrolls inside its own frame.
				railScrolls: railEl ? (railEl.scrollHeight > railEl.clientHeight ? 1 : 0) : -1,
				railOverflowY: railEl ? getComputedStyle(railEl).overflowY : "",
				listScrollTop: listEl ? Math.round(listEl.scrollTop) : -1,
				pickerShowsSlug: summary?.textContent.includes("MuseLinn/MusePi") ? 1 : 0,
				pickerGroupCount: countAll(body, ".gui-pr-repo-picker-group"),
				pickerFallbackItem: menu?.textContent.includes("notes") ? 1 : 0,
				rows: countAll(body, ".gui-pr-list-row"),
			};
		},
		expect: {
			listW: { min: 300 },
			framePinOk: 1,
			railScrolls: 1,
			railOverflowY: "auto",
			listScrollTop: { min: 80 },
			pickerShowsSlug: 1,
			pickerGroupCount: 2,
			pickerFallbackItem: 1,
			rows: 2,
		},
	},
	/**
	 * All-repositories aggregate: per-repo fan-out merges rows (PR numbers
	 * collide across repos — selection keys on slug+number), each row carries
	 * its source repo tag, and the failing repo leaves a note above the list
	 * instead of blanking the page.
	 */
	"pr-board-aggregate": {
		// Capture the viewport (not the stage): the repo picker is a portaled
		// floating menu now, mounted beside the stage inside the React root.
		capture: "viewport",
		async render(root: HTMLElement) {
			// The app arms the shared liquid-glass material at boot; the probe
			// must do the same or the portaled menu reads as a 58% tint.
			ensureLiquidGlass();
			await mount(
				<div className="pr-board-probe" style={{ width: 1480, height: 760 }}>
					{/* biome-ignore lint/suspicious/noExplicitAny: probe stub, not the product RPC */}
					<PrCenter
						rpc={stubRpc as any}
						cwd="__all__"
						aggregateRepos={["MuseLinn/MusePi", "other/repo", "ghost/repo"]}
						picker={{
							selection: "__all__",
							repos: [{ slug: "MuseLinn/MusePi", dir: "/repo" }, { slug: "other/repo" }, { slug: "ghost/repo" }],
							locals: ["/local/notes"],
							onSwitch: () => undefined,
						}}
					/>
				</div>,
				root,
			);
			for (let i = 0; i < 40; i++) {
				if (root.querySelector(".gui-pr-aggregate-notes")) break;
				await new Promise(r => setTimeout(r, 50));
			}
			// Open the picker: the screenshot must show all three groups
			// （全部仓库 with count, 仓库， 本地） over the merged list.
			root.querySelector<HTMLElement>(".gui-pr-repo-picker-trigger")?.click();
			await new Promise(r => setTimeout(r, 300));
		},
		async measure(body: ParentNode) {
			const summary = body.querySelector(".gui-pr-repo-picker-trigger");
			return {
				elements: measure(body, { list: ".gui-pr-list" }),
				rows: countAll(body, ".gui-pr-list-row"),
				repoTags: countAll(body, ".gui-pr-row-repo"),
				failureNotes: countAll(body, ".gui-pr-aggregate-note"),
				notesMentionGhost: body.querySelector(".gui-pr-aggregate-notes")?.textContent.includes("ghost/repo")
					? 1
					: 0,
				pickerShowsAll:
					summary?.textContent.includes("全部仓库") || summary?.textContent.includes("All repositories") ? 1 : 0,
				pickerGroupCount: countAll(body, ".gui-pr-repo-picker-group"),
				allRowHasCount: body.querySelector(".gui-pr-repo-picker-menu")?.textContent.includes("· 3") ? 1 : 0,
			};
		},
		expect: {
			// Two repos both carry a #57 (collision handled), one draft scoped out.
			rows: 3,
			repoTags: 3,
			failureNotes: 1,
			notesMentionGhost: 1,
			pickerShowsAll: 1,
			pickerGroupCount: 2,
			allRowHasCount: 1,
		},
	},
	/** Narrow pane (<960px): the list folds into its popup and the detail
	 *  takes the full width — the list column floor is never squeezed. */
	"pr-board-narrow": {
		capture: ".pr-board-probe",
		async render(root: HTMLElement) {
			await mount(
				<div className="pr-board-probe" style={{ width: 860, height: 760 }}>
					{/* biome-ignore lint/suspicious/noExplicitAny: probe stub, not the product RPC */}
					<PrCenter rpc={stubRpc as any} cwd="/repo" />
				</div>,
				root,
			);
			for (let i = 0; i < 40; i++) {
				if (root.querySelector(".gui-pr-detail-title")) break;
				await new Promise(r => setTimeout(r, 50));
			}
			await new Promise(r => setTimeout(r, 300));
		},
		async measure(body: ParentNode) {
			const detail = body.querySelector(".gui-pr-detail-pane")?.getBoundingClientRect();
			return {
				elements: measure(body, { detail: ".gui-pr-detail-pane" }),
				listToggles: countAll(body, ".gui-pr-list-toggle"),
				detailW: detail ? Math.round(detail.width) : -1,
			};
		},
		expect: {
			listToggles: 1,
			detailW: { min: 800 },
		},
	},
	/** Expanded saved-view form in the 208px rail + mixed bulk dock (open + merged). */
	"pr-board-saved-view-and-bulk": {
		capture: ".pr-board-probe",
		async render(root: HTMLElement) {
			localStorage.setItem("musepi-gui-prcenter-pr-scope:/repo", "all");
			const mixedRpc = {
				request(method: string, params?: { cwd?: string; repo?: string }): Promise<unknown> {
					if (method === "github.prs") {
						return Promise.resolve({
							prs: [
								pr(138, "fix(ci): remaining workflow failures", {
									state: "MERGED",
									author: { login: "musepibot[bot]" },
								}),
								pr(132, "Bring Android mobile to feature parity", { isDraft: true }),
								pr(135, "feat(composer): render live Markdown", { isDraft: true }),
								pr(136, "Keep right-panel browser drags smooth"),
							],
						});
					}
					return stubRpc.request(method, params);
				},
			};
			await mount(
				<div className="pr-board-probe" style={{ width: 1480, height: 760 }}>
					{/* biome-ignore lint/suspicious/noExplicitAny: probe stub, not the product RPC */}
					<PrCenter rpc={mixedRpc as any} cwd="/repo" />
				</div>,
				root,
			);
			for (let i = 0; i < 40; i++) {
				if (root.querySelector(".gui-pr-detail-title")) break;
				await new Promise(r => setTimeout(r, 50));
			}
			// Expand the saved-view form in the left rail.
			root.querySelector<HTMLButtonElement>(".gui-pr-save-view-btn")?.click();
			// Check 3 mixed PRs (#138 MERGED, #132 OPEN draft, #135 OPEN draft).
			const checks = [...root.querySelectorAll<HTMLElement>(".gui-pr-row-check-host")];
			checks[0]?.click();
			checks[1]?.click();
			checks[2]?.click();
			await new Promise(r => setTimeout(r, 380));
		},
		async measure(body: ParentNode) {
			const rail = body.querySelector(".gui-pr-scope-tree")?.getBoundingClientRect();
			const saveForm = body.querySelector(".gui-pr-save-view-form")?.getBoundingClientRect();
			const saveInput = body.querySelector(".gui-pr-save-view-input")?.getBoundingClientRect();
			const dock = body.querySelector(".gui-pr-bulk")?.getBoundingClientRect();
			const listShell = body.querySelector(".gui-pr-list-shell")?.getBoundingClientRect();
			const dockText = body.querySelector(".gui-pr-bulk")?.textContent ?? "";
			return {
				saveFormFitsRail:
					rail && saveInput && saveForm && saveInput.right <= rail.right && saveForm.right <= rail.right ? 1 : 0,
				dockFitsList: dock && listShell && dock.right <= listShell.right + 1 ? 1 : 0,
				dockHasBreakdown: dockText.includes("3") && dockText.includes("2") && dockText.includes("1") ? 1 : 0,
				dockHeight: dock ? Math.round(dock.height) : -1,
			};
		},
		expect: {
			saveFormFitsRail: 1,
			dockFitsList: 1,
			dockHasBreakdown: 1,
			dockHeight: { max: 76 },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
