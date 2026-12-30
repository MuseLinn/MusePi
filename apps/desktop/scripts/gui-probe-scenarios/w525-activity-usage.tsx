import { Transcript } from "@musepi/client-core/src/components/transcript/Transcript";
/**
 * W525: transcript activity fold alignment, blank work rows in bot chat,
 * per-turn usage row (no duplicate clock) and the upgraded usage popover.
 *
 * Scenarios:
 *  - `w525-chat-activity-usage`: real Transcript in bot chat with hidden tool
 *    activity (the default the user runs): a settled multi-round turn whose
 *    work messages carry whitespace-only text blocks, its 活动 fold opened
 *    (as the user did), the ThinkingGroup row and the final reply with usage.
 *  - `w525-chat-tools-visible`: same turn with `hideBotToolActivity: false`
 *    so the fold also shows its summarised tool run next to thinking/reply.
 *  - `w525-chat-usage-open`: the hidden-tools scene with the usage popover
 *    open (measuring groups, alignment, overflow and viewport clamping).
 *  - `w525-preview-hero`: the real Appearance settings page with the hero
 *    banner preview; measures the mock 活动 fold row against the reply text.
 */
import type { AssistantMessage, SessionEntry } from "@musepi/pi-wire";
import AppearanceSettingsPage from "../../src/plugins/ui-settings-appearance/page";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const BASE = Date.UTC(2026, 11, 18, 13, 2, 0);
let seq = 0;
const ts = () => BASE + ++seq * 1000;
const iso = () => new Date(ts()).toISOString();

function userEntry(text: string): SessionEntry {
	return {
		type: "message",
		id: "w525-u1",
		parentId: null,
		timestamp: iso(),
		message: { role: "user", content: text, timestamp: ts() },
	} as unknown as SessionEntry;
}

function usage(input: number, output: number, cacheRead: number, cacheWrite: number): AssistantMessage["usage"] {
	return {
		input,
		output,
		cacheRead,
		cacheWrite,
		totalTokens: input + output + cacheRead + cacheWrite,
		cost: { total: 0.02 },
	};
}

function work(
	id: string,
	thinking: string,
	text: string,
	tool: { id: string; name: string; arguments: Record<string, unknown> },
	duration: number,
): SessionEntry {
	return {
		type: "message",
		id,
		parentId: null,
		timestamp: iso(),
		message: {
			role: "assistant",
			provider: "openrouter",
			model: "deepseek/deepseek-v4.1-flash",
			content: [
				{ type: "thinking", thinking },
				{ type: "text", text },
				{ type: "toolCall", id: tool.id, name: tool.name, arguments: tool.arguments },
			],
			usage: usage(2000, 90, 4000, 500),
			stopReason: "toolUse",
			timestamp: ts(),
			duration,
		},
	} as unknown as SessionEntry;
}

function result(id: string, name: string, text: string): SessionEntry {
	return {
		type: "message",
		id: `w525-r-${id}`,
		parentId: null,
		timestamp: iso(),
		message: {
			role: "toolResult",
			toolCallId: id,
			toolName: name,
			content: [{ type: "text", text }],
			isError: false,
			timestamp: ts(),
		},
	} as unknown as SessionEntry;
}

function finalReply(text: string): SessionEntry {
	return {
		type: "message",
		id: "w525-final",
		parentId: null,
		timestamp: iso(),
		message: {
			role: "assistant",
			provider: "openrouter",
			model: "deepseek/deepseek-v4.1-flash",
			content: [
				{ type: "thinking", thinking: "整理窗口、坐标与无障碍结果，确认最终答复。" },
				{ type: "text", text },
			],
			usage: usage(1400, 341, 82700, 1200),
			stopReason: "stop",
			timestamp: ts(),
			duration: 4600,
		},
	} as unknown as SessionEntry;
}

const REPLY =
	"我已经做了一轮演示，功能都正常：\n\n窗口定位正常 — 读到了你桌面上所有的窗口（MusePi、Chrome、微信、PowerShell、Windows Terminal 等 13 个），包括位置、大小、焦点状态。后台键盘输入被记事本丢掉了 — 记事本（WinUI3）不接收不抢焦点的后台按键，我试了两次都没写进去，截图能看到还是 0 字符。无障碍树写入成功 — 通过界面元素树直接写入文本框，一步成功。";

