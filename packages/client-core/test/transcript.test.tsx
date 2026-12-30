import { describe, expect, it } from "bun:test";
import type { AssistantMessage, SessionEntry } from "@musepi/pi-wire";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import "./transcript-dom-shim";
import { isBranchFormingEntry, msgText, Transcript } from "../src/components/transcript/Transcript";
import type { ToolLane } from "../src/components/transcript/tool-activity-policy";
import { t } from "../src/i18n/index.js";
import type { ActiveTool } from "../src/lib/client";

const TOOL_CALL_ID = "call-running-tool";
const TOOL_NAME = "probe_tool";
/** The card head shows the readable title, not the wire name
 *  (toolCallTitle/readableToolName in tool-render/registry.ts). */
const TOOL_TITLE = "Probe tool";

const RAW_ASSISTANT_TARGET = "stale-raw-assistant-target";
const ACTIVE_TOOL_TARGET = "effective-active-tool-target";

function assistantUsage(): AssistantMessage["usage"] {
	return { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { total: 0 } };
}

function committedAssistantToolCall(): SessionEntry {
	return {
		type: "message",
		id: "assistant-entry-1",
		parentId: null,
		timestamp: "2026-07-09T00:00:00Z",
		message: {
			role: "assistant",
			content: [
				{ type: "text", text: "I will run the tool." },
				{
					type: "toolCall",
					id: TOOL_CALL_ID,
					name: TOOL_NAME,
					arguments: { target: RAW_ASSISTANT_TARGET },
					intent: "Inspect fixture input",
				},
			],
			model: "test/model",
			usage: assistantUsage(),
			stopReason: "stop",
			timestamp: 1,
		},
	};
}

function failedToolResult(): SessionEntry {
	return {
		type: "message",
		id: "tool-result-failed",
		parentId: null,
		timestamp: "2026-07-09T00:00:01Z",
		message: {
			role: "toolResult",
			toolCallId: TOOL_CALL_ID,
			toolName: TOOL_NAME,
			content: [{ type: "text", text: "exit 1" }],
			isError: true,
			timestamp: 2,
		},
	} as unknown as SessionEntry;
}

function activeTool(): ActiveTool {
	return {
		toolCallId: TOOL_CALL_ID,
		toolName: TOOL_NAME,
		args: { target: ACTIVE_TOOL_TARGET },
		intent: "Inspect fixture input",
		startedAt: 1,
	};
}

function assistantEntry(overrides: { timestamp: number; duration?: number; text?: string }): SessionEntry {
	return {
		type: "message",
		id: `assistant-${overrides.timestamp}`,
		parentId: null,
		timestamp: "2026-07-09T00:00:00Z",
		message: {
			role: "assistant",
			content: [{ type: "text", text: overrides.text ?? "hello" }],
			model: "test/model",
			usage: assistantUsage(),
			stopReason: "stop",
			timestamp: overrides.timestamp,
			...(overrides.duration !== undefined ? { duration: overrides.duration } : {}),
		},
	};
}

function userEntry(timestamp: number): SessionEntry {
	return {
		type: "message",
		id: `user-${timestamp}`,
		parentId: null,
		timestamp: "2026-07-09T00:00:00Z",
		message: { role: "user", content: "do it", timestamp },
	};
}

const PICTURE_DATA = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/** One turn that generated a picture: prompt → generate_image call → result →
 *  reply. `generate_image` keeps the bytes in `details.images` (no content
 *  image block), the shape the production tool emits. With
 *  `replyCarriesCall` the generating call rides the FINAL text message — the
 *  fold's text-only reply path — instead of a process row before it. */
function imageGenTurn({ replyCarriesCall }: { replyCarriesCall: boolean }): SessionEntry[] {
	const call = { type: "toolCall", id: "gen-1", name: "generate_image", arguments: { subject: "a lake" } };
	const result = {
		type: "message",
		id: "gen-result",
		parentId: null,
		timestamp: "2026-07-09T00:00:01Z",
		message: {
			role: "toolResult",
			toolCallId: "gen-1",
			toolName: "generate_image",
			content: [{ type: "text", text: "Generated 1 image(s):" }],
			details: { provider: "agnes", images: [{ data: PICTURE_DATA, mimeType: "image/png" }] },
			isError: false,
			timestamp: 2,
		},
	} as unknown as SessionEntry;
	const assistant = (id: string, timestamp: number, content: unknown[], stopReason: string): SessionEntry =>
		({
			type: "message",
			id,
			parentId: null,
			timestamp: "2026-07-09T00:00:01Z",
			message: { role: "assistant", content, model: "test/model", usage: assistantUsage(), stopReason, timestamp },
		}) as unknown as SessionEntry;
	if (replyCarriesCall) {
		return [userEntry(1), assistant("reply", 2, [{ type: "text", text: "here it is" }, call], "stop"), result];
	}
	return [
		userEntry(1),
		assistant("work", 2, [call], "toolUse"),
		result,
		assistantEntry({ timestamp: 3, text: "here it is" }),
	];
}

function renderTranscript(props: {
	entries?: readonly SessionEntry[];
	activeTools?: ReadonlyMap<string, ActiveTool>;
	working: boolean;
	streaming?: boolean;
	roundDurations?: ReadonlyMap<number, number>;
	hideToolActivity?: boolean;
	lane?: ToolLane;
	showTokenUsage?: boolean;
	collapseCompacted?: boolean;
	colorBlind?: boolean;
	defaultRoundFoldExpanded?: boolean;
	tailAvatar?: ReactNode;
	tailDetail?: ReactNode;
	approvals?: number;
	paused?: boolean;
	onOpenTrace?(trace: import("../src/components/transcript/turn-trace").TurnTrace): void;
}): string {
	return renderToStaticMarkup(
		<Transcript
			entries={props.entries ?? []}
			stream={props.streaming ? streamingMessage() : null}
			streamDone={!props.streaming}
			activeTools={props.activeTools ?? new Map()}
			working={props.working}
			roundDurations={props.roundDurations}
			hideToolActivity={props.hideToolActivity}
			lane={props.lane}
			showTokenUsage={props.showTokenUsage}
			collapseCompacted={props.collapseCompacted}
			colorBlind={props.colorBlind}
			defaultRoundFoldExpanded={props.defaultRoundFoldExpanded}
			tailAvatar={props.tailAvatar}
			tailDetail={props.tailDetail}
			approvals={props.approvals}
			paused={props.paused}
			onOpenTrace={props.onOpenTrace}
		/>,
	);
}

/** The minimal in-flight assistant message: enough for the transcript to treat
 *  the turn as streaming without committing an entry. */
function streamingMessage(): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text: "…" }],
		model: "test/model",
		usage: assistantUsage(),
		stopReason: "stop",
		timestamp: 2,
	};
}

function countElements(html: string, selector: string): number {
	let count = 0;
	new HTMLRewriter()
		.on(selector, {
			element() {
				count++;
			},
		})
		.transform(html);
	return count;
}

function countOccurrences(text: string, needle: string): number {
	let count = 0;
	let start = 0;
	while (true) {
		const index = text.indexOf(needle, start);
		if (index === -1) return count;
		count++;
		start = index + needle.length;
	}
}

describe("Transcript live tool rendering", () => {
	it("renders one running card for a committed tool call using active args without the working shimmer", () => {
		const html = renderTranscript({
			entries: [committedAssistantToolCall()],
			activeTools: new Map([[TOOL_CALL_ID, activeTool()]]),
			working: true,
		});

		expect(countOccurrences(html, 'class="tv-card"')).toBe(1);
		expect(countOccurrences(html, 'aria-label="Running"')).toBe(1);
		// Intent leads the collapsed row; the readable tool title stays in the
		// tooltip and expanded call-detail header.
		expect(html).toContain("Inspect fixture input");
		expect(html).toContain(TOOL_TITLE);
		expect(html).not.toContain("thinking…");
		expect(html).toContain(ACTIVE_TOOL_TARGET);
		expect(html).not.toContain(RAW_ASSISTANT_TARGET);
	});

	it("keeps the working state quiet in the transcript when no tool is active", () => {
		// musepi: the pre-stream thinking state is carried by the Composer
		// status bar (orb + text); a transcript shimmer row with its own orb
		// duplicated it (user-requested). The transcript must neither show the
		// idle empty state nor a fake shimmer while working.
		const html = renderTranscript({ working: true, activeTools: new Map() });

		expect(html).not.toContain("thinking…");
		expect(html).not.toContain("no activity yet");
	});
});

