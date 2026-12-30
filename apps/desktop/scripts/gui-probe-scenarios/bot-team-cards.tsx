/**
 * The bot team's tool cards: discovery, creation, group posting and the
 * private message/profile pair, rendered through the real `ToolView`.
 *
 * These tools answer with one JSON text block, which the generic card dumped
 * raw — and in the bot lane a failed call is shown on purpose even with tool
 * cards hidden, so a refusal arrived as a wall of braces. The dedicated
 * renderer names the target in the summary and parses the result into rows;
 * this pins that every verb resolves to it (a registry miss falls back to the
 * generic card and the summary goes back to `name({...})`).
 */
import type { CSSProperties } from "react";
import { ToolView } from "../../../../packages/client-core/src/tool-render/ToolView";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

interface Sample {
	id: string;
	name: string;
	args: unknown;
	result: unknown;
}

const json = (value: unknown) => ({ content: [{ type: "text", text: JSON.stringify(value, null, 2) }] });

const SAMPLES: Sample[] = [
	{
		id: "list",
		name: "list_bots",
		args: {},
		result: json({
			ok: true,
			self: "chief",
			canCreate: true,
			bots: [
				{ id: "chief", name: "Chief", title: "Lead", main: true, self: true },
				{ id: "writer", name: "Writer", title: "画师" },
			],
			groups: [
				{
					id: "design",
					name: "Design",
					memberIds: ["chief", "writer"],
					memberNames: ["Chief", "Writer"],
					responderKind: "member",
				},
			],
		}),
	},
	{
		id: "create-refused",
		name: "create_bot",
		args: { name: "Coder" },
		result: json({
			ok: false,
			error: 'only the main bot (Chief, id "chief") can create bots; ask it with message_bot (mode "ask") and state exactly what to create',
		}),
	},
	{
		id: "create-group",
		name: "create_group",
		args: { members: ["Writer"] },
		result: json({
			ok: true,
			group: { groupId: "chief-writer", name: "Chief、Writer", memberIds: ["chief", "writer"] },
			hint: "nothing has been posted yet; use post_to_group to start the conversation",
		}),
	},
	{
		id: "post",
		name: "post_to_group",
		args: { group: "Design", message: "画一张发布图" },
		result: json({
			ok: true,
			group: { id: "design", name: "Design" },
			spoke: [{ botId: "writer", name: "Writer", text: "画好了，放在工作目录的 out/ 里。" }],
			failed: [],
		}),
	},
	{
		id: "message",
		name: "message_bot",
		args: { to: "Writer", mode: "ask", message: "封面用什么尺寸？" },
		result: json({
			ok: true,
			to: { botId: "writer", name: "Writer" },
			mode: "ask",
			woke: true,
			reply: "1200×630，留出标题安全区。",
		}),
	},
	{
		id: "profile",
		name: "manage_bot_profile",
		args: { action: "get" },
		result: json({
			ok: true,
			id: "chief",
			name: "Chief",
			avatar: "orbs",
			color: "#2563eb",
			persona: { identity: "", soul: "", user: "" },
			families: [],
			styles: {},
			colors: [],
		}),
	},
];

function gallery(): React.ReactNode {
	return (
		<div style={{ padding: 14, background: "var(--bg)", width: 560 } as CSSProperties}>
			{SAMPLES.map(sample => (
				<div key={sample.id} style={{ marginBottom: 10 } as CSSProperties}>
					<ToolView name={sample.name} args={sample.args} result={sample.result as never} />
				</div>
			))}
		</div>
	);
}

const scenarios = {
	"bot-team-cards": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(gallery(), root);
		},
		async measure(body: ParentNode) {
			const heads = [...body.querySelectorAll<HTMLElement>(".tv-head")];
			const rows = heads.map(head => {
				const name = head.querySelector<HTMLElement>(".tv-name")?.textContent ?? "";
				const sum = (head.querySelector<HTMLElement>(".tv-sum")?.textContent ?? "").trim();
				return { name, sum, parens: head.querySelectorAll(".tv-arg-paren").length };
			});
			return {
				rowCount: rows.length,
				// A registry miss falls back to the generic card, whose summary is
				// the raw argument digest — braces or a parenthesised call.
				parenRows: rows.filter(row => row.parens > 0).length,
				jsonSummaries: rows.filter(row => row.sum.includes("{")).length,
				emptySummaries: rows.filter(row => row.sum === "").length,
				rows,
			};
		},
		expect: {
			rowCount: 6,
			parenRows: 0,
			jsonSummaries: 0,
			emptySummaries: 0,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