const ENTRIES: SessionEntry[] = [
	userEntry("我想看看你使用电脑时的效果是什么样的，了解一下功能和视觉是否正确"),
	work(
		"w525-a1",
		"先看一下桌面窗口，确认当前有哪些应用在运行，再决定怎么演示。",
		"\n",
		{ id: "w525-c1", name: "bash", arguments: { command: "powershell -c Get-Windows" } },
		1600,
	),
	result("w525-c1", "bash", "13 windows"),
	work(
		"w525-a2",
		"窗口都读到了。接下来试一下后台键盘输入，看记事本能不能收到。",
		"",
		{ id: "w525-c2", name: "read", arguments: { path: "notes/demo.md" } },
		2000,
	),
	result("w525-c2", "read", "demo notes"),
	work(
		"w525-a3",
		"后台输入没成功，换无障碍树直接写入，确认是否可行。",
		"   ",
		{ id: "w525-c3", name: "bash", arguments: { command: "powershell -c inspect-ui" } },
		1500,
	),
	result("w525-c3", "bash", "ui tree ok"),
	finalReply(REPLY),
];

function line(entries: SessionEntry[], opts: { hideTools: boolean; working?: boolean }) {
	return (
		<div
			className="gui-transcript"
			style={{ width: "100%", height: "100%", boxSizing: "border-box", overflow: "auto", padding: "12px 20px" }}
		>
			<div className="tr-root" data-message-layout="flat">
				<Transcript
					entries={entries}
					stream={null}
					streamDone={!opts.working}
					activeTools={new Map()}
					working={opts.working === true}
					sessionKey="w525-probe"
					lane="bot"
					botChat
					userGutter=""
					agentGutter=""
					hideBotToolActivity={opts.hideTools}
					showTokenUsage
					onOpenTrace={() => {}}
				/>
			</div>
		</div>
	);
}

/** Touch layouts (the probe's phone emulation) must clear the 44px floor. */
function usageTouchExpect(): { usageHeight: { min: number } } | Record<string, never> {
	return typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches
		? { usageHeight: { min: 44 } }
		: {};
}

async function openFold(root: HTMLElement): Promise<void> {
	const header = root.querySelector<HTMLButtonElement>(".tr-round-fold");
	if (header?.getAttribute("aria-expanded") !== "true") {
		header?.click();
		await sleep(520);
	}
}

