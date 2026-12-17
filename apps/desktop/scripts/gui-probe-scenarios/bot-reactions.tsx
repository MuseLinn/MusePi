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
import { setLocale } from "@musepi/client-locale";
import { Transcript } from "@musepi/client-core/src/components/transcript/Transcript";
import { initTooltips } from "@musepi/client-core/src/lib/tooltips";
import type { SessionEntry } from "@musepi/pi-wire";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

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
	const chipEls = dock ? [...dock.querySelectorAll<HTMLElement>("[data-bot-reaction-chip]")] : [];
	// First chip = top line (must sit on the bubble); last chip = bottom line
	// (must hang past it). One row is both; a wrapped dock spans the edge.
	const chip = chipEls.at(-1) ?? null;
	const firstChip = chipEls[0] ?? null;
	const firstChipBox = firstChip?.getBoundingClientRect();
	const rowBox = row.getBoundingClientRect();
	const bodyBox = body?.getBoundingClientRect();
	// The bubble surface itself (the dock is now in flow inside .tr-body, so
	// the body box already includes the dock's height; the bubble edge is the
	// message surface the pill has to straddle).
	const bubble = body?.querySelector<HTMLElement>(":scope > :is(.tr-md, .tr-prose, .tr-markdown, .tr-text)");
	const edgeBox = bubble?.getBoundingClientRect() ?? bodyBox;
	const dockBox = dock?.getBoundingClientRect();
	const chipBox = chip?.getBoundingClientRect();
	const actionsBox = actions?.getBoundingClientRect();
	const chipStyle = chip ? getComputedStyle(chip) : null;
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
		dockRightOverhang: dockBox && edgeBox ? Math.round(dockBox.right - edgeBox.right) : null,
		dockBottomOverhang: dockBox && edgeBox ? Math.round(dockBox.bottom - edgeBox.bottom) : null,
		// W464: the pill straddles the bubble's bottom edge — partly on the
		// bubble (inset) and partly past it (outset), instead of hanging fully
		// below or floating inside the corner.
		chipTopInset: firstChipBox && edgeBox ? Math.round(edgeBox.bottom - firstChipBox.top) : null,
		chipBottomOutset: chipBox && edgeBox ? Math.round(chipBox.bottom - edgeBox.bottom) : null,
		chipStraddlesEdge: Boolean(
			firstChipBox &&
				chipBox &&
				edgeBox &&
				firstChipBox.top < edgeBox.bottom - 4 &&
				Math.abs(edgeBox.bottom - firstChipBox.top) <= 16 &&
				chipBox.bottom > edgeBox.bottom + 4 &&
				// One row straddles 12px past the edge; a wrapped dock's lower
				// lines live fully below the bubble (no text-overlap), so only
				// its top line is bounded by the straddle tolerance.
				(firstChipBox.top !== chipBox.top || Math.abs(chipBox.bottom - edgeBox.bottom) <= 16),
		),
		// A 2px ring in the canvas colour separates the pill from the bubble /
		// canvas, plus an inner highlight gradient for sticker volume.
		chipRing2px: Boolean(chipStyle && /0px 0px 0px 2px/.test(chipStyle.boxShadow)),
		chipHasVolume: Boolean(chipStyle && chipStyle.backgroundImage.includes("linear-gradient")),
		dockHeight: dockBox ? Math.round(dockBox.height) : null,
		dockWraps: Boolean(dockBox && chipBox && dockBox.height >= chipBox.height * 2 - 1),
		dockInsideRowRight: dockBox ? Math.round(rowBox.right - dockBox.right) : null,
		actionsTopMinusDockBottom: dockBox && actionsBox ? Math.round(actionsBox.top - dockBox.bottom) : null,
		actionsClearOfDock: Boolean(dockBox && actionsBox && actionsBox.top >= dockBox.bottom),
		actionsOpacity: actions ? getComputedStyle(actions).opacity : null,
		dockVisibility: dock ? getComputedStyle(dock).visibility : null,
		dockOpacity: dock ? getComputedStyle(dock).opacity : null,
		chipHeight: chipBox?.height ?? null,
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
		userChipTopInset: user.chipTopInset ?? null,
		userChipStraddlesEdge: user.chipStraddlesEdge ?? false,
		userChipRing2px: user.chipRing2px ?? false,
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
			// Slightly overhangs the bubble's bottom-right corner (W440); the
			// pill now straddles the bottom edge (W464) with a canvas ring.
			dockRightOverhang: { min: 2, max: 8 },
			dockBottomOverhang: { min: 10, max: 14 },
			chipTopInset: { min: 8, max: 14 },
			chipBottomOutset: { min: 10, max: 14 },
			chipStraddlesEdge: true,
			chipRing2px: true,
			chipHasVolume: true,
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
			dockBottomOverhang: { min: 10, max: 14 },
			chipTopInset: { min: 8, max: 14 },
			chipStraddlesEdge: true,
			chipRing2px: true,
			chipHasVolume: true,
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
			dockBottomOverhang: { min: 10, max: 14 },
			chipTopInset: { min: 8, max: 14 },
			chipStraddlesEdge: true,
			chipRing2px: true,
			chipHasVolume: true,
			// The user bubble carries its own dock at its own bottom-right.
			userDockExists: true,
			userDockInBody: true,
			userDockInActions: false,
			userReactionsClass: true,
			userActionsClearOfDock: true,
			userDockRightOverhang: { min: 2, max: 8 },
			userDockBottomOverhang: { min: 10, max: 14 },
			userChipTopInset: { min: 8, max: 14 },
			userChipStraddlesEdge: true,
			userChipRing2px: true,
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
	"bot-reactions-hover": {
		// The shared tooltip layer (portal on body) names everyone behind the
		// chip, in Chinese, while letting clicks pass through to the pill.
		capture: "viewport",
		async render(root: HTMLElement) {
			setLocale("zh-CN");
			initTooltips();
			const reactions = new Map([
				[
					"bp-a1",
					[
						{ emoji: "❤️", by: "user" },
						{ emoji: "❤️", by: "xiaoyan", name: "小研" },
						{ emoji: "👍", by: "hagen", name: "Hagen" },
					],
				],
			]);
			await mount(
				<div className="gui-transcript" style={{ width: 720, padding: "12px 20px" }}>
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
							onToggleReaction={() => {}}
						/>
					</div>
				</div>,
				root,
			);
			await sleep(250);
			root
				.querySelector<HTMLElement>('.tr-row--assistant [data-bot-reaction-chip="❤️"]')
				?.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
			await sleep(220);
		},
		async measure(body: ParentNode) {
			const tip = document.getElementById("musepi-gui-tooltip");
			const chip = body.querySelector<HTMLElement>('.tr-row--assistant [data-bot-reaction-chip="❤️"]');
			const tipBox = tip?.getBoundingClientRect();
			const underTip =
				tipBox && tipBox.width > 0 && tipBox.height > 0
					? document.elementFromPoint(tipBox.left + Math.min(6, tipBox.width / 2), tipBox.top + 2)
					: null;
			return {
				...metrics(body),
				tooltipText: tip?.textContent ?? "",
				tooltipShown: tip?.classList.contains("gui-tooltip--show") ?? false,
				tooltipPointerEvents: tip ? getComputedStyle(tip).pointerEvents : "",
				tooltipInViewport: Boolean(
					tipBox &&
						tipBox.width > 0 &&
						tipBox.left >= 0 &&
						tipBox.right <= window.innerWidth &&
						tipBox.top >= 0 &&
						tipBox.bottom <= window.innerHeight,
				),
				tooltipHitThrough: !(underTip && underTip.closest(".gui-tooltip")),
				chipDescribedBy: chip?.getAttribute("aria-describedby") ?? "",
				chipTitle: chip?.getAttribute("title") ?? "",
			};
		},
		expect: {
			chips: [
				{ emoji: "👍", text: "👍", mine: false },
				{ emoji: "❤️", text: "❤️2", mine: true },
			],
			tooltipText: "你、小研 用 ❤️ 回应了",
			tooltipShown: true,
			tooltipPointerEvents: "none",
			tooltipInViewport: true,
			tooltipHitThrough: true,
			chipDescribedBy: "musepi-gui-tooltip",
			chipStraddlesEdge: true,
			chipRing2px: true,
			chipHasVolume: true,
			actionsClearOfDock: true,
		},
	},
	"bot-reactions-wrap": {
		// Narrow bubble with nine reactions: the dock wraps inside its max-width
		// while still straddling the bubble edge and clearing the action row.
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			const reactions = new Map([
				[
					"bp-a1",
					[
						{ emoji: "👍", by: "user" },
						{ emoji: "👍", by: "xiaoyan", name: "小研" },
						{ emoji: "❤️", by: "user" },
						{ emoji: "😂", by: "leo", name: "Leo" },
						{ emoji: "😮", by: "hagen", name: "Hagen" },
						{ emoji: "😢", by: "user" },
						{ emoji: "🙏", by: "xiaoyan", name: "小研" },
						{ emoji: "🎉", by: "leo", name: "Leo" },
					],
				],
			]);
			await mount(
				<div className="gui-transcript" style={{ width: 420, padding: "12px 16px" }}>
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
							onToggleReaction={() => {}}
						/>
					</div>
				</div>,
				root,
			);
			await sleep(250);
		},
		async measure(body: ParentNode) {
			return {
				...metrics(body),
				noHorizontalOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
			};
		},
		expect: {
			chips: [
				{ emoji: "👍", text: "👍2", mine: true },
				{ emoji: "❤️", text: "❤️", mine: true },
				{ emoji: "😂", text: "😂", mine: false },
				{ emoji: "😮", text: "😮", mine: false },
				{ emoji: "😢", text: "😢", mine: true },
				{ emoji: "🙏", text: "🙏", mine: false },
				{ emoji: "🎉", text: "🎉", mine: false },
			],
			selectedChips: 7,
			dockWraps: true,
			chipStraddlesEdge: true,
			chipRing2px: true,
			actionsClearOfDock: true,
			noHorizontalOverflow: true,
		},
	},
} satisfies Record<string, GuiScenario>;