describe("work timer (已工作 X 秒, per-round)", () => {
	// 5.5s in the past: elapsed >= 5500ms at SSR → rounds to 6 deterministically
	// (the anchor is the LAST USER message timestamp — the round start — NOT
	// the component mount time, craft-agents ProcessingIndicator parity).
	const USER_TS = Date.now() - 5_500;
	const ASSISTANT_TS = USER_TS + 100;
	const took = /took 6s|用时 6 秒/;
	// Frozen totals live under the turn-START key (shared recorder contract,
	// same key space daemon snapshots seed); the turn-start entry here is the
	// user message at USER_TS.
	const round = (ms: number): ReadonlyMap<number, number> => new Map([[USER_TS, ms]]);

	it("ticks from the round start (last user message) while working", () => {
		// The live count is the tail presence's now, so the row it draws is
		// `.presence`; the in-message `.tr-working` is gone for a running round.
		const html = renderTranscript({
			entries: [userEntry(USER_TS), assistantEntry({ timestamp: ASSISTANT_TS })],
			working: true,
		});
		expect(countElements(html, ".presence")).toBe(1);
		expect(countElements(html, ".tr-working")).toBe(0);
		expect(html).toMatch(/0:0[56]/);
	});

	it("does not call a busy turn quiet while a tool is still running", () => {
		// The bug behind Linn's 5:55 row: `quietSince(entries)` measures from the
		// newest committed row, and a running tool has no row yet — so 30s into a
		// long call the presence said 「暂无新输出」 while the agent was working.
		const entries = [userEntry(Date.now() - 300_000), assistantEntry({ timestamp: Date.now() - 295_000 })];
		const running = new Map<string, ActiveTool>([
			["dup", { toolCallId: "dup", toolName: "bash", args: {}, startedAt: Date.now() - 120_000 }],
		]);
		const html = renderTranscript({ entries, working: true, activeTools: running });
		expect(countElements(html, ".presence-quiet")).toBe(0);
		// And the phrase names the call rather than the thinking rotation.
		expect(html).toContain(t("transcript.phaseCommands"));
	});

	it("still states silence when a turn really has nothing in flight", () => {
		const entries = [userEntry(Date.now() - 300_000), assistantEntry({ timestamp: Date.now() - 295_000 })];
		const html = renderTranscript({ entries, working: true, activeTools: new Map() });
		expect(countElements(html, ".presence-quiet")).toBe(1);
	});

	it("stays anchored across remounts (switching sessions and back)", () => {
		const entries = [userEntry(USER_TS), assistantEntry({ timestamp: ASSISTANT_TS })];
		// Two independent mounts of the same data must report the SAME total —
		// a mount-anchored timer (the pre-fix bug) restarts at 0 here.
		const a = renderTranscript({ entries, working: true });
		const b = renderTranscript({ entries, working: true });
		expect(a).toMatch(/0:0[56]/);
		expect(b).toMatch(/0:0[56]/);
	});

	it("shows the frozen round total on the completed round's final message (no spinner)", () => {
		const html = renderTranscript({
			entries: [userEntry(USER_TS), assistantEntry({ timestamp: ASSISTANT_TS })],
			working: false,
			roundDurations: round(6_300),
		});
		expect(countElements(html, ".tr-working")).toBe(1);
		expect(countElements(html, ".tr-working-spin")).toBe(0);
		expect(html).toMatch(took);
	});

	it("keeps EVERY completed round's total visible (每轮单独计时)", () => {
		const a1 = USER_TS - 60_000;
		const a2 = USER_TS - 30_000;
		const entries = [
			userEntry(a1 - 100),
			assistantEntry({ timestamp: a1 }),
			userEntry(a2 - 100),
			assistantEntry({ timestamp: a2 }),
			userEntry(USER_TS),
			assistantEntry({ timestamp: ASSISTANT_TS }),
		];
		// Keys are the three turn-start user timestamps — what the daemon
		// ships; per-assistant keys would prove the old key space.
		const html = renderTranscript({
			entries,
			working: false,
			roundDurations: new Map([
				[a1 - 100, 6_300],
				[a2 - 100, 12_700],
				[USER_TS, 1_900],
			]),
		});
		expect(countElements(html, ".tr-working")).toBe(3);
		expect(countElements(html, ".tr-working-spin")).toBe(0);
	});

	it("shows no frozen total without a recorded round duration (history replay)", () => {
		const html = renderTranscript({
			entries: [userEntry(USER_TS), assistantEntry({ timestamp: ASSISTANT_TS })],
			working: false,
		});
		expect(countElements(html, ".tr-working")).toBe(0);
	});

	it("ghost stream row shows a pre-anchor snapshot total keyed by the stream ts", () => {
		// Pre-anchor snapshots froze rounds under the final assistant (stream)
		// ts; with no entries there is no turn-start key to look up, so the
		// stream-ts fallback must carry those old values.
		const stream: AssistantMessage = {
			role: "assistant",
			content: [{ type: "text", text: "done" }],
			model: "test/model",
			usage: assistantUsage(),
			stopReason: "stop",
			timestamp: ASSISTANT_TS,
		};
		const html = renderToStaticMarkup(
			<Transcript
				entries={[]}
				stream={stream}
				streamDone={true}
				activeTools={new Map()}
				working={false}
				roundDurations={new Map([[ASSISTANT_TS, 6_300]])}
			/>,
		);
		expect(countElements(html, ".tr-working")).toBe(1);
		expect(countElements(html, ".tr-working-spin")).toBe(0);
		expect(html).toMatch(took);
	});
});

describe("Transcript message Markdown", () => {
	it("renders host strings and peer text blocks as Markdown", () => {
		const entries: SessionEntry[] = [
			{
				type: "message",
				id: "host-markdown",
				parentId: null,
				timestamp: "2026-07-15T00:00:00Z",
				message: {
					role: "user",
					content: "Use `381866285601915778`",
					timestamp: 1,
				},
			},
			{
				type: "custom_message",
				id: "peer-markdown",
				parentId: "host-markdown",
				timestamp: "2026-07-15T00:00:01Z",
				customType: "collab-prompt",
				content: [{ type: "text", text: "Peer uses **Markdown**" }],
				details: { from: "peer" },
				display: true,
			},
		];

		const html = renderTranscript({ entries, working: false });

		expect(countElements(html, ".tr-row--user .tr-md code")).toBe(1);
		expect(countElements(html, ".tr-row--user .tr-md strong")).toBe(1);
	});
});