function rowMetrics(body: ParentNode) {
	const transcript = body.querySelector<HTMLElement>(".gui-transcript");
	const tr = body.querySelector<HTMLElement>(".tr-root");
	if (!transcript || !tr) {
		return { transcript: false };
	}
	const trRect = tr.getBoundingClientRect();
	const leftOf = (el: Element | null | undefined): number | null =>
		el ? Math.round(el.getBoundingClientRect().left - trRect.left) : null;
	const rows = [...body.querySelectorAll<HTMLElement>(".tr-row")];
	const visibleRows = rows.filter(row => {
		const foldSlot = row.closest(".tr-fold-slot");
		if (foldSlot && !foldSlot.classList.contains("tr-fold-slot--open")) return false;
		return row.getBoundingClientRect().height > 0;
	});
	const userBody = body.querySelector<HTMLElement>(".tr-row--user .tr-body");
	const replyRows = [...body.querySelectorAll<HTMLElement>(".tr-row--assistant")].filter(
		row => row.querySelector(".tr-body > .tr-md") && row.textContent?.includes("我已经做了一轮演示"),
	);
	const replyRow = replyRows.at(-1) ?? null;
	const replyBubble = replyRow?.querySelector<HTMLElement>(".tr-body > .tr-md") ?? null;
	const fold =
		body.querySelector<HTMLElement>(".tr-round-fold-wrap") ?? body.querySelector<HTMLElement>(".tr-round-fold");
	const foldHeader = body.querySelector<HTMLElement>(".tr-round-fold");
	const foldIcon = body.querySelector<HTMLElement>(".tr-round-fold-icon");
	const foldWrapRow = fold?.closest<HTMLElement>(".tr-row");
	const thinkRow = body.querySelector<HTMLElement>(".tr-think-group, .tr-think")?.closest<HTMLElement>(".tr-row");
	const thinkHead = body.querySelector<HTMLElement>(".tr-think-group-head, .tr-think-head");
	const runRow = body.querySelector<HTMLElement>(".tr-run-summary")?.closest<HTMLElement>(".tr-row");
	const runHead = body.querySelector<HTMLElement>(".tr-run-summary");
	const emptyBubbles = [...body.querySelectorAll<HTMLElement>(".tr-md")].filter(
		node => (node.textContent ?? "").trim() === "",
	);
	const botTimes = [...body.querySelectorAll<HTMLElement>(".tr-bot-time")];
	const blankRows = visibleRows.filter(row => {
		const bodyEl = row.querySelector<HTMLElement>(".tr-body");
		if (!bodyEl) return false;
		const kids = [...bodyEl.children].filter(child => !child.classList.contains("tr-bot-time"));
		return kids.length === 0;
	});
	const usage = body.querySelector<HTMLElement>(".tr-usage");
	const usageRect = usage?.getBoundingClientRect();
	const usageText = (usage?.textContent ?? "").trim();
	const thinkGroupExpanded = thinkRow !== null;
	return {
		transcript: true,
		rowCount: rows.length,
		visibleRowCount: visibleRows.length,
		blankRowCount: blankRows.length,
		blankRowHeights: blankRows.map(row => Math.round(row.getBoundingClientRect().height)),
		emptyBubbleCount: emptyBubbles.length,
		emptyBubbleHeights: emptyBubbles.map(node => Math.round(node.getBoundingClientRect().height)),
		botTimeCount: botTimes.length,
		botTimeTexts: botTimes.map(node => node.textContent?.trim() ?? ""),
		foldExpanded: foldHeader?.getAttribute("aria-expanded") === "true",
		// Left edges (px from the transcript root's left edge).
		rowLeft: leftOf(rows[0] ?? null),
		userBodyLeft: leftOf(userBody),
		replyRowLeft: leftOf(replyRow),
		replyBubbleLeft: leftOf(replyBubble),
		foldRowLeft: leftOf(foldWrapRow),
		foldHeaderLeft: leftOf(foldHeader),
		foldIconLeft: leftOf(foldIcon),
		foldLeftDeltaFromBubble:
			leftOf(foldHeader) !== null && leftOf(replyBubble) !== null
				? leftOf(foldHeader)! - leftOf(replyBubble)!
				: null,
		foldIconDeltaFromReply:
			leftOf(foldIcon) !== null && leftOf(replyBubble) !== null ? leftOf(foldIcon)! - leftOf(replyBubble)! : null,
		thinkRowLeft: leftOf(thinkRow),
		thinkHeadLeft: leftOf(thinkHead),
		thinkLeftDeltaFromBubble:
			leftOf(thinkHead) !== null && leftOf(replyBubble) !== null ? leftOf(thinkHead)! - leftOf(replyBubble)! : null,
		thinkGroupExpanded,
		runRowLeft: leftOf(runRow),
		runHeadLeft: leftOf(runHead),
		runLeftDeltaFromBubble:
			leftOf(runHead) !== null && leftOf(replyBubble) !== null ? leftOf(runHead)! - leftOf(replyBubble)! : null,
		foldText: foldHeader?.textContent?.trim() ?? null,
		usagePresent: usage !== null,
		usageBox: usageRect
			? { w: Math.round(usageRect.width), h: Math.round(usageRect.height), top: Math.round(usageRect.top) }
			: null,
		usageHeight: usageRect ? Math.round(usageRect.height) : 0,
		usageValueWeight: usage
			? (getComputedStyle(usage.querySelector('.tr-usage-item[data-usage-item="input"] .tr-usage-value') ?? usage)
					.fontWeight ?? null)
			: null,
		usageLabelWeight: usage
			? (getComputedStyle(usage.querySelector(".tr-usage-label") ?? usage).fontWeight ?? null)
			: null,
		usageText,
		usageHasClock: /\b\d{1,2}:\d{2}\b/.test(usageText),
		replyHasBotTime: replyRow?.querySelector(".tr-bot-time") !== null,
		replyBotTimeText: replyRow?.querySelector(".tr-bot-time")?.textContent?.trim() ?? null,
		overflowX: Math.max(transcript.scrollWidth - transcript.clientWidth, 0),
		rootWidth: Math.round(trRect.width),
	};
}

