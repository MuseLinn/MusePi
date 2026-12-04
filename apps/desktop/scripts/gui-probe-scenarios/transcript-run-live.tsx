/**
 * 工具调用汇总 run summary, in the state the user reports it: a LIVE turn.
 *
 * While the agent works, an earlier settled run can be summarized above the
 * rows that are still arriving. Clicking that summary must reveal its rows in
 * place; the summary must stay where the reader clicked it. This renders the
 * REAL Transcript with `working` on and a live tail, then clicks.
 */
import type { AssistantMessage, SessionEntry } from "@musepi/pi-wire";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

function usage(): AssistantMessage["usage"] {
	return { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { total: 0 } };
}

const BASE = 1_700_000_000_000;
let seq = 0;
const stamp = (): number => BASE + ++seq * 1000;
const iso = (): string => new Date(stamp()).toISOString();

function userEntry(text: string): SessionEntry {
	const ts = stamp();
	return {
		type: "message",
		id: `user-${ts}`,
		parentId: null,
		timestamp: iso(),
		message: { role: "user", content: text, timestamp: ts },
	};
}

function callEntry(id: string, name: string, args: Record<string, unknown>): SessionEntry {
	const ts = stamp();
	return {
		type: "message",
		id: `assistant-${id}`,
		parentId: null,
		timestamp: iso(),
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
	const ts = stamp();
	return {
		type: "message",
		id: `result-${id}`,
		parentId: null,
		timestamp: iso(),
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
	const ts = stamp();
	return {
		type: "message",
		id: `assistant-text-${ts}`,
		parentId: null,
		timestamp: iso(),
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

/** A live turn: one settled run of reads/edits, then text, then work in flight. */
function liveTurn(): SessionEntry[] {
	const out: SessionEntry[] = [userEntry("去掉重复的 typeof window 判断，然后跑测试")];
	for (let i = 0; i < 2; i++) {
		out.push(callEntry(`r${i}`, "read", { path: `packages/client-core/src/file-${i}.ts` }));
		out.push(resultEntry(`r${i}`, "read", `line ${i}\nline ${i + 1}`));
	}
	for (let i = 0; i < 2; i++) {
		out.push(callEntry(`e${i}`, "edit", { path: `packages/client-core/src/file-${i}.ts` }));
		out.push(resultEntry(`e${i}`, "edit", `Updated ${i + 1} file(s)`));
	}
	out.push(callEntry("b0", "bash", { command: "bun test src/foo.test.ts" }));
	out.push(resultEntry("b0", "bash", "tests passed"));
	out.push(textEntry("去掉重复的 typeof window 判断，SSR 场景下 open 已经不是 undefined 了。"));
	// In-flight work: a call whose result has not landed yet.
	out.push(callEntry("live1", "bash", { command: "bun run test --watch" }));
	return out;
}

async function transcript(entries: SessionEntry[]): Promise<React.ReactNode> {
	const { Transcript } = await import("@musepi/client-core/src/components/transcript/Transcript");
	return (
		<div className="gui-transcript" style={{ width: 760, height: 520, padding: "12px 20px", overflow: "auto" }}>
			<Transcript
				entries={entries as never}
				stream={null}
				streamDone={false}
				activeTools={
					new Map([
						[
							"live1",
							{
								toolCallId: "live1",
								toolName: "bash",
								args: { command: "bun run test --watch" },
								startedAt: Date.now() - 4500,
							},
						],
					]) as never
				}
				working
				sessionKey="probe-run-live"
			/>
		</div>
	);
}

const scenarios = {
	"run-expand-live": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(await transcript(liveTurn()), root);
			await sleep(250);
		},
		async measure(body: ParentNode) {
			const scroller = body.querySelector<HTMLElement>(".tr-root");
			const before = body.querySelector<HTMLElement>(".tr-run-summary");
			const beforeRect = before?.getBoundingClientRect() ?? null;
			// Scroll so the summary sits mid-pane, the way a reader clicks it.
			if (scroller !== null && beforeRect !== null) {
				const pane = scroller.getBoundingClientRect();
				scroller.scrollTop += Math.round(beforeRect.top - pane.top - 120);
				await sleep(150);
			}
			const summary = body.querySelector<HTMLElement>(".tr-run-summary");
			const summaryRect = summary?.getBoundingClientRect() ?? null;
			summary?.click();
			await sleep(500);
			const cards = [...body.querySelectorAll<HTMLElement>(".tv-card")];
			const summaryAfter = body.querySelector<HTMLElement>(".tr-run-summary");
			const pane = scroller?.getBoundingClientRect() ?? null;
			const visibleCards = cards.filter(card => {
				const rect = card.getBoundingClientRect();
				return pane !== null && rect.bottom > pane.top && rect.top < pane.bottom;
			});
			return {
				elements: {},
				summaryBefore: summary?.textContent ?? null,
				summaryVisibleBefore: summaryRect !== null && pane !== null && summaryRect.top < pane.bottom,
				// After the click: does the summary line still exist? Does the
				// revealed content sit in the pane the reader is looking at?
				summaryAfterExists: summaryAfter !== null,
				summaryAfterText: summaryAfter?.textContent ?? null,
				cardCount: cards.length,
				visibleCardCount: visibleCards.length,
				firstVisibleCardY: visibleCards[0]
					? Math.round(visibleCards[0].getBoundingClientRect().top)
					: null,
				paneTop: pane ? Math.round(pane.top) : null,
				paneBottom: pane ? Math.round(pane.bottom) : null,
				scrollTop: scroller ? Math.round(scroller.scrollTop) : null,
				scrollHeight: scroller ? Math.round(scroller.scrollHeight) : null,
			};
		},
		expect: {
			// The reader's click must land on something: the revealed cards stay in
			// the pane after expanding, and the summary line keeps existing.
			cardCount: { min: 1 },
			summaryAfterExists: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