describe("TTSR / IRC custom_message rendering", () => {
	function ttsrEntry(): SessionEntry {
		return {
			type: "custom_message",
			id: "ttsr-1",
			parentId: null,
			timestamp: "2026-08-09T00:00:00Z",
			customType: "ttsr",
			content: "no-console、fence",
			display: true,
			details: {
				rules: [
					{ name: "no-console", description: "不许直接 console.log" },
					{ name: "fence", content: "代码栅栏" },
				],
			},
		};
	}

	it("renders a ttsr entry as a warning block with rule names", () => {
		const html = renderTranscript({ entries: [ttsrEntry()], working: false });
		expect(html).toContain("tr-ttsr");
		expect(html).toContain("no-console");
		expect(html).toContain("fence");
		// description visible in the (collapsed-body still mounted) markup
		expect(html).toContain("不许直接 console.log");
	});

	it("renders irc: entries as custom rows with the sender badge", () => {
		const entry: SessionEntry = {
			type: "custom_message",
			id: "irc-1",
			parentId: null,
			timestamp: "2026-08-09T00:00:01Z",
			customType: "irc:incoming",
			content: "sub: 我查一下 git 历史",
			display: true,
			details: { id: "m1", from: "sub", message: "我查一下 git 历史" },
		};
		const html = renderTranscript({ entries: [entry], working: false });
		expect(html).toContain("tr-irc");
		expect(html).toContain("sub");
		expect(html).toContain("我查一下 git 历史");
	});

	it("renders the long sender name in the body label, not the clipped gutter", () => {
		// Agent ids like "SurveyOpenchamber" overflow the 40px gutter badge;
		// the sender must render as a full-width label inside the body.
		const entry: SessionEntry = {
			type: "custom_message",
			id: "irc-4",
			parentId: null,
			timestamp: "2026-08-09T00:00:04Z",
			customType: "irc:incoming",
			content: "ignored",
			display: true,
			details: { id: "m4", from: "SurveyOpenchamber", message: "Where is the repo?" },
		};
		const html = renderTranscript({ entries: [entry], working: false });
		expect(html).toContain("tr-irc-from");
		// The name sits inside the body (full row width), not the 40px gutter.
		expect(html).toMatch(/tr-irc-from">SurveyOpenchamber</);
		// The gutter div stays empty (no badge clipping long agent ids).
		expect(html).toMatch(/tr-gutter[^>]*><\/div>/);
		expect(html).toContain("Where is the repo?");
	});

	it("strips the LLM prompt wrapper from irc:incoming content", () => {
		// The daemon persists the rendered irc-incoming.md template (literal
		// <irc>…</irc> scaffolding + reply instructions) as content; the clean
		// body lives in details.message. The row must render the body, not the
		// prompt wrapper.
		const entry: SessionEntry = {
			type: "custom_message",
			id: "irc-2",
			parentId: null,
			timestamp: "2026-08-09T00:00:02Z",
			customType: "irc:incoming",
			content:
				'<irc>\nIncoming IRC message from agent `scoutA`:\n\nWhere is the repo?\n\nIf response expected, reply via `hub` (`op: "send"`, `to: "scoutA"`); may finish current step first. No one replies on your behalf.\n</irc>',
			display: true,
			details: { id: "m2", from: "scoutA", message: "Where is the repo?" },
		};
		const html = renderTranscript({ entries: [entry], working: false });
		expect(html).toContain("tr-irc");
		expect(html).toContain("Where is the repo?");
		expect(html).not.toContain("<irc>");
		expect(html).not.toContain("</irc>");
		expect(html).not.toContain("Incoming IRC message from agent");
		expect(html).not.toContain("If response expected");
	});

	it("strips the wrapper from irc:incoming without details (legacy snapshots)", () => {
		const entry: SessionEntry = {
			type: "custom_message",
			id: "irc-3",
			parentId: null,
			timestamp: "2026-08-09T00:00:03Z",
			customType: "irc:incoming",
			content: "<irc>\nIncoming IRC message from agent `scoutB`:\n\nlegacy body\n</irc>",
			display: true,
			details: null,
		};
		const html = renderTranscript({ entries: [entry], working: false });
		expect(html).toContain("legacy body");
		expect(html).not.toContain("<irc>");
		expect(html).not.toContain("</irc>");
	});

	function ircEntry(overrides: {
		id: string;
		customType: string;
		content: string;
		details: Record<string, unknown> | null;
	}): SessionEntry {
		return {
			type: "custom_message",
			parentId: null,
			timestamp: "2026-08-09T00:00:05Z",
			display: true,
			...overrides,
		} as unknown as SessionEntry;
	}

	it("composes a relay route from details instead of echoing the content header", () => {
		const entry = ircEntry({
			id: "irc-relay-1",
			customType: "irc:relay",
			content: "[IRC `Alice` → `Bob`]\n\n第 1 轮：带上水电解制氧机。",
			details: { from: "Alice", to: "Bob", body: "第 1 轮：带上水电解制氧机。" },
		});
		const html = renderTranscript({ entries: [entry], working: false });
		expect(html).toContain("tr-irc--relay");
		expect(html).not.toContain("[IRC");
		expect(html).toContain(">Alice<");
		expect(html).toContain(">Bob<");
		expect(html.split("第 1 轮：带上水电解制氧机。")).toHaveLength(2);
	});

	it("names an autoreply's sender as this session, never the customType", () => {
		const entry = ircEntry({
			id: "irc-auto-1",
			customType: "irc:autoreply",
			content: "[IRC you → `Alice` (auto)]\n\n收到，稍后回复。",
			details: { to: "Alice", body: "收到，稍后回复。", replyTo: "m9" },
		});
		const html = renderTranscript({ entries: [entry], working: false });
		expect(html).toContain("tr-irc--autoreply");
		expect(html).not.toContain('tr-irc-from">irc<');
		expect(html).toContain(">Alice<");
		expect(html).toContain("收到，稍后回复。");
	});

	it("renders consecutive messages from one pair with a single route header", () => {
		const first = ircEntry({
			id: "irc-run-1",
			customType: "irc:relay",
			content: "[IRC `Alice` → `Bob`]\n\n第一问",
			details: { from: "Alice", to: "Bob", body: "第一问" },
		});
		const second = ircEntry({
			id: "irc-run-2",
			customType: "irc:relay",
			content: "[IRC `Bob` → `Alice`]\n\n第一答",
			details: { from: "Bob", to: "Alice", body: "第一答" },
		});
		const samePair = renderTranscript({ entries: [first, second], working: false });
		expect((samePair.match(/tr-irc-head/g) ?? []).length).toBe(1);
		expect(samePair).toContain("第一问");
		expect(samePair).toContain("第一答");
	});

	it("keeps the route header when the next message changes pair", () => {
		const ab = ircEntry({
			id: "irc-pair-1",
			customType: "irc:relay",
			content: "[IRC `Alice` → `Bob`]\n\n甲",
			details: { from: "Alice", to: "Bob", body: "甲" },
		});
		const ac = ircEntry({
			id: "irc-pair-2",
			customType: "irc:relay",
			content: "[IRC `Alice` → `Carol`]\n\n乙",
			details: { from: "Alice", to: "Carol", body: "乙" },
		});
		const html = renderTranscript({ entries: [ab, ac], working: false });
		expect((html.match(/tr-irc-head/g) ?? []).length).toBe(2);
	});

	it("clamps a long body and offers an expansion control", () => {
		const body = Array.from({ length: 8 }, (_, i) => `第 ${i + 1} 行内容，用来证实正文被截断。`).join("\n");
		const entry = ircEntry({
			id: "irc-long-1",
			customType: "irc:relay",
			content: `[IRC \`Alice\` → \`Bob\`]\n\n${body}`,
			details: { from: "Alice", to: "Bob", body },
		});
		const html = renderTranscript({ entries: [entry], working: false });
		expect(html).toContain("tr-irc-body--clamped");
		expect(html).toContain("tr-irc-more");
	});

	it("does not offer expansion for a body that fits", () => {
		const entry = ircEntry({
			id: "irc-short-1",
			customType: "irc:relay",
			content: "[IRC `Alice` → `Bob`]\n\n短句",
			details: { from: "Alice", to: "Bob", body: "短句" },
		});
		const html = renderTranscript({ entries: [entry], working: false });
		expect(html).not.toContain("tr-irc-body--clamped");
		expect(html).not.toContain("tr-irc-more");
	});
});

describe("Transcript display-settings parity (TUI)", () => {
	it("renders the 活动 header for a turn whose process sits after the reply", () => {
		// Real journal shape (round-collapse's regression fixture, rendered):
		// user → assistant[thinking, text, toolCall] → toolResult → assistant[thinking].
		// The header row IS the reply row here, so this exercises the in-body
		// header + the collapsed slot together.
		const msg = (id: string, ts: number, content: unknown[]): SessionEntry =>
			({
				type: "message",
				id,
				parentId: null,
				timestamp: String(ts),
				message: { role: "assistant", content, timestamp: ts },
			}) as unknown as SessionEntry;
		const entries: SessionEntry[] = [
			{
				type: "message",
				id: "u1",
				parentId: null,
				timestamp: "1",
				message: { role: "user", content: "hi", timestamp: 1 },
			} as unknown as SessionEntry,
			msg("a2", 2, [
				{ type: "thinking", text: "t" },
				{ type: "toolCall", id: "c1", name: "bash", arguments: "{}" },
				{ type: "text", text: "reply 2" },
			]),
			{
				type: "message",
				id: "r3",
				parentId: null,
				timestamp: "3",
				message: {
					role: "toolResult",
					toolCallId: "c1",
					toolName: "bash",
					content: [{ type: "text", text: "ok" }],
					isError: false,
					timestamp: 3,
				},
			} as unknown as SessionEntry,
			msg("a99", 99, [{ type: "thinking", text: "…" }]),
		];
		const html = renderTranscript({ entries, working: false });
		expect(countElements(html, ".tr-round-fold")).toBe(1);
		expect(html).toContain("reply 2"); // the answer always reads
		// Trailing process rows sit inside the lazy fold animation slot.
		expect(countElements(html, ".fold-region") + countElements(html, ".tr-fold-slot")).toBeGreaterThanOrEqual(1);
	});

	it("keeps a produced picture visible when the turn is folded", () => {
		// generate_image carries the bytes in `details.images` (out of model
		// context), so the picture has no content block to hoist. The closed
		// turn must not hide it behind the fold's zero-height slot.
		const html = renderTranscript({ entries: imageGenTurn({ replyCarriesCall: false }), working: false });
		expect(countElements(html, ".tr-round-fold")).toBe(1); // the round folded
		expect(html).toContain(PICTURE_DATA);
		expect(countElements(html, ".tr-fold-slot img")).toBe(0);
	});

	it("keeps a picture that the reply itself produced (text-only reply is not text-only about media)", () => {
		// The reply owns the generating call, so the fold's text-only reply
		// would drop the block outright — the picture must survive without
		// expanding the fold.
		const html = renderTranscript({ entries: imageGenTurn({ replyCarriesCall: true }), working: false });
		expect(countElements(html, ".tr-round-fold")).toBe(1);
		expect(html).toContain(PICTURE_DATA);
		expect(countElements(html, ".tr-fold-slot img")).toBe(0);
	});

	it("keeps one agent orb per turn when a tail row splits the agent rows", () => {
		// The screenshot case: a settled background job lands between the tool
		// run and the final reply. The orb belongs to the turn's first agent
		// row; the tail seam must not re-trigger it.
		const entries: SessionEntry[] = [
			userEntry(1),
			committedAssistantToolCall(),
			{
				type: "message",
				id: "tool-result-1",
				parentId: null,
				timestamp: "2026-07-09T00:00:01Z",
				message: {
					role: "toolResult",
					toolCallId: TOOL_CALL_ID,
					toolName: TOOL_NAME,
					content: [{ type: "text", text: "ok" }],
					isError: false,
					timestamp: 2,
				},
			} as unknown as SessionEntry,
			assistantEntry({ timestamp: 4, text: "done" }),
		];
		const html = renderTranscript({ entries, working: true });
		expect(countOccurrences(html, `>${t("settings.agent")}<`)).toBe(1);
	});

	it("keeps the turn's rail on every row so one answer has one left edge", () => {
		// The orb is painted once per turn; without a turn-scoped rail the
		// following assistant rows collapsed the gutter and their text started
		// flush-left, so a single answer visibly jumped left mid-turn.
		const html = renderTranscript({
			entries: [
				userEntry(1),
				assistantEntry({ timestamp: 2, text: "first" }),
				assistantEntry({ timestamp: 3, text: "done" }),
			],
			working: false,
		});
		expect(countOccurrences(html, `>${t("settings.agent")}<`)).toBe(1);
		expect(countElements(html, ".tr-row--assistant")).toBe(2);
		expect(countElements(html, ".tr-row--railed")).toBe(1);
	});

	it("draws one orb per turn, not per assistant message", () => {
		const needle = `>${t("settings.agent")}<`;
		const one = renderTranscript({
			entries: [userEntry(1), assistantEntry({ timestamp: 2 })],
			working: false,
		});
		expect(countOccurrences(one, needle)).toBe(1);
		const two = renderTranscript({
			entries: [userEntry(1), assistantEntry({ timestamp: 2 }), userEntry(3), assistantEntry({ timestamp: 4 })],
			working: false,
		});
		expect(countOccurrences(two, needle)).toBe(2);
	});

	it("draws the 活动 header once when the turn opens on a tool row", () => {
		const entries: SessionEntry[] = [
			userEntry(1),
			{
				type: "message",
				id: "tool-result-1",
				parentId: null,
				timestamp: "2026-07-09T00:00:01Z",
				message: {
					role: "toolResult",
					toolCallId: TOOL_CALL_ID,
					toolName: TOOL_NAME,
					content: [{ type: "text", text: "ok" }],
					isError: false,
					timestamp: 2,
				},
			} as unknown as SessionEntry,
			// The tool-call carrier counts as work, so the round folds; the
			// standalone header still hangs on the turn's first row (the result).
			committedAssistantToolCall(),
			assistantEntry({ timestamp: 3, text: "done" }),
		];
		const html = renderTranscript({ entries, working: false, defaultRoundFoldExpanded: true });
		expect(countElements(html, ".tr-round-fold")).toBe(1);
	});

	it("hideToolActivity drops toolCall cards and running tail tools", () => {
		const html = renderTranscript({
			entries: [committedAssistantToolCall()],
			activeTools: new Map([[TOOL_CALL_ID, activeTool()]]),
			working: true,
			hideToolActivity: true,
		});
		expect(countElements(html, ".tv-card")).toBe(0);
		expect(html).not.toContain(TOOL_NAME);
		expect(html).not.toContain(ACTIVE_TOOL_TARGET);
	});

	it("showTokenUsage gates the per-turn usage row", () => {
		const settled = committedAssistantToolCall();
		if (settled.type !== "message") throw new Error("fixture must be a message entry");
		if (settled.message.role !== "assistant") throw new Error("fixture must be an assistant message");
		// duration present → this is a settled turn (the row's own gate)
		settled.message.duration = 1200;
		const on = renderTranscript({ entries: [settled], working: false, showTokenUsage: true });
		expect(countElements(on, ".tr-usage")).toBe(1);
		const off = renderTranscript({ entries: [settled], working: false });
		expect(countElements(off, ".tr-usage")).toBe(0);
	});

	it("colorBlind marks the root with data-colorblind", () => {
		const html = renderTranscript({ working: false, colorBlind: true });
		expect(html).toContain('data-colorblind="true"');
		const plain = renderTranscript({ working: false });
		expect(plain).not.toContain("data-colorblind");
	});

	it("collapseCompacted folds pre-compaction history behind a toggle row", () => {
		const entries: SessionEntry[] = [
			{
				type: "message",
				id: "pre-1",
				parentId: null,
				timestamp: "2026-07-01T00:00:00Z",
				message: { role: "user", content: "old history", timestamp: 1 },
			},
			{
				type: "compaction",
				id: "comp-1",
				parentId: null,
				timestamp: "2026-07-01T00:01:00Z",
				summary: "sum",
				firstKeptEntryId: "post-1",
				tokensBefore: 1000,
			},
			{
				type: "message",
				id: "post-1",
				parentId: null,
				timestamp: "2026-07-01T00:02:00Z",
				message: { role: "user", content: "after compaction", timestamp: 1 },
			},
		];
		const folded = renderTranscript({ entries, working: false, collapseCompacted: true });
		expect(folded).toContain("tr-compacted-fold");
		// Pre-compaction history is hidden: only the post-compaction user
		// row renders. (Text content is not asserted — Markdown SSR renders
		// empty in this harness, a pre-existing baseline issue.)
		expect(countElements(folded, ".tr-row--user")).toBe(1);
		const unfolded = renderTranscript({ entries, working: false });
		expect(countElements(unfolded, ".tr-row--user")).toBe(2);
		expect(unfolded).not.toContain("tr-compacted-fold");
	});
});

describe("msgText (per-message copy / edit / fork source)", () => {
	it("returns a string content message in full, however long", () => {
		const long = "字".repeat(500);
		expect(msgText({ content: long })).toBe(long);
	});

	it("joins ALL text blocks without truncating", () => {
		const long = "长文本".repeat(300); // 900 chars — well past the old 200 cap
		const joined = msgText({
			content: [
				{ type: "text", text: long },
				{ type: "text", text: "尾巴" },
			],
		});
		expect(joined).toBe(`${long} 尾巴`);
		expect(joined.length).toBeGreaterThan(200);
	});

	it("skips non-text blocks but keeps their neighbors", () => {
		const msg = {
			content: [
				{ type: "text", text: "开头" },
				{ type: "toolCall", id: "t1", name: "probe", arguments: {} },
				{ type: "text", text: "结尾" },
			],
		};
		expect(msgText(msg)).toBe("开头 结尾");
	});

	it("returns empty for unknown shapes", () => {
		expect(msgText({ content: 42 })).toBe("");
		expect(msgText({ content: undefined })).toBe("");
	});
});

describe("hiding tool activity never hides a failure", () => {
	const callAndResult = (isError: boolean): SessionEntry[] => [
		userEntry(200),
		{
			type: "message",
			id: "a1",
			parentId: null,
			timestamp: "2026-07-09T00:00:00Z",
			message: {
				role: "assistant",
				content: [
					{ type: "text", text: "running it" },
					{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "false" } },
				],
				model: "test/model",
				usage: assistantUsage(),
				stopReason: "stop",
				timestamp: 200,
			},
		} as SessionEntry,
		{
			type: "message",
			id: "r1",
			parentId: null,
			timestamp: "2026-07-09T00:00:01Z",
			message: {
				role: "toolResult",
				toolCallId: "c1",
				toolName: "bash",
				content: [{ type: "text", text: isError ? "command failed" : "ok" }],
				isError,
				timestamp: 300,
			},
		} as unknown as SessionEntry,
	];

	it("hides a successful tool card when the setting is on", () => {
		const html = renderTranscript({ entries: callAndResult(false), working: false, hideToolActivity: true });
		expect(html).not.toContain("command failed");
	});

	it("keeps a FAILED tool card even when the setting is on", () => {
		// Hiding the one call that broke turns a diagnosis into silence.
		const html = renderTranscript({ entries: callAndResult(true), working: false, hideToolActivity: true });
		expect(html).toContain("command failed");
	});

	it("shows both when the setting is off", () => {
		const html = renderTranscript({ entries: callAndResult(true), working: false, hideToolActivity: false });
		expect(html).toContain("command failed");
	});
});

