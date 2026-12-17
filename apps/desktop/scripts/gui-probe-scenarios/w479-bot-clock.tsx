/**
 * W479 bot-chat clock & unread contract.
 *
 * User prompts and agent replies carry their timestamp as a permanent part of
 * the row: the clock/unread slot lives in the body flow after the bubble (and
 * after the reaction dock when present), right-aligned for a person's bubble
 * and left-aligned for an agent / room bubble. Unread prompts show 未读 in
 * that same slot, never as a second label on the opposite side; a consumed
 * prompt and every agent reply show HH:MM (24-hour) even in bubble layout and
 * DM rooms. The same scenario runs at desktop and phone widths; the measure
 * checks geometry against each row's bubble instead of a fixed pixel.
 */
import { setLocale } from "@musepi/client-locale";
import {
	type ReactionEntryView,
	Transcript,
} from "@musepi/client-core/src/components/transcript/Transcript";
import type { SessionEntry } from "@musepi/pi-wire";
import type { CSSProperties, ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

const localIso = (hour: number, minute: number): string => new Date(2026, 0, 15, hour, minute, 0).toISOString();

function usage() {
	return {
		input: 10,
		output: 5,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 15,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

function userMessage(id: string, text: string, hour: number, minute: number): SessionEntry {
	const timestamp = localIso(hour, minute);
	return {
		type: "message",
		id,
		parentId: null,
		timestamp,
		message: { role: "user", timestamp: Date.parse(timestamp), content: text },
	} as unknown as SessionEntry;
}

function assistantMessage(id: string, text: string, hour: number, minute: number): SessionEntry {
	const timestamp = localIso(hour, minute);
	return {
		type: "message",
		id,
		parentId: null,
		timestamp,
		message: {
			role: "assistant",
			timestamp: Date.parse(timestamp),
			content: [{ type: "text", text }],
			provider: "agnes",
			model: "agnes-3.0-flash",
			api: "openai-completions",
			usage: usage(),
			stopReason: "stop",
		},
	} as unknown as SessionEntry;
}

function roomMessage(
	id: string,
	speaker: { kind: "person" | "bot"; name: string; botId?: string },
	text: string,
	hour: number,
	minute: number,
): SessionEntry {
	return {
		type: "custom_message",
		id,
		parentId: null,
		timestamp: localIso(hour, minute),
		customType: "room-message",
		content: text,
		details: {
			speakerKind: speaker.kind,
			name: speaker.name,
			...(speaker.botId ? { botId: speaker.botId } : {}),
		},
		display: true,
	} as unknown as SessionEntry;
}

const directEntries = [
	userMessage("u1", "帮我看一下这份设计稿的结论是否落地。", 17, 18),
	assistantMessage("a1", "已经按裁决改完，结论见附件。", 17, 19),
	userMessage("u2", "再做一版窄屏的。", 17, 20),
];
const directReactions = new Map<string, ReactionEntryView[]>([
	[
		"a1",
		[
			{ emoji: "❤️", by: "user" },
			{ emoji: "❤️", by: "xiaoyan", name: "小研" },
			{ emoji: "👍", by: "user" },
		],
	],
]);
const roomEntries = [
	roomMessage("p1", { kind: "person", name: "" }, "大家看一下这周的发布说明。", 17, 20),
	roomMessage("b1", { kind: "bot", botId: "hagen", name: "Hagen·统筹" }, "已经按模块分组，缺的两条我补上了。", 17, 21),
	roomMessage("p2", { kind: "person", name: "" }, "我再看一眼窄屏效果。", 17, 22),
];

function frame(opts: {
	entries: SessionEntry[];
	layout?: "bubble" | "flat";
	directRoom?: boolean;
	withRoomAvatar?: boolean;
	reactions?: Map<string, ReactionEntryView[]>;
}): ReactNode {
	const layout = opts.layout ?? "bubble";
	return (
		<div
			className="gui-transcript"
			style={{ width: "100%", maxWidth: 720, padding: "12px 20px", boxSizing: "border-box" } as CSSProperties}
		>
			<div className="tr-root" data-message-layout={layout}>
				<Transcript
					entries={opts.entries}
					branchEntries={opts.entries}
					stream={null}
					streamDone={true}
					activeTools={new Map()}
					working={false}
					sessionKey="w479-clock"
					botChat
					directRoom={opts.directRoom}
					messageLayout={layout}
					messageWidth={layout === "bubble" ? 78 : 88}
					onQuote={() => {}}
					serverReactions={opts.reactions}
					onToggleReaction={opts.reactions ? () => {} : undefined}
					roomAvatar={
						opts.withRoomAvatar
							? () => (
									<span
										style={
											{
												display: "block",
												width: 20,
												height: 20,
												borderRadius: 6,
												background: "color-mix(in oklab, var(--color-accent) 55%, var(--color-bg))",
											} as CSSProperties
										}
									/>
								)
							: undefined
					}
				/>
			</div>
		</div>
	);
}

function metrics(body: ParentNode) {
	const rows = [...body.querySelectorAll<HTMLElement>(".tr-row")];
	const clocks = [...body.querySelectorAll<HTMLElement>(".tr-bot-time, .tr-bot-unread")];
	const round1 = (value: number): number => Math.round(value * 10) / 10;

	const readRows = rows.map(row => {
		const text = row.querySelector<HTMLElement>(".tr-bot-time");
		const unread = row.querySelector<HTMLElement>(".tr-bot-unread");
		const clock = text ?? unread;
		const bodyEl = row.querySelector<HTMLElement>(":scope > .tr-body");
		const bubble = bodyEl?.querySelector<HTMLElement>(":scope > .tr-md, :scope > .tr-room-line .tr-room-main > .tr-md");
		const dock = row.querySelector<HTMLElement>("[data-bot-reaction-dock]");
		const clockBox = clock?.getBoundingClientRect();
		const bubbleBox = bubble?.getBoundingClientRect();
		const dockBox = dock?.getBoundingClientRect();
		const kind = row.classList.contains("tr-row--user")
			? "user"
			: row.classList.contains("tr-row--assistant")
				? "assistant"
				: "custom";
		return {
			kind,
			time: text?.textContent?.trim() ?? null,
			unread: unread?.textContent?.trim() ?? null,
			timeTag: text?.tagName.toLowerCase() ?? null,
			clockDisplay: clock ? getComputedStyle(clock).display : null,
			insideBody: Boolean(clock && bodyEl && clock.parentElement === bodyEl),
			clockTopMinusBubbleBottom:
				clockBox && bubbleBox ? round1(clockBox.top - bubbleBox.bottom) : null,
			clockTopMinusDockBottom: clockBox && dockBox ? round1(clockBox.top - dockBox.bottom) : null,
			userRightDeltaToBubbleRight:
				kind === "user" && clockBox && bubbleBox ? round1(clockBox.right - bubbleBox.right) : null,
			leftDeltaToBubbleLeft:
				kind !== "user" && clockBox && bubbleBox ? round1(clockBox.left - bubbleBox.left) : null,
		};
	});

	const timedRows = readRows.filter(row => row.time !== null || row.unread !== null);
	const visibleClocks = clocks.filter(clock => getComputedStyle(clock).display !== "none");
	const trRoot = body.querySelector<HTMLElement>(".tr-root");
	const transcript = body.querySelector<HTMLElement>(".gui-transcript");
	return {
		rowCount: rows.length,
		clockCount: clocks.length,
		visibleClockCount: visibleClocks.length,
		timeCount: clocks.filter(clock => clock.classList.contains("tr-bot-time")).length,
		unreadCount: clocks.filter(clock => clock.classList.contains("tr-bot-unread")).length,
		insideBodyCount: clocks.filter(clock => clock.parentElement?.classList.contains("tr-body")).length,
		outsideBodyCount: clocks.filter(clock => clock.parentElement?.classList.contains("tr-row")).length,
		times: readRows.map(row => row.time).filter((time): time is string => time !== null),
		unreadTexts: readRows.map(row => row.unread).filter((text): text is string => text !== null),
		timeTexts: readRows.filter(row => row.time !== null).map(row => row.time),
		allTimes24Hour: readRows
			.filter(row => row.time !== null)
			.every(row => /^\d{2}:\d{2}$/.test(row.time ?? "")),
		allClocksInsideBody: clocks.length > 0 && clocks.every(clock => clock.parentElement?.classList.contains("tr-body")),
		allClocksBelowBubble: timedRows.every(
			row => row.clockTopMinusBubbleBottom !== null && row.clockTopMinusBubbleBottom >= -0.5,
		),
		allClocksBelowDock:
			rows.some(row => row.querySelector("[data-bot-reaction-dock]") !== null)
				? timedRows.every(row => row.clockTopMinusDockBottom === null || row.clockTopMinusDockBottom >= -0.5)
				: true,
		allUserClocksRightAligned: timedRows
			.filter(row => row.kind === "user")
			.every(row => row.userRightDeltaToBubbleRight !== null && Math.abs(row.userRightDeltaToBubbleRight) <= 1.2),
		allAgentClocksLeftAligned: timedRows
			.filter(row => row.kind !== "user")
			.every(row => row.leftDeltaToBubbleLeft !== null && Math.abs(row.leftDeltaToBubbleLeft) <= 1.2),
		dockCount: body.querySelectorAll("[data-bot-reaction-dock]").length,
		noHorizontalOverflow: Boolean(
			trRoot &&
				transcript &&
				trRoot.scrollWidth <= trRoot.clientWidth + 1 &&
				transcript.getBoundingClientRect().right <= window.innerWidth + 1,
		),
		rows: readRows,
	};
}

const commonExpect = {
	allClocksInsideBody: true,
	allClocksBelowBubble: true,
	allClocksBelowDock: true,
	allUserClocksRightAligned: true,
	allAgentClocksLeftAligned: true,
	allTimes24Hour: true,
	noHorizontalOverflow: true,
	outsideBodyCount: 0,
} as const;

export default {
	"w479-bot-clock-bubble": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			setLocale("zh-CN");
			await mount(frame({ entries: directEntries, reactions: directReactions }), root);
			await new Promise(resolve => setTimeout(resolve, 350));
		},
		measure: metrics,
		expect: {
			...commonExpect,
			rowCount: 3,
			visibleClockCount: 3,
			unreadCount: 1,
			unreadTexts: ["未读"],
			timeTexts: ["17:18", "17:19"],
			dockCount: 1,
		},
	},
	"w479-bot-clock-flat": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			setLocale("zh-CN");
			await mount(frame({ entries: directEntries, layout: "flat" }), root);
			await new Promise(resolve => setTimeout(resolve, 350));
		},
		measure: metrics,
		expect: {
			...commonExpect,
			rowCount: 3,
			visibleClockCount: 3,
			unreadCount: 1,
			unreadTexts: ["未读"],
			timeTexts: ["17:18", "17:19"],
		},
	},
	"w479-bot-clock-dm": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			setLocale("zh-CN");
			await mount(frame({ entries: roomEntries, directRoom: true, withRoomAvatar: true }), root);
			await new Promise(resolve => setTimeout(resolve, 350));
		},
		measure: metrics,
		expect: {
			...commonExpect,
			rowCount: 3,
			visibleClockCount: 3,
			unreadCount: 1,
			unreadTexts: ["未读"],
			timeTexts: ["17:20", "17:21"],
		},
	},
	"w479-bot-clock-room": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			setLocale("zh-CN");
			await mount(frame({ entries: roomEntries, withRoomAvatar: true }), root);
			await new Promise(resolve => setTimeout(resolve, 350));
		},
		measure: metrics,
		expect: {
			...commonExpect,
			rowCount: 3,
			visibleClockCount: 3,
			unreadCount: 1,
			unreadTexts: ["未读"],
			timeTexts: ["17:20", "17:21"],
		},
	},
} satisfies Record<string, GuiScenario>;
