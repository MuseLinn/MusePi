/**
 * Where the view lands when a 工具调用汇总 line is clicked, read from the bottom.
 *
 * Two readers click the same line from opposite places:
 *   - at the bottom (following the tail), and
 *   - scrolled up, reading history.
 * The summary is the control, so it is the thing that must not move out from
 * under the pointer. This renders the REAL Transcript with a tall enough
 * transcript that the pane scrolls, scrolls to the bottom, clicks, and reports
 * where the summary line and the revealed cards ended up.
 */
import type { AssistantMessage, SessionEntry } from "@musepi/pi-wire";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

function usage(): AssistantMessage["usage"] {
	return { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { total: 0 } };
}

const BASE = 1_700_000_000_000;
let seq = 0;
const nextTs = (): number => BASE + ++seq * 1000;
const nextIso = (): string => new Date(nextTs()).toISOString();

function userEntry(text: string): SessionEntry {
	const ts = nextTs();
	return {
		type: "message",
		id: `user-${ts}`,
		parentId: null,
		timestamp: nextIso(),
		message: { role: "user", content: text, timestamp: ts },
	};
}

function callEntry(id: string, name: string, args: Record<string, unknown>): SessionEntry {
	const ts = nextTs();
	return {
		type: "message",
		id: `assistant-${id}`,
		parentId: null,
		timestamp: nextIso(),
		message: {
			role: "assistant",
			content: [{ type: "toolCall", id, name, arguments: args }],
			model: "test/model",
			usage: usage(),
			stopReason: "stop",
			timestamp: ts,
		},
	};
}

function resultEntry(id: string, name: string, text: string): SessionEntry {
	const ts = nextTs();
	return {
		type: "message",
		id: `result-${id}`,
		parentId: null,
		timestamp: nextIso(),
		message: {
			role: "toolResult",
			toolCallId: id,
			toolName: name,
			content: [{ type: "text", text }],
			isError: false,
			timestamp: ts,
		},
	} as unknown as SessionEntry;
}

function textEntry(text: string): SessionEntry {
	const ts = nextTs();
	return {
		type: "message",
		id: `assistant-text-${ts}`,
		parentId: null,
		timestamp: nextIso(),
		message: {
			role: "assistant",
			content: [{ type: "text", text }],
			model: "test/model",
			usage: usage(),
			stopReason: "stop",
			timestamp: ts,
		},
	};
}

/** A settled round: a long run (which is what the summary folds), then a reply.
 *  A command count makes a round's summary text identifiable —
 *  the probe re-finds its target row by label after the click re-renders it. */
function round(prefix: string, reply: string, reads: number, commands = 0): SessionEntry[] {
	const out: SessionEntry[] = [userEntry(`${prefix}：检查一下折叠逻辑`)];
	for (let i = 0; i < reads; i++) {
		out.push(callEntry(`${prefix}-r${i}`, "read", { path: `packages/client-core/src/file-${i}.ts` }));
		out.push(resultEntry(`${prefix}-r${i}`, "read", `line ${i}\nline ${i + 1}`));
	}
	for (let i = 0; i < commands; i++) {
		out.push(callEntry(`${prefix}-c${i}`, "bash", { command: `bun test ${i}` }));
		out.push(resultEntry(`${prefix}-c${i}`, "bash", `ok ${i}`));
	}
	out.push(textEntry(reply));
	return out;
}

/** Several rounds so the transcript overflows the 520px pane even before the
 *  clicked run expands. The clicked round's run (8 reads + 3 commands) is
 *  uniquely labelled, so the row can be re-found after the click. */
function transcriptEntries(): SessionEntry[] {
	const entries: SessionEntry[] = [];
	for (let i = 0; i < 4; i++) {
		entries.push(...round(`early${i}`, `第 ${i} 轮改好了：折叠状态改按 entry id 存。`, 3));
	}
	// The clicked round: enough tools that expanding it is taller than the pane,
	// which is what would push a bottom-pinned view off the line just clicked.
	entries.push(...round("target", "最后一轮：把汇总行保留在原位。", 8, 3));
	for (let i = 0; i < 2; i++) {
		entries.push(...round(`late${i}`, `之后第 ${i} 轮`, 2));
	}
	return entries;
}

async function transcript(entries: SessionEntry[]): Promise<React.ReactNode> {
	const { Transcript } = await import("@musepi/client-core/src/components/transcript/Transcript");
	return (
		<div className="gui-transcript" style={{ width: 760, height: 520, padding: "12px 20px", overflow: "auto" }}>
			<Transcript
				entries={entries as never}
				stream={null}
				streamDone
				activeTools={new Map()}
				working={false}
				defaultRoundFoldExpanded
				sessionKey="probe-run-pin"
			/>
		</div>
	);
}

interface Reading {
	paneTop: number;
	paneBottom: number;
	scrollTopBefore: number;
	scrollTopExpanded: number;
	scrollTopCollapsed: number;
	summaryBeforeY: number;
	summaryExpandedY: number;
	/** How far the clicked line moved when the run opened. Zero is the
	 *  contract: the reader keeps looking at the row they clicked. */
	summaryExpandedDelta: number;
	summaryCollapsedY: number;
	/** How far it moved when the run closed again. */
	summaryCollapsedDelta: number;
	summaryVisibleExpanded: boolean;
	visibleCardsExpanded: number;
}

/** Click the target run's summary FROM A MID-PANE READING POSITION and report
 *  where that line lands after expanding, then after collapsing again.
 *
 *  The reader clicks the line they are looking at, so the line is what must
 *  stay still. A bottom re-pin (following the tail) or a virtualizer
 *  compensation that fires mid-animation moves it instead. */