describe("Transcript lane policy (bot lane hides its own tool activity)", () => {
	it("hides tool cards in the bot lane while the workbench shows them", () => {
		// Same entries, same preference, one difference: the lane. The workbench
		// keeps the card, so the bot case proves the lane and not the setting.
		const props = { entries: [committedAssistantToolCall()], working: false, hideToolActivity: false };
		expect(renderTranscript({ ...props, lane: "workbench" })).toContain(TOOL_TITLE);
		expect(renderTranscript({ ...props, lane: "bot" })).not.toContain(TOOL_TITLE);
	});

	it("keeps a failed tool card in the bot lane", () => {
		const html = renderTranscript({
			entries: [committedAssistantToolCall(), failedToolResult()],
			working: false,
			hideToolActivity: false,
			lane: "bot",
		});
		expect(html).toContain(TOOL_TITLE);
	});
});

describe("Transcript work-timer round anchoring", () => {
	it("keeps the presence row off the previous round's message while the model is responding", () => {
		// Old round assistant(100), then user(200) sent, model not replying yet:
		// the presence row stands at the tail, not under the previous round's
		// message.
		const html = renderTranscript({
			entries: [assistantEntry({ timestamp: 100 }), userEntry(200)],
			working: true,
		});
		expect(countElements(html, ".tr-ghost-working")).toBe(1);
		expect(countElements(html, ".presence")).toBe(1);
	});

	it("keeps the presence row for the whole turn, including once the reply streams", () => {
		// The turn is not over when text starts arriving: the engine may spend
		// minutes on a file before its next step. One live timer per session —
		// the row carries it, the streaming message does not.
		const html = renderTranscript({
			entries: [userEntry(200), assistantEntry({ timestamp: 300 })],
			working: true,
		});
		expect(countElements(html, ".presence")).toBe(1);
		expect(countElements(html, ".tr-working")).toBe(0);
	});

	it("renders no work timer for idle sessions", () => {
		const html = renderTranscript({
			entries: [userEntry(200), assistantEntry({ timestamp: 300 })],
			working: false,
		});
		expect(countElements(html, ".tr-working")).toBe(0);
		expect(countElements(html, ".presence")).toBe(0);
	});

	it("renders the tail presence without an avatar or detail when the host supplies none", () => {
		const html = renderTranscript({
			entries: [userEntry(200)],
			working: true,
			activeTools: new Map([[TOOL_CALL_ID, activeTool()]]),
		});
		expect(countElements(html, ".presence")).toBe(1);
		expect(countElements(html, ".presence-avatar")).toBe(0);
		expect(countElements(html, ".presence-toggle")).toBe(0);
	});

	it("keeps exactly one live timer while a reply streams", () => {
		// Streaming begins: the presence row stays at the tail and the message
		// body carries no second ticker, so the screen never runs two clocks.
		const html = renderTranscript({
			entries: [userEntry(200)],
			working: true,
			streaming: true,
		});
		expect(countElements(html, ".presence")).toBe(1);
		expect(countElements(html, ".tr-working")).toBe(0);
	});

	it("drops the presence row once the turn ends, keeping the frozen round total", () => {
		const html = renderTranscript({
			entries: [userEntry(200), assistantEntry({ timestamp: 300 })],
			working: false,
			roundDurations: new Map([[200, 6_300]]),
		});
		expect(countElements(html, ".presence")).toBe(0);
		expect(countElements(html, ".tr-working")).toBe(1);
	});
});

