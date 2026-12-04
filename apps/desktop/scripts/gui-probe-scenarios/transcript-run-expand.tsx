/**
 * 工具调用汇总 run summary: clicking it must reveal its rows IN PLACE.
 *
 * The summary line is replaced by the run's rows when expanded. What matters is
 * that the revealed content lands where the reader is looking: a run that
 * expands above (or below) the viewport leaves a blank spot and the summary
 * just vanishes. This renders the REAL Transcript in a real scroller and
 * screenshots before/after the click.
 */
import type { AssistantMessage, SessionEntry } from "@musepi/pi-wire";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

function usage(): AssistantMessage["usage"] {
	return { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { total: 0 } };
}

let seq = 0;
function userEntry(text: string): SessionEntry {
	seq++;
	return {
		type: "message",
		id: `user-${seq}`,
		parentId: null,
		timestamp: new Date(1_700_000_000_000 + seq * 1000).toISOString(),
		message: { role: "user", content: text, timestamp: 1_700_000_000_000 + seq * 1000 },
	};
}

function callEntry(id: string, name: string, args: Record<string, unknown>): SessionEntry {
	seq++;
	return {
		type: "message",
		id: `assistant-${id}`,
		parentId: null,
		timestamp: new Date(1_700_000_000_000 + seq * 1000).toISOString(),
		message: {
			role: "assistant",
			content: [{ type: "toolCall", id, name, arguments: args }],
			model: "test/model",
			usage: usage(),
			stopReason: "stop",
			timestamp: 1_700_000_000_000 + seq * 1000,
		},
	};
}

function resultEntry(id: string, name: string, text: string): SessionEntry {
	seq++;
	return {
		type: "message",
		id: `result-${id}`,
		parentId: null,
		timestamp: new Date(1_700_000_000_000 + seq * 1000).toISOString(),
		message: {
			role: "toolResult",
			toolCallId: id,
			toolName: name,
			content: [{ type: "text", text }],
			isError: false,
			timestamp: 1_700_000_000_000 + seq * 1000,
		},
	} as unknown as SessionEntry;
}

function textEntry(text: string): SessionEntry {
	seq++;
	return {
		type: "message",
		id: `assistant-text-${seq}`,
		parentId: null,
		timestamp: new Date(1_700_000_000_000 + seq * 1000).toISOString(),
		message: {
			role: "assistant",
			content: [{ type: "text", text }],
			model: "test/model",
			usage: usage(),
			stopReason: "stop",
			timestamp: 1_700_000_000_000 + seq * 1000,
		},
	};
}

/** A completed round whose process is one long run of tool calls. */
function round(prefix: string, reply: string): SessionEntry[] {
	const out: SessionEntry[] = [userEntry(`${prefix} 帮我看看这段代码`)];
	for (let i = 0; i < 4; i++) {
		out.push(callEntry(`${prefix}-r${i}`, "read", { path: `packages/client-core/src/file-${i}.ts` }));
		out.push(resultEntry(`${prefix}-r${i}`, "read", `line ${i}\nline ${i + 1}\nline ${i + 2}`));
	}
	for (let i = 0; i < 2; i++) {
		out.push(callEntry(`${prefix}-e${i}`, "edit", { path: `packages/client-core/src/file-${i}.ts` }));
		out.push(resultEntry(`${prefix}-e${i}`, "edit", `Updated ${i} file(s)`));
	}
	out.push(callEntry(`${prefix}-b0`, "bash", { command: "bun test" }));
	out.push(resultEntry(`${prefix}-b0`, "bash", "tests passed"));
	out.push(textEntry(reply));
	return out;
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
				sessionKey="probe-run-expand"
			/>
		</div>
	);
}

const scenarios = {
	"run-expand-in-place": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(await transcript(round("a", "改好了。")), root);
			await sleep(200);
		},
		async measure(body: ParentNode) {
			const before = body.querySelector<HTMLElement>(".tr-run-summary");
			const beforeBox = before?.getBoundingClientRect() ?? null;
			before?.click();
			await sleep(400);
			const afterCards = [...body.querySelectorAll<HTMLElement>("\.tv-card")];
			const summary = body.querySelector<HTMLElement>(".tr-run-summary");
			const firstCard = afterCards[0] ?? null;
			const scroller = body.querySelector<HTMLElement>(".tr-root");
			const scrollerBox = scroller?.getBoundingClientRect() ?? null;
			return {
				elements: {
					summaryAfter: readElement(summary),
					firstCard: readElement(firstCard),
					scroller: readElement(scroller),
				},
				summaryTextBefore: before?.textContent ?? null,
				summaryBoxBefore: beforeBox
					? { y: Math.round(beforeBox.y), h: Math.round(beforeBox.height) }
					: null,
				cardCount: afterCards.length,
				// Where the revealed content sits relative to the pane: a card
				// outside [top, bottom] is content the reader cannot see.
				cardVisible:
					firstCard !== null &&
					scrollerBox !== null &&
					(() => {
						const card = firstCard.getBoundingClientRect();
						return card.bottom > scrollerBox.top && card.top < scrollerBox.bottom;
					})(),
				firstCardY: firstCard ? Math.round(firstCard.getBoundingClientRect().y) : null,
				scrollerTop: scrollerBox ? Math.round(scrollerBox.top) : null,
				scrollerBottom: scrollerBox ? Math.round(scrollerBox.bottom) : null,
				scrollTop: scroller ? Math.round(scroller.scrollTop) : null,
			};
		},
		expect: {
			// Expanding a run must show its rows where the reader clicked.
			cardCount: { min: 1 },
			firstCard: { "box.h": { min: 12 } },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
