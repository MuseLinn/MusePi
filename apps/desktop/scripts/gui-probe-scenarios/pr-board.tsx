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
import type { GuiScenario } from "../gui-probe-helpers";
import { countAll, measure, mount } from "../gui-probe-helpers";
import { PrCenter } from "../../src/plugins/pr-board/pr-center";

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
	request(method: string): Promise<unknown> {
		switch (method) {
			case "github.prStatus":
				return Promise.resolve({ pr: current });
			case "github.prs":
				return Promise.resolve({
					prs: [
						current,
						pr(44, "DRAFT: replace software icons with the approved headset master", { isDraft: true }),
						pr(27, "fix(desktop-app): restore main window on win32 tray click"),
					],
				});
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
				aiGenerate: countAll(body, ".gui-pr-ai-summary button"),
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
} satisfies Record<string, GuiScenario>;

export default scenarios;