describe("Transcript compat seam (data-entry attributes)", () => {
	it("marks each entry row with its transcript-node kind + id (compat slot-host anchor)", () => {
		const html = renderTranscript({
			entries: [userEntry(200), assistantEntry({ timestamp: 300 })],
			working: false,
		});
		// The passive seam: the row carries data-entry-kind (transcriptNodeKind)
		// + data-entry-id so the injected compat slot host (musepi serve
		// ?shell=1) can find and augment nodes without touching the React tree.
		expect(countElements(html, '[data-entry-kind="message:user"]')).toBe(1);
		expect(countElements(html, '[data-entry-kind="message:assistant"]')).toBe(1);
		expect(countElements(html, "[data-entry-id]")).toBe(2);
	});
});

describe("live custom-role message rendering", () => {
	/** The daemon forwards custom messages (advisor cards, async results, IRC
	 *  relay) as `message` entries carrying a custom role — the same notes a
	 *  persisted session stores as `custom_message`. */
	function liveCustomEntry(message: object, id = "custom:1000"): SessionEntry {
		return {
			type: "message",
			id,
			parentId: null,
			timestamp: "2026-09-12T00:00:00Z",
			message,
		} as unknown as SessionEntry;
	}

	it("renders an advisor card for a live custom-role message", () => {
		const html = renderTranscript({
			entries: [
				liveCustomEntry({
					role: "custom",
					customType: "advisor",
					content: '<advisory severity="nit">prefer a smaller diff</advisory>',
					display: true,
					details: { notes: [{ note: "prefer a smaller diff", severity: "nit" }] },
					attribution: "agent",
					timestamp: 1000,
				}),
			],
			working: false,
		});

		expect(countElements(html, ".tr-advisor")).toBe(1);
		expect(countElements(html, ".tr-advisor-note--nit")).toBe(1);
		expect(html).toContain("prefer a smaller diff");
		// The model-facing <advisory> template must never surface.
		expect(html).not.toContain("<advisory");
	});

	it("renders the generic custom chip for an unregistered customType", () => {
		const html = renderTranscript({
			entries: [
				liveCustomEntry({
					role: "hookMessage",
					customType: "hook:notice",
					content: "noticed something",
					display: true,
					timestamp: 1001,
				}),
			],
			working: false,
		});

		expect(countElements(html, ".tr-custom")).toBe(1);
		expect(html).toContain("hook:notice");
		expect(html).toContain("noticed something");
	});

	it("drops a live custom message whose display is false", () => {
		const html = renderTranscript({
			entries: [
				liveCustomEntry({
					role: "custom",
					customType: "mid-run-todo-nudge",
					content: "hidden nudge",
					display: false,
					timestamp: 1002,
				}),
			],
			working: false,
		});

		expect(countElements(html, "[data-entry-id]")).toBe(0);
		expect(html).not.toContain("hidden nudge");
	});
});