function popMetrics(body: ParentNode) {
	const pop = body.querySelector<HTMLElement>(".tr-usage-pop");
	if (!pop) return { popPresent: false };
	const rect = pop.getBoundingClientRect();
	const text = pop.textContent ?? "";
	return {
		popPresent: true,
		popWidth: Math.round(rect.width),
		popHeight: Math.round(rect.height),
		popLeft: Math.round(rect.left),
		popRight: Math.round(rect.right),
		popTop: Math.round(rect.top),
		popBottom: Math.round(rect.bottom),
		popOverflowX: Math.max(pop.scrollWidth - pop.clientWidth, 0),
		popViewportOk:
			rect.left >= 0 && rect.right <= window.innerWidth && rect.top >= 0 && rect.bottom <= window.innerHeight,
		popRole: pop.getAttribute("role"),
		popAriaLabel: pop.getAttribute("aria-label"),
		popTitle: pop.querySelector(".tr-usage-pop-title")?.textContent?.trim() ?? null,
		popTitleWeight: getComputedStyle(pop.querySelector(".tr-usage-pop-title") ?? pop).fontWeight ?? null,
		popGroupLabelWeight: getComputedStyle(pop.querySelector(".tr-usage-pop-group-label") ?? pop).fontWeight ?? null,
		popValueWeight:
			getComputedStyle(pop.querySelector(".tr-usage-pop-value:not(.tr-usage-pop-value--wrap)") ?? pop).fontWeight ??
			null,
		popLabelWeight: getComputedStyle(pop.querySelector(".tr-usage-pop-label") ?? pop).fontWeight ?? null,
		popTotal: pop.querySelector(".tr-usage-pop-total-value")?.textContent?.trim() ?? null,
		popGroups: pop.querySelectorAll(".tr-usage-pop-group").length,
		popGroupLabels: [...pop.querySelectorAll(".tr-usage-pop-group-label")].map(
			node => node.textContent?.trim() ?? "",
		),
		popRows: [...pop.querySelectorAll(".tr-usage-pop-row")].map(row => ({
			label: row.querySelector(".tr-usage-pop-label")?.textContent?.trim() ?? "",
			value: row.querySelector(".tr-usage-pop-value")?.textContent?.trim() ?? "",
		})),
		popHasProviderModel: text.includes("openrouter") && text.includes("deepseek/deepseek-v4.1-flash"),
		popHasCacheHit: /\d+%/.test(text),
		popHasSpeed: text.includes("tok/s") || text.includes("4.6s") || text.includes("74.1"),
	};
}

function previewMetrics(body: ParentNode) {
	const preview = body.querySelector<HTMLElement>(".gui-effect-preview");
	if (!preview) return { preview: false };
	const previewRect = preview.getBoundingClientRect();
	const leftOf = (el: Element | null | undefined): number | null =>
		el ? Math.round(el.getBoundingClientRect().left - previewRect.left) : null;
	const fold = preview.querySelector<HTMLElement>(".tr-round-fold");
	const foldRow = fold?.closest<HTMLElement>(".tr-row");
	const foldIcon = fold?.querySelector<HTMLElement>(".tr-round-fold-icon") ?? null;
	const assistantRows = [...preview.querySelectorAll<HTMLElement>(".tr-row--assistant")];
	const replyRow = assistantRows.at(-1) ?? null;
	const replyBubble = replyRow?.querySelector<HTMLElement>(".tr-body > .tr-md") ?? null;
	const userBubble = preview.querySelector<HTMLElement>(".tr-row--user .tr-body > .tr-md");
	return {
		preview: true,
		previewWidth: Math.round(previewRect.width),
		previewOverflowX: Math.max(preview.scrollWidth - preview.clientWidth, 0),
		foldRowLeft: leftOf(foldRow),
		foldIconLeft: leftOf(foldIcon),
		replyRowLeft: leftOf(replyRow),
		replyBubbleLeft: leftOf(replyBubble),
		foldIconDeltaFromReply:
			leftOf(foldIcon) !== null && leftOf(replyBubble) !== null ? leftOf(foldIcon)! - leftOf(replyBubble)! : null,
		foldRowHasRail: foldRow?.classList.contains("tr-row--railed") ?? null,
		foldRowColumns: foldRow ? getComputedStyle(foldRow).gridTemplateColumns : null,
		replyRowColumns: replyRow ? getComputedStyle(replyRow).gridTemplateColumns : null,
		foldMatchesReplyColumns:
			foldRow != null && replyRow != null
				? getComputedStyle(foldRow).gridTemplateColumns === getComputedStyle(replyRow).gridTemplateColumns
				: false,
		foldText: fold?.textContent?.trim() ?? null,
		userBubbleRightGap: userBubble ? Math.round(previewRect.right - userBubble.getBoundingClientRect().right) : null,
	};
}

