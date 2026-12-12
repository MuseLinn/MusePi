/**
 * The issues subtab of the PR/issue board, rendered from the REAL
 * PrCenter against a stub RPC (companion to pr-board.tsx, which covers
 * the PR subtab). The issues detail shares the PR detail's layout
 * language — big title, byline, actions up top, body card, metadata
 * rail — and this scene is what keeps that claim honest instead of
 * assumed from shared class names.
 */
import type { GuiScenario } from "../gui-probe-helpers";
import { countAll, measure, mount } from "../gui-probe-helpers";
import { PrCenter } from "../../src/plugins/pr-board/pr-center";

const issue = (number: number, title: string, over: Record<string, unknown> = {}) => ({
	number,
	title,
	state: "OPEN",
	author: { login: "JSJ189" },
	labels: [{ name: "bug", color: "d73a4a" }],
	updatedAt: "2026-12-05T00:00:00Z",
	url: `https://github.com/MuseLinn/MusePi/issues/${number}`,
	comments: [{}],
	...over,
});

const detail = {
	...issue(12, "Tray click does not restore the main window on win32"),
	body: "<!-- AGENT_MARKER -->\n\nSteps:\n\n1. Launch\n2. Click tray icon",
	assignees: [{ login: "MuseLinn" }],
	comments: [],
	createdAt: "2026-12-01T00:00:00Z",
	updatedAt: "2026-12-05T00:00:00Z",
	closedAt: null,
	milestone: { title: "v0.9" },
};

const stubRpc = {
	request(method: string): Promise<unknown> {
		switch (method) {
			case "github.issues":
				return Promise.resolve({
					issues: [detail, issue(9, "Rename <system-conventions> to <conventions> for prompts")],
				});
			case "github.issueView":
				return Promise.resolve({ issue: detail });
			default:
				return Promise.resolve({});
		}
	},
};

async function waitFor(root: HTMLElement, selector: string): Promise<void> {
	for (let i = 0; i < 40; i++) {
		if (root.querySelector(selector)) return;
		await new Promise(r => setTimeout(r, 50));
	}
}

const scenarios = {
	"pr-board-issues": {
		capture: ".pr-board-issues-probe",
		async render(root: HTMLElement) {
			await mount(
				<div className="pr-board-issues-probe" style={{ width: 1480, height: 760 }}>
					{/* biome-ignore lint/suspicious/noExplicitAny: probe stub, not the product RPC */}
					<PrCenter rpc={stubRpc as any} cwd="/repo" />
				</div>,
				root,
			);
			// Switch to the issues subtab (second pane tab), then let its
			// list + detail land.
			root.querySelectorAll<HTMLButtonElement>(".gui-pane-subtab")[1]?.click();
			await waitFor(root, ".gui-pr-detail-title");
		},
		async measure(body: ParentNode) {
			const detailBody = body.querySelector(".gui-pr-detail-body");
			return {
				elements: measure(body, {
					title: ".gui-pr-detail-title",
					rail: ".gui-pr-meta-rail",
					footbar: ".gui-pr-footbar",
				}),
				rows: countAll(body, ".gui-pr-list-row"),
				aiGenerate: countAll(body, ".gui-pr-ai-summary button"),
				railLabels: countAll(body, ".gui-pr-meta-rail .gui-issue-label"),
				markerLeaks: detailBody && (detailBody.textContent ?? "").includes("AGENT_MARKER") ? 1 : 0,
				railHasMilestone: body.querySelector(".gui-pr-meta-rail")?.textContent.includes("v0.9") ? 1 : 0,
			};
		},
		expect: {
			title: { "box.h": { min: 24 } },
			rows: 2,
			aiGenerate: 1,
			railLabels: 1,
			markerLeaks: 0,
			railHasMilestone: 1,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