describe("daemon trace entries render no empty row", () => {
	it("skips bookkeeping entries without leaving a blank tr-entry line", () => {
		const trace: SessionEntry = {
			id: "a5d47148",
			parentId: null,
			timestamp: "2026-09-12T00:00:00Z",
			type: "custom",
			customType: "tool_execution_start",
			data: { toolCallId: "call_1", toolName: "edit", startedAt: "2026-09-12T00:00:00Z" },
		} as unknown as SessionEntry;
		const html = renderTranscript({ entries: [trace, userEntry(200)], working: false });

		// The trace row contributes neither a row nor its wrapper; the real
		// message row is still there.
		expect(countElements(html, ".tr-entry")).toBe(1);
		expect(countElements(html, '[data-entry-kind="message:user"]')).toBe(1);
		expect(countElements(html, '[data-entry-kind="unknown"]')).toBe(0);
	});
});

describe("branch bar topology (history rekey regression)", () => {
	// 实机回归(2026-09-27):历史快照 rekey 把 custom 簿记条目(tool_execution_
	// start 等)parent 到最近 message 祖先后,它们被计入 children 索引——每条
	// 消息凭空多出"此节点有 2 个分支"的分叉条,展开后兄弟列表还渲出原始
	// "custom" 行。分叉拓扑必须只数普通 message 子节点。
	function childCountOf(entries: readonly SessionEntry[]): Map<string, number> {
		const map = new Map<string, number>();
		for (const entry of entries) {
			if (!isBranchFormingEntry(entry)) continue;
			const pid = entry.parentId;
			if (typeof pid !== "string" || !pid) continue;
			map.set(pid, (map.get(pid) ?? 0) + 1);
		}
		return map;
	}

	function messageChild(parentId: string, timestamp: number, id: string): SessionEntry {
		return {
			...assistantEntry({ timestamp }),
			id,
			parentId,
		};
	}

	function withText(entry: SessionEntry, text: string): SessionEntry {
		const msg = (entry as { message?: Record<string, unknown> }).message ?? {};
		return {
			...entry,
			message: { ...msg, content: [{ type: "text", text }] },
		} as SessionEntry;
	}

	function traceChild(parentId: string, id: string): SessionEntry {
		return {
			id,
			parentId,
			timestamp: "2026-09-12T00:00:01Z",
			type: "custom",
			customType: "tool_execution_start",
			data: { toolCallId: `call_${id}`, toolName: "bash", startedAt: "2026-09-12T00:00:01Z" },
		} as unknown as SessionEntry;
	}

	function renderWithBranches(entries: readonly SessionEntry[]): string {
		const childCount = childCountOf(entries);
		return renderToStaticMarkup(
			<Transcript
				entries={entries}
				stream={null}
				streamDone={true}
				activeTools={new Map()}
				working={false}
				branchInfo={{
					childCount,
					activePathIds: new Set(entries.map(e => e.id)),
				}}
			/>,
		);
	}

	it("a message whose extra children are custom bookkeeping entries gets NO branch bar", () => {
		const parent = assistantEntry({ timestamp: 100 });
		const entries: SessionEntry[] = [
			parent,
			traceChild(parent.id, "trace-1"),
			traceChild(parent.id, "trace-2"),
			traceChild(parent.id, "trace-3"),
			messageChild(parent.id, 200, "reply-next"),
		];
		const html = renderWithBranches(entries);
		expect(countElements(html, ".tr-branch-wrap")).toBe(0);
	});

	it("a genuine fork (two message children) still renders the branch bar", () => {
		const parent = assistantEntry({ timestamp: 100 });
		const entries: SessionEntry[] = [
			parent,
			messageChild(parent.id, 200, "reply-a"),
			messageChild(parent.id, 300, "reply-b"),
			traceChild(parent.id, "trace-1"),
		];
		const html = renderWithBranches(entries);
		expect(countElements(html, ".tr-branch-wrap")).toBe(1);
	});

	it("active highlight follows the active path, not the last-appended child", () => {
		// 实机回归(2026-10-01):切回旧兄弟分支后,分叉条高亮仍停留在
		// 最后追加的新分支("last child"近似只在最新分支激活时对)。
		const parent = assistantEntry({ timestamp: 100 });
		const replyA = withText(messageChild(parent.id, 200, "reply-a"), "旧分支回答");
		const replyB = withText(messageChild(parent.id, 300, "reply-b"), "新分支回答");
		const entries: SessionEntry[] = [parent, replyA, replyB];
		const childCount = childCountOf(entries);
		const html = renderToStaticMarkup(
			<Transcript
				entries={entries}
				stream={null}
				streamDone={true}
				activeTools={new Map()}
				working={false}
				branchInfo={{
					childCount,
					// 活跃路径 = 父节点 + 旧兄弟 reply-a(新分支已切走)。
					activePathIds: new Set([parent.id, "reply-a"]),
				}}
			/>,
		);
		expect(countElements(html, ".tr-branch-item--active")).toBe(1);
		const activeAt = html.indexOf("tr-branch-item--active");
		const activeEnd = html.indexOf("</button>", activeAt);
		const segment = html.slice(activeAt, activeEnd === -1 ? activeAt + 2000 : activeEnd);
		expect(segment).toContain("旧分支回答");
		expect(segment).not.toContain("新分支回答");
	});

	it("an UNFILTERED caller childCount (production app.tsx counts every entry) with only bookkeeping siblings gets NO branch bar", () => {
		// 实机回归(2026-09-28 设计模式会话):app.tsx 的 childCount 把 compaction /
		// custom 簿记兄弟也数成孩子,toolResult 节点因此亮出假"2 个分支"条,折叠
		// 展开时锚点行高度为 0,条在原像素位置漂浮跳动。门控必须只看会话分叉
		// (branchChildren),调用方传全量 map 也不能复活假条。
		const parent = assistantEntry({ timestamp: 100 });
		const compaction = {
			id: "compact-1",
			parentId: parent.id,
			timestamp: "2026-09-12T00:00:02Z",
			type: "compaction",
		} as unknown as SessionEntry;
		const entries: SessionEntry[] = [
			parent,
			messageChild(parent.id, 200, "reply-next"),
			compaction,
			traceChild(parent.id, "trace-1"),
		];
		const unfiltered = new Map<string, number>();
		for (const e of entries) {
			const pid = e.parentId;
			if (typeof pid === "string" && pid) unfiltered.set(pid, (unfiltered.get(pid) ?? 0) + 1);
		}
		expect(unfiltered.get(parent.id)).toBe(3);
		const html = renderToStaticMarkup(
			<Transcript
				entries={entries}
				stream={null}
				streamDone={true}
				activeTools={new Map()}
				working={false}
				branchInfo={{ childCount: unfiltered, activePathIds: new Set(entries.map(e => e.id)) }}
			/>,
		);
		expect(countElements(html, ".tr-branch-wrap")).toBe(0);
	});

	it("the branch bar hides while its anchor row sits in a collapsed fold and returns when expanded", () => {
		// 实机回归(2026-09-28):轮中间的真实分叉(a2 有两个 message 孩子)在折叠段
		// 收起时,锚点行高度为 0 而分叉条留在原像素位置,折叠/展开期间看起来就是
		// "分支切换的位置变来变去"。条必须随锚点行一起隐藏。
		const msg = (id: string, ts: number, content: unknown[]): SessionEntry =>
			({
				type: "message",
				id,
				parentId: null,
				timestamp: String(ts),
				message: { role: "assistant", content, timestamp: ts },
			}) as unknown as SessionEntry;
		const base: SessionEntry[] = [
			{
				type: "message",
				id: "u1",
				parentId: null,
				timestamp: "1",
				message: { role: "user", content: "hi", timestamp: 1 },
			} as unknown as SessionEntry,
			msg("a2", 2, [
				{ type: "thinking", text: "t" },
				{ type: "toolCall", id: "c1", name: "bash", arguments: "{}" },
				{ type: "text", text: "mid reply" },
			]),
			{
				type: "message",
				id: "r3",
				parentId: null,
				timestamp: "3",
				message: {
					role: "toolResult",
					toolCallId: "c1",
					toolName: "bash",
					content: [{ type: "text", text: "ok" }],
					isError: false,
					timestamp: 3,
				},
			} as unknown as SessionEntry,
			msg("a99", 99, [{ type: "thinking", text: "…" }]),
		];
		const forked = [...base, messageChild("a2", 150, "fork-a"), messageChild("a2", 160, "fork-b")];
		const childCount = childCountOf(forked);
		const render = (defaultRoundFoldExpanded: boolean): string =>
			renderToStaticMarkup(
				<Transcript
					entries={forked}
					stream={null}
					streamDone={true}
					activeTools={new Map()}
					working={false}
					defaultRoundFoldExpanded={defaultRoundFoldExpanded}
					branchInfo={{ childCount, activePathIds: new Set(forked.map(e => e.id)) }}
				/>,
			);
		expect(countElements(render(false), ".tr-branch-wrap")).toBe(0);
		expect(countElements(render(true), ".tr-branch-wrap")).toBe(1);
	});

	it("isBranchFormingEntry admits plain messages and rejects custom-role messages and non-message entries", () => {
		expect(isBranchFormingEntry(userEntry(100))).toBe(true);
		expect(
			isBranchFormingEntry({
				type: "message",
				id: "advisor-1",
				parentId: null,
				timestamp: "2026-09-12T00:00:00Z",
				message: { role: "custom", customType: "advisor", content: "note", display: true, timestamp: 100 },
			} as unknown as SessionEntry),
		).toBe(false);
		expect(isBranchFormingEntry(traceChild("p", "t"))).toBe(false);
		expect(
			isBranchFormingEntry({
				type: "custom_message",
				id: "cm-1",
				parentId: "p",
				timestamp: "2026-09-12T00:00:00Z",
				customType: "advisor",
				content: "note",
				display: true,
			}),
		).toBe(false);
	});
});