async function clickFrom(body: ParentNode): Promise<Reading | null> {
	const scroller = body.querySelector<HTMLElement>(".gui-transcript");
	if (scroller === null) return null;
	await sleep(150);
	// A reader reviewing the process got there by scrolling UP, and that gesture
	// is what releases the bottom follow (onWheel → setFollowing(false)). Writing
	// `scrollTop` directly never sends that intent, so the bottom pin keeps
	// owning the view and the measurement would report a re-pin instead of the
	// fold's own behaviour.
	scroller.scrollTop = Math.round((scroller.scrollHeight - scroller.clientHeight) * 0.6);
	scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -240, bubbles: true }));
	await sleep(300);
	const pane = scroller.getBoundingClientRect();
	if (pane.height === 0) return null;
	const summariesOf = (): HTMLElement[] => [...body.querySelectorAll<HTMLElement>(".tr-run-summary")];
	// Pick the TARGET run by the commands segment only it carries.
	// Taking "whatever summary is near the top" measured an early round, whose
	// copy of the label is not unique — the numbers then described a different
	// line than the one the scenario names.
	const TARGET_LABEL = /编辑|运行了/;
	const candidates = summariesOf();
	const target = candidates.find(node => TARGET_LABEL.test(node.textContent ?? "")) ?? null;
	if (target === null) return null;
	// Park the line a third of the way down the pane, the way a reader would be
	// looking at it before clicking — again released by a wheel notch, never by
	// a bare scrollTop write.
	scroller.scrollTop += Math.round(target.getBoundingClientRect().top - pane.top - 160);
	scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true }));
	await sleep(300);
	const paneNow = scroller.getBoundingClientRect();
	const beforeY = target.getBoundingClientRect().top;
	const scrollTopBefore = Math.round(scroller.scrollTop);
	const label = target.textContent ?? "";
	// A row's position in DOCUMENT space is `rect.top + scrollTop`: if that
	// changes, content above the row resized (an estimate being replaced by a
	// real measurement, or a sibling growing) — which is a different defect from
	// the viewport moving the row under the pointer.
	const docY = (node: HTMLElement | null): number =>
		node === null ? Number.NaN : Math.round(node.getBoundingClientRect().top + scroller.scrollTop);
	const docBefore = docY(target);
	const heightBefore = scroller.scrollHeight;
	target.click();
	// The fold track animates for 220ms; sample after it settles.
	await sleep(450);
	// The row is re-found by its label: expanding re-renders the row, so the
	// node identity from before the click is stale. A label shared by several
	// runs would silently measure a different line, so its uniqueness is part
	// of the reading.
	const matches = (): HTMLElement[] => summariesOf().filter(node => node.textContent === label);
	const expandedMatches = matches();
	const expanded = expandedMatches[0] ?? null;
	const expandedRect = expanded?.getBoundingClientRect() ?? null;
	const visibleCards = [...body.querySelectorAll<HTMLElement>(".tv-card")].filter(card => {
		const rect = card.getBoundingClientRect();
		return rect.bottom > paneNow.top && rect.top < paneNow.bottom;
	}).length;
	const scrollTopExpanded = Math.round(scroller.scrollTop);
	const heightExpanded = scroller.scrollHeight;
	// Fold it back and measure the return trip too: a collapse that yanks the
	// view is the same defect in the other direction.
	expanded?.click();
	await sleep(450);
	const collapsed = matches()[0] ?? null;
	const collapsedRect = collapsed?.getBoundingClientRect() ?? null;
	return {
		paneTop: Math.round(paneNow.top),
		paneBottom: Math.round(paneNow.bottom),
		label,
		labelMatchesBefore: candidates.filter(node => node.textContent === label).length,
		labelMatchesAfter: expandedMatches.length,
		scrollTopBefore,
		scrollTopExpanded,
		scrollTopCollapsed: Math.round(scroller.scrollTop),
		scrollHeightBefore: heightBefore,
		scrollHeightExpanded: heightExpanded,
		scrollHeightCollapsed: scroller.scrollHeight,
		summaryDocBefore: docBefore,
		summaryDocExpanded: docY(expanded),
		summaryDocCollapsed: docY(collapsed),
		summaryBeforeY: Math.round(beforeY),
		summaryExpandedY: expandedRect === null ? Number.NaN : Math.round(expandedRect.top),
		/** Viewport movement of the line the reader clicked. */
		summaryExpandedDelta: expandedRect === null ? Number.NaN : Math.round(expandedRect.top - beforeY),
		summaryCollapsedY: collapsedRect === null ? Number.NaN : Math.round(collapsedRect.top),
		summaryCollapsedDelta: collapsedRect === null ? Number.NaN : Math.round(collapsedRect.top - beforeY),
		summaryVisibleExpanded:
			expandedRect !== null && expandedRect.top >= paneNow.top && expandedRect.bottom <= paneNow.bottom,
		visibleCardsExpanded: visibleCards,
	};
}

const scenarios = {
	"run-expand-from-history": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(await transcript(transcriptEntries()), root);
			await sleep(250);
		},
		async measure(body: ParentNode) {
			const reading = await clickFrom(body);
			return { elements: {}, ...(reading ?? {}) };
		},
		expect: {
			// The line the reader clicked must stay where they clicked it, both
			// when it opens and when it closes.
			summaryVisibleExpanded: true,
			visibleCardsExpanded: { min: 1 },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
