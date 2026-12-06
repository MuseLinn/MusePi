/**
 * How tool calls read in the transcript, side by side.
 *
 * The complaint is concrete: every row renders as `name(argument)`, which is the
 * shape of a program call, not of something that happened. In a transcript a
 * person scrolls, `bash(ls -la)` and `learn(用户要求…)` both parse as code being
 * invoked, so the eye skips them — which is the opposite of what a status line
 * should do.
 *
 * The reference clients settle this differently and consistently: a row states
 * WHAT HAPPENED ("Ran a command", "Messaged <bot>", "Memory updated") and the
 * argument follows as a quiet detail, never as a parenthesised parameter. Where a
 * tool has no dedicated row they render nothing at all rather than a generic
 * `tool(args)` line.
 *
 * This scenario renders several real renderers through the real `ToolView` so the
 * current treatment can be looked at rather than argued about.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";
import { ToolView } from "../../../../packages/client-core/src/tool-render/ToolView";

interface Sample {
	id: string;
	name: string;
	args: unknown;
	result: unknown;
}

const SAMPLES: Sample[] = [
	{
		id: "learn",
		name: "learn",
		args: { memory: "用户要求做 UI 前先查仓库里已有的规范组件并复用。", scope: "thread" },
		result: { content: [{ type: "text", text: "Lesson saved to learned.md." }] },
	},
	{
		id: "bash",
		name: "bash",
		args: { command: "ls -la packages/coding-agent/src" },
		result: { content: [{ type: "text", text: "total 48\ndrwxr-xr-x 24" }] },
	},
	{
		id: "read",
		name: "read",
		args: { file_path: "packages/coding-agent/src/daemon/server.ts", limit: 120 },
		result: { content: [{ type: "text", text: "…" }] },
	},
	{
		id: "edit",
		name: "edit",
		args: { file_path: "packages/coding-agent/src/config/settings-schema.ts" },
		result: { content: [{ type: "text", text: "Updated" }] },
	},
	// The labels that were nouns until this change. A row that read `看板 · 3 列`
	// named an object; `查看看板 · 3 列` states something that happened.
	{
		id: "board",
		name: "board",
		args: { op: "list" },
		result: { content: [{ type: "text", text: "3 columns" }] },
	},
	{
		id: "debug",
		name: "debug",
		args: { action: "launch" },
		result: { content: [{ type: "text", text: "started" }] },
	},
	{
		id: "knowledge",
		name: "knowledge",
		args: { query: "审批矩阵" },
		result: { content: [{ type: "text", text: "2 hits" }] },
	},
];

function gallery(): React.ReactNode {
	return (
		<div style={{ padding: 14, background: "var(--bg)", width: 780 } as CSSProperties}>
			{SAMPLES.map(sample => (
				<div key={sample.id} style={{ marginBottom: 10 } as CSSProperties}>
					<div className="tv-faint" style={{ fontSize: 10, marginBottom: 2 } as CSSProperties}>
						{sample.name}
					</div>
					<ToolView name={sample.name} args={sample.args} result={sample.result as never} />
				</div>
			))}
		</div>
	);
}

const scenarios = {
	"tool-call-shape": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(gallery(), root);
		},
		async measure(body: ParentNode) {
			const heads = [...body.querySelectorAll<HTMLElement>(".tv-head")];
			const rows = heads.map(head => {
				const name = head.querySelector<HTMLElement>(".tv-name")?.textContent ?? "";
				const sum = head.querySelector<HTMLElement>(".tv-sum")?.textContent ?? "";
				const parens = head.querySelectorAll(".tv-arg-paren").length;
				return { name, sum: sum.trim().slice(0, 40), parens, text: (head.textContent ?? "").trim().slice(0, 60) };
			});
			return {
				rowCount: rows.length,
				// The smoking gun: how many rows read as `name(arg)`.
				parenRows: rows.filter(row => row.parens > 0).length,
				rows,
			};
		},
		expect: {
			rowCount: 7,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