const previewShell = (
	<div className="gui-settings-main" style={{ width: "100%", height: "100%", background: "var(--color-background)" }}>
		<div className="gui-settings-surface" style={{ height: "100%", margin: 12 }}>
			<div className="gui-settings-content" style={{ height: "100%" }}>
				<AppearanceSettingsPage rpc={null} />
			</div>
		</div>
	</div>
);

export default {
	"w525-chat-activity-usage": {
		capture: ".gui-transcript",
		async render(root) {
			await mount(
				<div style={{ width: "100%", height: 760, background: "var(--color-background)" }}>
					{line(ENTRIES, { hideTools: true })}
				</div>,
				root,
			);
			await sleep(400);
			await openFold(root);
		},
		measure: rowMetrics,
		expect: {
			transcript: true,
			blankRowCount: 0,
			emptyBubbleCount: 0,
			foldExpanded: true,
			foldIconDeltaFromReply: 0,
			thinkLeftDeltaFromBubble: 0,
			usagePresent: true,
			usageHasClock: false,
			usageValueWeight: "600",
			usageLabelWeight: "500",
			replyHasBotTime: true,
			overflowX: 0,
			...usageTouchExpect(),
		},
	},
	"w525-chat-tools-visible": {
		capture: ".gui-transcript",
		async render(root) {
			await mount(
				<div style={{ width: "100%", height: 760, background: "var(--color-background)" }}>
					{line(ENTRIES, { hideTools: false })}
				</div>,
				root,
			);
			await sleep(400);
			await openFold(root);
		},
		measure: rowMetrics,
		expect: {
			transcript: true,
			blankRowCount: 0,
			emptyBubbleCount: 0,
			foldExpanded: true,
			foldIconDeltaFromReply: 0,
			thinkLeftDeltaFromBubble: 0,
			runRowLeft: 32,
			usagePresent: true,
			usageHasClock: false,
			replyHasBotTime: true,
			overflowX: 0,
			...usageTouchExpect(),
		},
	},
	"w525-chat-usage-open": {
		// Viewport capture: the usage popover is a position:fixed portal; element
		// screenshots scroll/anchor and would drop it.
		capture: "viewport",
		async render(root) {
			await mount(
				<div style={{ width: "100%", height: 760, background: "var(--color-background)" }}>
					{line(ENTRIES, { hideTools: true })}
				</div>,
				root,
			);
			await sleep(400);
			await openFold(root);
			root.querySelector<HTMLButtonElement>(".tr-usage--button")?.click();
			await sleep(420);
		},
		measure(body: ParentNode) {
			return { ...rowMetrics(body), ...popMetrics(body) };
		},
		expect: {
			transcript: true,
			usageHasClock: false,
			replyHasBotTime: true,
			popPresent: true,
			popRole: "dialog",
			popAriaLabel: "本轮用量",
			popTitle: "本轮用量",
			popTitleWeight: "600",
			popGroupLabelWeight: "600",
			popValueWeight: "600",
			popLabelWeight: "400",
			popTotal: "85,641 tok",
			popGroups: 4,
			popGroupLabels: ["输入", "输出", "耗时与速度", "模型与提供方"],
			popOverflowX: 0,
			popViewportOk: true,
			popHasProviderModel: true,
			popHasCacheHit: true,
			popHasSpeed: true,
			...usageTouchExpect(),
		},
	},
	"w525-preview-hero": {
		capture: ".gui-effect-preview",
		async render(root) {
			await mount(previewShell, root);
			await sleep(420);
		},
		measure: previewMetrics,
		expect: {
			preview: true,
			foldRowHasRail: false,
			foldIconDeltaFromReply: 0,
			foldMatchesReplyColumns: true,
			previewOverflowX: 0,
		},
	},
} satisfies Record<string, GuiScenario>;