describe("round fold header contract", () => {
	it("mirrors its open state on aria-expanded and carries no revert action", () => {
		const entries: SessionEntry[] = [
			userEntry(1),
			committedAssistantToolCall(),
			{
				type: "message",
				id: "r2",
				parentId: null,
				timestamp: "2",
				message: {
					role: "toolResult",
					toolCallId: "call-1",
					toolName: "read",
					content: [{ type: "text", text: "ok" }],
					isError: false,
					timestamp: 2,
				},
			} as unknown as SessionEntry,
			assistantEntry({ timestamp: 3, text: "reply" }),
		];
		const html = renderTranscript({ entries, working: false });
		// The header is the toggle: assistive tech needs its state, and the
		// revert affordance belongs to the user row, not to this summary.
		expect(html).toContain('aria-expanded="false"');
		expect(html).not.toContain("tr-round-fold-undo");
	});

	it("reports web research and subagent counts as their own segments", () => {
		const entries: SessionEntry[] = [
			userEntry(1),
			committedAssistantToolCall(),
			{
				type: "message",
				id: "r2",
				parentId: null,
				timestamp: "2",
				message: {
					role: "toolResult",
					toolCallId: "call-1",
					toolName: "fetch",
					content: [{ type: "text", text: "page" }],
					isError: false,
					timestamp: 2,
				},
			} as unknown as SessionEntry,
			{
				type: "message",
				id: "a2",
				parentId: null,
				timestamp: "2",
				message: {
					role: "assistant",
					content: [{ type: "toolCall", id: "t1", name: "task", arguments: {} }],
					timestamp: 2,
				},
			} as unknown as SessionEntry,
			{
				type: "message",
				id: "r3",
				parentId: null,
				timestamp: "3",
				message: {
					role: "toolResult",
					toolCallId: "t1",
					toolName: "task",
					content: [{ type: "text", text: "done" }],
					isError: false,
					timestamp: 3,
				},
			} as unknown as SessionEntry,
			assistantEntry({ timestamp: 4, text: "reply" }),
		];
		const html = renderTranscript({ entries, working: false });
		expect(html).toContain("web lookup");
		expect(html).toContain("subagent");
	});
});

describe("row projection (one tool is one row)", () => {
	it("drops a paired tool result from the row list and keeps its card on the call row", () => {
		const entries: SessionEntry[] = [
			userEntry(1),
			committedAssistantToolCall(),
			{
				type: "message",
				id: "tool-result-1",
				parentId: null,
				timestamp: "2026-07-09T00:00:02Z",
				message: {
					role: "toolResult",
					toolCallId: TOOL_CALL_ID,
					toolName: TOOL_NAME,
					content: [{ type: "text", text: "ok" }],
					isError: false,
					timestamp: 2,
				},
			} as unknown as SessionEntry,
			assistantEntry({ timestamp: 3, text: "done" }),
		];
		const html = renderTranscript({ entries, working: false, defaultRoundFoldExpanded: true });
		// The result entry is not a row of its own (openchamber/Kimi model: one
		// tool part carries its state), but the card still renders on the call row.
		expect(html).not.toContain('data-entry-id="tool-result-1"');
		expect(html).toContain('data-entry-id="assistant-entry-1"');
	});

	it("keeps a result row that hosts the turn's 活动 header", () => {
		const entries: SessionEntry[] = [
			userEntry(1),
			{
				type: "message",
				id: "tool-result-1",
				parentId: null,
				timestamp: "2026-07-09T00:00:01Z",
				message: {
					role: "toolResult",
					toolCallId: TOOL_CALL_ID,
					toolName: TOOL_NAME,
					content: [{ type: "text", text: "ok" }],
					isError: false,
					timestamp: 2,
				},
			} as unknown as SessionEntry,
			committedAssistantToolCall(),
			assistantEntry({ timestamp: 3, text: "done" }),
		];
		// Closed: if the result were projected out, the 活动 header would lose its
		// host row entirely and disappear (the regression this guards).
		const html = renderTranscript({ entries, working: false });
		expect(countElements(html, ".tr-round-fold")).toBe(1);
	});
});

describe("synthetic row list (header is its own row)", () => {
	it("renders the 活动 header before the projected turn's content, not inside a host row", () => {
		const entries: SessionEntry[] = [
			userEntry(1),
			committedAssistantToolCall(),
			{
				type: "message",
				id: "tool-result-1",
				parentId: null,
				timestamp: "2026-07-09T00:00:02Z",
				message: {
					role: "toolResult",
					toolCallId: TOOL_CALL_ID,
					toolName: TOOL_NAME,
					content: [{ type: "text", text: "ok" }],
					isError: false,
					timestamp: 2,
				},
			} as unknown as SessionEntry,
			assistantEntry({ timestamp: 3, text: "done" }),
		];
		const html = renderTranscript({ entries, working: false, defaultRoundFoldExpanded: true });
		const headerAt = html.indexOf("tr-round-fold");
		const callAt = html.indexOf('data-entry-id="assistant-entry-1"');
		expect(headerAt).toBeGreaterThan(-1);
		expect(callAt).toBeGreaterThan(headerAt);
		// The projected result contributes no row, and the header owns its own.
		expect(html).not.toContain('data-entry-id="tool-result-1"');
		expect(countElements(html, ".tr-round-fold")).toBe(1);
	});
});

