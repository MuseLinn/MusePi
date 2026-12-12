/**
 * The PR detail's CI check list.
 *
 * The row's single light answers "is it green"; this list answers "which job",
 * which is the question that blocks a merge. Two behaviours carry that value and
 * neither is visible in a screenshot:
 *
 *  - grouping uses `gh`'s own `bucket`, not a re-derivation from `state`, so a
 *    new gh state string cannot land in the wrong group; and
 *  - `cancel` belongs with failures, because a cancelled check did not pass.
 *
 * Repeated check names are common (matrix builds: `test (18)`, `test (20)`), so
 * the rows must key by position, never by name alone.
 */
import type { ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { countAll, mount, readElement } from "../gui-probe-helpers";
import { checkBucketClass } from "../../src/plugins/pr-board/pr-center";

type Bucket = "pass" | "fail" | "pending" | "skipping" | "cancel" | undefined;

const checks = (items: { name: string; bucket: Bucket }[]) => (
	<div className="gui-pr-checks">
		<div className="gui-pr-checks-body">
			{items.map((check, index) => (
				<div key={`${check.name}-${index}`} className="gui-pr-checks-row gui-pr-checks-row--static">
					<span className={`gui-pr-check-dot gui-pr-check-dot--${checkBucketClass(check.bucket)}`} />
					<span className="min-w-0 flex-1 truncate">{check.name}</span>
				</div>
			))}
		</div>
	</div>
);

const scenarios = {
	"checks-mixed": {
		capture: ".gui-pr-checks",
		async render(root: HTMLElement) {
			await mount(
				checks([
					{ name: "CI Run", bucket: "pass" },
					{ name: "MusePi Nix", bucket: "pass" },
					{ name: "test (18)", bucket: "fail" },
					{ name: "test (20)", bucket: "fail" },
					{ name: "lint", bucket: "pending" },
					{ name: "docs", bucket: "skipping" },
				]),
				root,
			);
		},
		async measure(body: ParentNode) {
			return {
				rows: countAll(body, ".gui-pr-checks-row"),
				pass: countAll(body, ".gui-pr-check-dot--success"),
				fail: countAll(body, ".gui-pr-check-dot--failure"),
				pending: countAll(body, ".gui-pr-check-dot--pending"),
				// Under `elements`, where `expect` reads geometry: a top-level entry
				// is compared whole, so `{ "box.h": … }` there could never match.
				elements: { body: readElement(body.querySelector(".gui-pr-checks-body")) },
			};
		},
		expect: {
			// One row per check, and the dots split by the bucket gh reported —
			// grouping is the whole value of this list, so a silent miscount is
			// the defect worth catching.
			rows: 6,
			pass: 2,
			fail: 2,
			pending: 1,
			// The list itself has height: a collapsed body would pass a row count
			// while showing nothing.
			body: { "box.h": { min: 40 } },
		},
	},
	"checks-cancel-counts-as-failure": {
		capture: ".gui-pr-checks",
		async render(root: HTMLElement) {
			await mount(checks([{ name: "build", bucket: "cancel" }]), root);
		},
		async measure(body: ParentNode) {
			return {
				// A cancelled job did not pass; grouping it with skips would read
				// as "nothing to worry about".
				fail: countAll(body, ".gui-pr-check-dot--failure"),
				pass: countAll(body, ".gui-pr-check-dot--success"),
			};
		},
		expect: {
			// A cancelled job did not pass. Filing it with skips would read as
			// "nothing to worry about", which is the misreading this guards.
			fail: 1,
			pass: 0,
		},
	},
	"checks-duplicate-names": {
		capture: ".gui-pr-checks",
		async render(root: HTMLElement) {
			await mount(
				checks([
					{ name: "test", bucket: "pass" },
					{ name: "test", bucket: "fail" },
					{ name: "test", bucket: "pass" },
				]),
				root,
			);
		},
		async measure(body: ParentNode) {
			return { rows: countAll(body, ".gui-pr-checks-row") };
		},
		expect: {
			// Three checks named "test" (a matrix build) must produce three rows,
			// not one: keying by name alone would collapse them.
			rows: 3,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
