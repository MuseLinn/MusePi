/**
 * Bot-chat message reactions (W372 + W440):
 * 1. `bot-reactions-server` — server reactions render aggregated chips
 *    (emoji + count, mine highlighted) in a floating dock at the message
 *    body's bottom-right corner, never inside the hover action row; the
 *    picker toggles route to the host handler.
 * 2. `bot-reactions-legacy` — without the server projection the legacy
 *    localStorage picks still render in the dock and toggle locally.
 * 3. `bot-reactions-both-sides` — selected chips dock at the bottom-right of
 *    BOTH the user bubble and the assistant bubble.
 * 4. `bot-reactions-none` — with no reactions there is no dock, no clearance
 *    class and no placeholder; the hover controls stay in `.tr-actions`.
 */
import { Transcript } from "@musepi/client-core/src/components/transcript/Transcript";
import type { SessionEntry } from "@musepi/pi-wire";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

const laneEntries = [
	{
		type: "message",
		id: "bp-u1",
		parentId: null,
		timestamp: "2026-01-15T10:00:00.000Z",
		message: { role: "user", content: [{ type: "text", text: "设计稿结论落地了吗？" }] },
	},
	{
		type: "message",
		id: "bp-a1",
		parentId: "bp-u1",
		timestamp: "2026-01-15T10:01:00.000Z",
		message: {
			role: "assistant",
			content: [{ type: "text", text: "已经按裁决改完，结论见附件。" }],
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

let toggled: string[] = [];

function frame(withServer: boolean, bothSides = false) {
	const reactions =
		bothSides && withServer
			? new Map([
					["bp-u1", [{ emoji: "🔥", by: "user" }]],
					[
						"bp-a1",
						[
							{ emoji: "👍", by: "user" },
							{ emoji: "❤️", by: "hagen", name: "Hagen" },
							{ emoji: "❤️", by: "leo", name: "Leo" },
						],
					],
				])
			: withServer
				? new Map([
						[
							"bp-a1",
							[
								{ emoji: "👍", by: "user" },
								{ emoji: "❤️", by: "hagen", name: "Hagen" },
								{ emoji: "❤️", by: "leo", name: "Leo" },
							],
						],
					])
				: undefined;
	return (
		<div className="gui-transcript" style={{ width: 720, padding: "12px 20px" }}>
			{/* Probe-only: keep the hover action row painted so the before/after
			 * frames show what the row carries; opacity never affects layout or
			 * the dock/clearance measurements. */}
			<style>{".tr-root .tr-row--botchat .tr-actions { opacity: 1 !important; }"}</style>
			<div className="tr-root" data-message-layout="bubble">
				<Transcript
					entries={laneEntries}
					branchEntries={laneEntries}
					stream={null}
					streamDone={true}
					activeTools={new Map()}
					working={false}
					sessionKey="probe-session"
					botChat
					onQuote={() => {}}
					serverReactions={reactions}
					onToggleReaction={
						withServer
							? (sessionId, entryId, emoji) => {
									toggled.push(`${sessionId}:${entryId}:${emoji}`);
								}
							: undefined
					}
				/>
			</div>
		</div>
	);
}

function chips(body: ParentNode) {
	return [...body.querySelectorAll<HTMLElement>("[data-bot-reaction-chip]")].map(el => ({
		emoji: el.dataset.botReactionChip,
		text: el.textContent?.trim() ?? "",
		mine: el.classList.contains("tr-bot-react--on"),
	}));
}

function rowDock(row: HTMLElement | null) {
	if (!row) return { rowFound: false };
	const body = row.querySelector<HTMLElement>(".tr-body");
	const actions = row.querySelector<HTMLElement>(".tr-actions");
	const dock = row.querySelector<HTMLElement>("[data-bot-reaction-dock]");
	const rowBox = row.getBoundingClientRect();
	const bodyBox = body?.getBoundingClientRect();
	const dockBox = dock?.getBoundingClientRect();
	const actionsBox = actions?.getBoundingClientRect();
	return {
		rowFound: true,
		dockExists: dock !== null,
		dockInBody: Boolean(body && dock && body.contains(dock)),
		dockInActions: Boolean(actions && dock && actions.contains(dock)),
		chipInActions: row.querySelector(".tr-actions [data-bot-reaction-chip]") !== null,
		hasReactionsClass: row.classList.contains("tr-row--has-reactions"),
		selectedChips: row.querySelectorAll("[data-bot-reaction-chip]").length,
		quickPicks: row.querySelectorAll("[data-bot-reaction-emoji]").length,
		reactionButtons: row.querySelectorAll("[data-bot-reaction-button]").length,
		dockRightOverhang: dockBox && bodyBox ? Math.round(dockBox.right - bodyBox.right) : null,
		dockBottomOverhang: dockBox && bodyBox ? Math.round(dockBox.bottom - bodyBox.bottom) : null,
		dockInsideRowRight: dockBox ? Math.round(rowBox.right - dockBox.right) : null,
		actionsTopMinusDockBottom: dockBox && actionsBox ? Math.round(actionsBox.top - dockBox.bottom) : null,
		actionsClearOfDock: Boolean(dockBox && actionsBox && actionsBox.top >= dockBox.bottom),
		actionsOpacity: actions ? getComputedStyle(actions).opacity : null,
		dockVisibility: dock ? getComputedStyle(dock).visibility : null,
		dockOpacity: dock ? getComputedStyle(dock).opacity : null,
		chipHeight: dock?.querySelector<HTMLElement>("[data-bot-reaction-chip]")?.getBoundingClientRect().height ?? null,
	};
}

function metrics(body: ParentNode) {
	const assistant = rowDock(body.querySelector<HTMLElement>(".tr-row--assistant"));
	const user = rowDock(body.querySelector<HTMLElement>(".tr-row--user"));
	return {
		chips: chips(body),
		...assistant,
		userDockExists: user.dockExists ?? false,
		userDockInBody: user.dockInBody ?? false,
		userDockInActions: user.dockInActions ?? false,
		userDockRightOverhang: user.dockRightOverhang ?? null,
		userDockBottomOverhang: user.dockBottomOverhang ?? null,
		userActionsClearOfDock: user.actionsClearOfDock ?? false,
		userReactionsClass: user.hasReactionsClass ?? false,
	};
}

export default {
	"bot-reactions-server": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			toggled.length = 0;
			await mount(frame(true), root);
			await new Promise(resolve => setTimeout(resolve, 250));
			// Open the full panel on the assistant row (the second row), then
			// pick 😂 from THAT row's quick controls so the server handler is
			// the one exercised (the first row is the user's own message).
			root.querySelectorAll<HTMLElement>("[data-bot-reaction-button]")[1]?.click();
			await new Promise(resolve => setTimeout(resolve, 200));
			root.querySelector<HTMLElement>(".tr-row--assistant [data-bot-reaction-emoji='😂']")?.click();
			await new Promise(resolve => setTimeout(resolve, 150));
		},
		async measure(body: ParentNode) {
			return { ...metrics(body), toggled: [...toggled] };
		},
		expect: {
			chips: [
				{ emoji: "👍", text: "👍", mine: true },
				{ emoji: "❤️", text: "❤️2", mine: false },
			],
			toggled: ["probe-session:bp-a1:😂"],
			dockInBody: true,
			dockInActions: false,
			chipInActions: false,
			hasReactionsClass: true,
			selectedChips: 2,
			quickPicks: 7,
			reactionButtons: 1,
			// Slightly overhangs the bubble's bottom-right corner (W440).
			dockRightOverhang: { min: 2, max: 8 },
			dockBottomOverhang: { min: 6, max: 12 },
			actionsClearOfDock: true,
			actionsTopMinusDockBottom: { min: 0 },
			dockVisibility: "visible",
			dockOpacity: "1",
			chipHeight: { min: 20, max: 28 },
			userDockExists: false,
			userReactionsClass: false,
		},
	},
	"bot-reactions-legacy": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			try {
				localStorage.setItem(
					"musepi.botReactions.v2",
					JSON.stringify({ "probe-session:bp-a1": ["🙏"] }),
				);
			} catch {}
			await mount(frame(false), root);
			await new Promise(resolve => setTimeout(resolve, 250));
		},
		async measure(body: ParentNode) {
			return metrics(body);
		},
		expect: {
			chips: [{ emoji: "🙏", text: "🙏", mine: true }],
			dockInBody: true,
			dockInActions: false,
			chipInActions: false,
			hasReactionsClass: true,
			selectedChips: 1,
			actionsClearOfDock: true,
			dockRightOverhang: { min: 2, max: 8 },
			dockBottomOverhang: { min: 6, max: 12 },
			userDockExists: false,
			userReactionsClass: false,
		},
	},
	"bot-reactions-both-sides": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			toggled.length = 0;
			await mount(frame(true, true), root);
			await new Promise(resolve => setTimeout(resolve, 250));
		},
		async measure(body: ParentNode) {
			return metrics(body);
		},
		expect: {
			chips: [
				{ emoji: "🔥", text: "🔥", mine: true },
				{ emoji: "👍", text: "👍", mine: true },
				{ emoji: "❤️", text: "❤️2", mine: false },
			],
			// The assistant metrics live at top level; user metrics below.
			dockInBody: true,
			dockInActions: false,
			hasReactionsClass: true,
			actionsClearOfDock: true,
			dockRightOverhang: { min: 2, max: 8 },
			dockBottomOverhang: { min: 6, max: 12 },
			// The user bubble carries its own dock at its own bottom-right.
			userDockExists: true,
			userDockInBody: true,
			userDockInActions: false,
			userReactionsClass: true,
			userActionsClearOfDock: true,
			userDockRightOverhang: { min: 2, max: 8 },
			userDockBottomOverhang: { min: 6, max: 12 },
		},
	},
	"bot-reactions-none": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			try {
				localStorage.removeItem("musepi.botReactions.v2");
			} catch {}
			await mount(frame(false), root);
			await new Promise(resolve => setTimeout(resolve, 250));
		},
		async measure(body: ParentNode) {
			return metrics(body);
		},
		expect: {
			chips: [],
			dockExists: false,
			dockInBody: false,
			dockInActions: false,
			hasReactionsClass: false,
			selectedChips: 0,
			quickPicks: 7,
			reactionButtons: 1,
			userDockExists: false,
			userReactionsClass: false,
		},
	},
} satisfies Record<string, GuiScenario>;
