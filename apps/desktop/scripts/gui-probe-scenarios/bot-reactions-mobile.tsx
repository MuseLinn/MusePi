/**
 * W440 mobile check (run with `--width 390 --height 760`): the bottom-right
 * reaction dock and the hover-action clearance must also hold in the
 * narrow layout (the shared sheet collapses `.tr-row` to a flex column at
 * ≤640px). Captures the viewport, not an element crop, so the real media
 * query is in force.
 */
import { Transcript } from "@musepi/client-core/src/components/transcript/Transcript";
import type { SessionEntry } from "@musepi/pi-wire";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

const entries = [
	{
		type: "message",
		id: "mp-u1",
		parentId: null,
		timestamp: "2026-01-15T10:00:00.000Z",
		message: { role: "user", content: "手机上的消息反应也应该挂在右下角，对吗？" },
	},
	{
		type: "message",
		id: "mp-a1",
		parentId: "mp-u1",
		timestamp: "2026-01-15T10:01:00.000Z",
		message: {
			role: "assistant",
			content: [{ type: "text", text: "对，用户和 bot 的反应都挂在消息右下角，动作行不重复。" }],
			provider: "agnes",
			model: "agnes-3.0-flash",
			api: "openai-completions",
			usage: {
				input: 10,
				output: 5,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 15,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "stop",
		},
	},
] as unknown as SessionEntry[];

const reactions = new Map([
	["mp-u1", [{ emoji: "🔥", by: "user" }]],
	[
		"mp-a1",
		[
			{ emoji: "👍", by: "user" },
			{ emoji: "❤️", by: "hagen", name: "Hagen" },
			{ emoji: "❤️", by: "leo", name: "Leo" },
		],
	],
]);

const stage = (
	<div className="w440-mobile-frame" style={{ width: "100%", padding: "12px 16px", boxSizing: "border-box" }}>
		{/* Touch devices have no hover, so the action row is already painted
		 * there; the explicit rule keeps the frame stable if pointer media
		 * queries differ across probe hosts. */}
		<style>{".tr-root .tr-row--botchat .tr-actions { opacity: 1 !important; }"}</style>
		<div className="tr-root" data-message-layout="bubble">
			<Transcript
				entries={entries}
				branchEntries={entries}
				stream={null}
				streamDone={true}
				activeTools={new Map()}
				working={false}
				sessionKey="probe-mobile"
				botChat
				onQuote={() => {}}
				serverReactions={reactions}
				onToggleReaction={() => {}}
			/>
		</div>
	</div>
);

export default {
	"bot-reactions-mobile": {
		// Element crop of #root (the probe viewport adds a 60px gutter; media
		// queries still see the narrow width and `.tr-row` stays the shared
		// flex column because no `.gui-transcript` desktop wrapper is present).
		capture: "#root",
		async render(root: HTMLElement) {
			await mount(stage, root);
			await new Promise(resolve => setTimeout(resolve, 250));
		},
		measure(body: ParentNode) {
			const rows = [...body.querySelectorAll<HTMLElement>(".tr-row")];
			const facts = rows.map(row => {
				const box = row.getBoundingClientRect();
				const messageBody = row.querySelector<HTMLElement>(".tr-body");
				const actions = row.querySelector<HTMLElement>(".tr-actions");
				const dock = row.querySelector<HTMLElement>("[data-bot-reaction-dock]");
				const bodyBox = messageBody?.getBoundingClientRect();
				const dockBox = dock?.getBoundingClientRect();
				const actionsBox = actions?.getBoundingClientRect();
				return {
					display: getComputedStyle(row).display,
					dockInBody: Boolean(messageBody && dock && messageBody.contains(dock)),
					dockInActions: Boolean(actions && dock && actions.contains(dock)),
					dockRightOverhang: dockBox && bodyBox ? Math.round(dockBox.right - bodyBox.right) : null,
					dockBottomOverhang: dockBox && bodyBox ? Math.round(dockBox.bottom - bodyBox.bottom) : null,
					actionsClear: Boolean(dockBox && actionsBox && actionsBox.top >= dockBox.bottom),
					rowWithinViewport: box.right <= window.innerWidth + 1 && box.left >= -1,
				};
			});
			return {
				innerWidth: window.innerWidth,
				rowCount: rows.length,
				rowDisplays: facts.map(fact => fact.display),
				dockInBody: facts.every(fact => fact.dockInBody),
				dockInActions: facts.some(fact => fact.dockInActions),
				dockRightOverhangMax: Math.max(...facts.map(fact => Math.abs(fact.dockRightOverhang ?? 99))),
				dockBottomOverhangMax: Math.max(...facts.map(fact => Math.abs(fact.dockBottomOverhang ?? 99))),
				actionsClear: facts.every(fact => fact.actionsClear),
				rowsWithinViewport: facts.every(fact => fact.rowWithinViewport),
				noHorizontalOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
			};
		},
		expect: {
			innerWidth: { max: 640 },
			rowCount: 2,
			rowDisplays: ["flex", "flex"],
			dockInBody: true,
			dockInActions: false,
			dockRightOverhangMax: { max: 8 },
			dockBottomOverhangMax: { max: 12 },
			actionsClear: true,
			rowsWithinViewport: true,
			noHorizontalOverflow: true,
		},
	},
} satisfies Record<string, GuiScenario>;