describe("a failed call stays visible in a folded round", () => {
	const failedRound = (): SessionEntry[] => [
		userEntry(200),
		{
			type: "message",
			id: "a-call",
			parentId: null,
			timestamp: "2026-07-09T00:00:00Z",
			message: {
				role: "assistant",
				content: [{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "false" } }],
				model: "test/model",
				usage: assistantUsage(),
				stopReason: "stop",
				timestamp: 201,
			},
		} as SessionEntry,
		{
			type: "message",
			id: "r-fail",
			parentId: null,
			timestamp: "2026-07-09T00:00:01Z",
			message: {
				role: "toolResult",
				toolCallId: "c1",
				toolName: "bash",
				content: [{ type: "text", text: "exit 1: command failed" }],
				isError: true,
				timestamp: 202,
			},
		} as unknown as SessionEntry,
		assistantEntry({ timestamp: 300, text: "它失败了。" }),
	];

	it("names the failure in the closed 活动 header", () => {
		const html = renderTranscript({ entries: failedRound(), working: false });
		expect(html).toContain("tr-round-fold-failed");
		expect(html).toMatch(/1 个失败|1 failed/);
	});

	it("offers the trace action only when the host can open one", () => {
		const entries: SessionEntry[] = [
			userEntry(200),
			{
				type: "message",
				id: "a-call",
				parentId: null,
				timestamp: "2026-07-09T00:00:00Z",
				message: {
					role: "assistant",
					content: [{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "ls" } }],
					model: "test/model",
					usage: assistantUsage(),
					stopReason: "stop",
					timestamp: 201,
				},
			} as SessionEntry,
			{
				type: "message",
				id: "r-ok",
				parentId: null,
				timestamp: "2026-07-09T00:00:01Z",
				message: {
					role: "toolResult",
					toolCallId: "c1",
					toolName: "bash",
					content: [{ type: "text", text: "ok" }],
					isError: false,
					startedAt: 201,
					durationMs: 900,
					timestamp: 1_100,
				},
			} as unknown as SessionEntry,
			assistantEntry({ timestamp: 1_200, text: "完成。" }),
		];
		expect(renderTranscript({ entries, working: false })).not.toContain("tr-round-fold-trace");
		const withTrace = renderTranscript({ entries, working: false, onOpenTrace: () => {} });
		expect(withTrace).toContain("tr-round-fold-trace");
		// A sibling of the header button, never nested inside it.
		expect(withTrace).toContain("tr-round-fold-wrap");
	});

	it("shows the tools' own run time in the closed header", () => {
		// A turn that took 90s because one command ran 42s should say so, rather
		// than only that it took 90s.
		const entries: SessionEntry[] = [
			userEntry(200),
			{
				type: "message",
				id: "a-call",
				parentId: null,
				timestamp: "2026-07-09T00:00:00Z",
				message: {
					role: "assistant",
					content: [{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "sleep 42" } }],
					model: "test/model",
					usage: assistantUsage(),
					stopReason: "stop",
					timestamp: 201,
				},
			} as SessionEntry,
			{
				type: "message",
				id: "r-ok",
				parentId: null,
				timestamp: "2026-07-09T00:00:01Z",
				message: {
					role: "toolResult",
					toolCallId: "c1",
					toolName: "bash",
					content: [{ type: "text", text: "ok" }],
					isError: false,
					startedAt: 201,
					durationMs: 42_000,
					timestamp: 43_000,
				},
			} as unknown as SessionEntry,
			assistantEntry({ timestamp: 44_000, text: "跑完了。" }),
		];
		const html = renderTranscript({ entries, working: false });
		expect(html).toMatch(/工具耗时 42\.0s|Tool time 42\.0s/);
	});

	it("keeps recovered mid-turn failures inside the unified workbench viewport and surfaces terminal failures outside", () => {
		const recoveredClosed = renderTranscript({ entries: failedRound(), working: false });
		// Header names the failure; closed activity-span lazily unmounts its children.
		expect(recoveredClosed).toMatch(/1 个失败|1 failed/);
		expect(recoveredClosed).toContain("data-activity-span");
		expect(recoveredClosed).toContain('data-open="false"');
		expect(recoveredClosed).not.toContain("command failed");

		// Expanding mounts the recovered failure chronologically inside the unified viewport.
		const recoveredOpen = renderTranscript({
			entries: failedRound(),
			working: false,
			defaultRoundFoldExpanded: true,
		});
		expect(recoveredOpen).toContain("command failed");

		// Hidden-tool lanes (e.g., Bot Lane / hideToolActivity) also fold
		// recovered mid-turn failures under the header (failedCount) while
		// keeping terminal/unrecovered failures outside the fold.
		const hiddenToolsHtml = renderTranscript({ entries: failedRound(), working: false, hideToolActivity: true });
		expect(hiddenToolsHtml).toMatch(/1 个失败|1 failed/);
		expect(hiddenToolsHtml).toContain("data-activity-span");
		expect(hiddenToolsHtml).toContain('data-open="false"');
		expect(hiddenToolsHtml).not.toContain("command failed");

		const terminalEntries = failedRound();
		terminalEntries[3] = {
			...terminalEntries[3]!,
			message: {
				...(terminalEntries[3] as unknown as { message: Record<string, unknown> }).message,
				stopReason: "error",
			},
		} as SessionEntry;
		const terminalHiddenHtml = renderTranscript({ entries: terminalEntries, working: false, hideToolActivity: true });
		expect(terminalHiddenHtml).toContain("command failed");
		expect(terminalHiddenHtml).not.toContain("data-activity-span");
	});

	it("hides succeeded sibling tool calls in the same exempt failed row when tools are hidden or terminal", () => {
		const entries: SessionEntry[] = [
			userEntry(100),
			{
				type: "message",
				id: "a-mixed",
				parentId: null,
				timestamp: "2026-07-09T00:00:00Z",
				message: {
					role: "assistant",
					content: [
						{
							type: "toolCall",
							id: "c-ok",
							name: "grep",
							intent: "Find SplitterGrip usage",
							arguments: { pattern: "SplitterGrip", path: "packages" },
						},
						{
							type: "toolCall",
							id: "c-err",
							name: "read",
							intent: "Read SplitterGrip component",
							arguments: { path: "packages/missing.tsx" },
						},
					],
					model: "test/model",
					usage: assistantUsage(),
					stopReason: "toolUse",
					timestamp: 101,
				},
			} as SessionEntry,
			{
				type: "message",
				id: "r-ok",
				parentId: null,
				timestamp: "2026-07-09T00:00:01Z",
				message: {
					role: "toolResult",
					toolCallId: "c-ok",
					toolName: "grep",
					content: [{ type: "text", text: "found" }],
					isError: false,
					timestamp: 102,
				},
			} as unknown as SessionEntry,
			{
				type: "message",
				id: "r-err",
				parentId: null,
				timestamp: "2026-07-09T00:00:01Z",
				message: {
					role: "toolResult",
					toolCallId: "c-err",
					toolName: "read",
					content: [{ type: "text", text: "file not found" }],
					isError: true,
					timestamp: 103,
				},
			} as unknown as SessionEntry,
			{
				...assistantEntry({ timestamp: 110, text: "已排查。" }),
				message: {
					...(
						assistantEntry({ timestamp: 110, text: "已排查。" }) as unknown as {
							message: Record<string, unknown>;
						}
					).message,
					stopReason: "error",
				},
			} as SessionEntry,
		];
		const closedHtml = renderTranscript({ entries, working: false, hideToolActivity: true });
		expect(closedHtml).toContain("Read SplitterGrip component");
		expect(closedHtml).toContain("file not found");
		expect(closedHtml).not.toContain("Find SplitterGrip usage");
	});
});
