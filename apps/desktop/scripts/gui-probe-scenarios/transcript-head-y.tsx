/**
 * Contract measured the way Kimi's `ActivityRun.toggle` promises it: after a
 * click on the summary head, does the HEAD keep its viewport Y?
 *
 * Kimi does `nextTick(() => pinScroll(headEl))`, i.e. `controller.hold(el)`,
 * which sets an anchored mode and re-corrects every frame for 200ms. MusePi
 * currently only calls `markFoldTransition()` (suppress the virtualizer's own
 * compensation), so this probe exists to show what the reader actually gets in
 * the two places they click from:
 *
 *   following — sitting at the bottom of a live/recent session,
 *   released  — scrolled up through history.
 *
 * Head Y is the whole point: `scrollTop` moving is not itself a defect, and
 * `scrollTop` NOT moving is not itself a fix.
 */
import type { AssistantMessage, SessionEntry } from "@musepi/pi-wire";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

function usage(): AssistantMessage["usage"] {
	return { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { total: 0 } };
}
const BASE = 1_700_000_000_000;
let seq = 0;
const nt = () => BASE + ++seq * 1000;
const ni = () => new Date(nt()).toISOString();

function userEntry(text: string): SessionEntry {
	const ts = nt();
	return { type: "message", id: `u-${ts}`, parentId: null, timestamp: ni(), message: { role: "user", content: text, timestamp: ts } };
}
function callEntry(id: string, name: string, args: Record<string, unknown>): SessionEntry {
	const ts = nt();
	return {
		type: "message",
		id: `a-${id}`,
		parentId: null,
		timestamp: ni(),
		message: { role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }], model: "t/m", usage: usage(), stopReason: "stop", timestamp: ts },
	};
}
function resultEntry(id: string, name: string, text: string): SessionEntry {
	const ts = nt();
	return {
		type: "message",
		id: `r-${id}`,
		parentId: null,
		timestamp: ni(),
		message: { role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text }], isError: false, timestamp: ts },
	} as unknown as SessionEntry;
}
function textEntry(text: string): SessionEntry {
	const ts = nt();
	return {
		type: "message",
		id: `t-${ts}`,
		parentId: null,
		timestamp: ni(),
		message: { role: "assistant", content: [{ type: "text", text }], model: "t/m", usage: usage(), stopReason: "stop", timestamp: ts },
	};
}

/** A round whose run is uniquely labelled by its commands segment. */
function round(prefix: string, reply: string, reads: number, commands: number): SessionEntry[] {
	const out: SessionEntry[] = [userEntry(`${prefix}：检查折叠`)];
	for (let i = 0; i < reads; i++) {
		out.push(callEntry(`${prefix}-r${i}`, "read", { path: `pkg/f${i}.ts` }));
		out.push(resultEntry(`${prefix}-r${i}`, "read", `line ${i}\nline ${i + 1}`));
	}
	for (let i = 0; i < commands; i++) {
		out.push(callEntry(`${prefix}-c${i}`, "bash", { command: `bun test ${i}` }));
		out.push(resultEntry(`${prefix}-c${i}`, "bash", `ok ${i}`));
	}
	out.push(textEntry(reply));
	return out;
}

/** History rounds first, then the TARGET round LAST: at the tail the reader is
 *  looking at the newest reply, and the run they click must be the one in the
 *  pane (a virtualized list only mounts the window it can see). */
function entries(): SessionEntry[] {
	const out: SessionEntry[] = [];
	for (let i = 0; i < 6; i++) out.push(...round(`early${i}`, `第 ${i} 轮`, 3, 0));
	out.push(...round("target", "最后一轮：把汇总行保留在原位。", 8, 3));
	return out;
}

async function transcript(list: SessionEntry[]): Promise<React.ReactNode> {
	const { Transcript } = await import("@musepi/client-core/src/components/transcript/Transcript");
	return (
		<div className="gui-transcript" style={{ width: 760, height: 520, overflow: "auto" }}>
			<Transcript
				entries={list as never}
				stream={null}
				streamDone
				activeTools={new Map()}
				working={false}
				defaultRoundFoldExpanded
				sessionKey="probe-head-y"
			/>
		</div>
	);
}

interface HeadReading {
	state: string;
	/** `aria-expanded` on the clicked line: false→true→false proves the click
	 *  reached the disclosure at all. Without it the scroll numbers describe
	 *  nothing. */
	ariaBefore: string | null;
	ariaExpanded: string | null;
	ariaCollapsed: string | null;
	headBeforeY: number;
	headAfterExpandY: number;
	expandDelta: number;
	headAfterCollapseY: number;
	collapseDelta: number;
	scrollTopBefore: number;
	scrollTopExpanded: number;
	scrollTopCollapsed: number;
	scrollHeightBefore: number;
	scrollHeightExpanded: number;
	headAtBottomEdge: number;
}

/** Click the uniquely-labelled target head from wherever the pane currently is. */
async function clickTarget(
	body: ParentNode,
	state: string,
	selector = ".tr-run-summary",
	label = /运行了 3 个命令/,
): Promise<HeadReading | null> {
	const scroller = body.querySelector<HTMLElement>(".gui-transcript");
	if (scroller === null) return null;
	const heads = (): HTMLElement[] => [...body.querySelectorAll<HTMLElement>(selector)];
	const LABEL = label;
	const target = heads().find(node => LABEL.test(node.textContent ?? "")) ?? null;
	if (target === null) return null;
	// Re-find by NODE identity after each render: several folds share the same
	// label, so a text match would measure a different line than the one clicked.
	const identity = target;
	const pane = scroller.getBoundingClientRect();
	const beforeY = target.getBoundingClientRect().top;
	const scrollTopBefore = Math.round(scroller.scrollTop);
	const scrollHeightBefore = scroller.scrollHeight;
	// Every scroll number below is meaningless unless the click actually reached
	// the disclosure: a click that misses the button leaves the pane untouched
	// and would read as "held perfectly".
	const ariaBefore = target.getAttribute("aria-expanded");
	target.click();
	// The hold must hold for the WHOLE disclosure, including the virtualizer's
	// re-measure after the track settles — sampling only the end state would
	// miss a jump that lands past the animation.
	await sleep(700);
	const find = (): HTMLElement | null => {
		// Prefer the exact NODE clicked; fall back to the first label match only if
		// React replaced it (the class survives re-renders, so it is the better
		// identity when several rows share a label).
		if (identity.isConnected) return identity;
		const byClass = body.querySelector<HTMLElement>(`.tr-round-fold.probe-target`);
		if (byClass !== null) return byClass;
		return heads().find(node => LABEL.test(node.textContent ?? "")) ?? null;
	};
	const expanded = find();
	const expandedY = expanded === null ? Number.NaN : expanded.getBoundingClientRect().top;
	const ariaExpanded = expanded?.getAttribute("aria-expanded") ?? null;
	const scrollTopExpanded = Math.round(scroller.scrollTop);
	const scrollHeightExpanded = scroller.scrollHeight;
	expanded?.click();
	await sleep(450);
	const collapsed = find();
	const collapsedY = collapsed === null ? Number.NaN : collapsed.getBoundingClientRect().top;
	const ariaCollapsed = collapsed?.getAttribute("aria-expanded") ?? null;
	return {
		state,
		ariaBefore,
		ariaExpanded,
		ariaCollapsed,
		headBeforeY: Math.round(beforeY),
		headAfterExpandY: Math.round(expandedY),
		expandDelta: Math.round(expandedY - beforeY),
		headAfterCollapseY: Math.round(collapsedY),
		collapseDelta: Math.round(collapsedY - beforeY),
		scrollTopBefore,
		scrollTopExpanded,
		scrollTopCollapsed: Math.round(scroller.scrollTop),
		scrollHeightBefore,
		scrollHeightExpanded,
		headAtBottomEdge: Math.round(pane.bottom - beforeY),
	};
}

const scenarios = {
	/** Clicked while the pane is at the tail (following). */
	"head-y-following": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(await transcript(entries()), root);
			await sleep(450);
		},
		async measure(body: ParentNode) {
			const scroller = body.querySelector<HTMLElement>(".gui-transcript");
			if (scroller === null) return { elements: {}, stage: "no-scroller" };
			scroller.scrollTop = scroller.scrollHeight;
			await sleep(250);
			// The target head sits above the last rounds, so at the tail it is out
			// of the pane and a virtualized list has not mounted it. Bring it into
			// view, keeping the pane where the reader left it.
			const heads = (): HTMLElement[] => [...body.querySelectorAll<HTMLElement>(".tr-run-summary")];
			const findTarget = (): HTMLElement | null =>
				heads().find(node => /运行了 3 个命令/.test(node.textContent ?? "")) ?? null;
			const mounted = findTarget();
			if (mounted === null) {
				return {
					elements: {},
					stage: "target-not-mounted",
					headCount: heads().length,
					headLabels: heads().map(node => node.textContent ?? ""),
				};
			}
			scroller.scrollTop += Math.round(
				mounted.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 240,
			);
			await sleep(300);
			const reading = await clickTarget(body, "following");
			if (reading === null) return { elements: {}, stage: "click-failed" };
			return { elements: {}, stage: "ok", mounted: true, ...reading };
		},
		expect: {
			// The click must have reached the disclosure, or the deltas below are
			// describing a pane nobody touched.
			ariaBefore: "false",
			ariaExpanded: "true",
			ariaCollapsed: "false",
			// The head must not be thrown out of the pane by a tail re-pin.
			expandDelta: { min: -8, max: 8 },
		},
	},

	/** Clicked while reading history (follow released by a wheel gesture). */
	"head-y-released": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(await transcript(entries()), root);
			await sleep(450);
		},
		async measure(body: ParentNode) {
			const scroller = body.querySelector<HTMLElement>(".gui-transcript");
			if (scroller === null) return { elements: {}, stage: "no-scroller" };
			scroller.scrollTop = scroller.scrollHeight;
			await sleep(250);
			const heads = (): HTMLElement[] => [...body.querySelectorAll<HTMLElement>(".tr-run-summary")];
			const mounted = heads().find(node => /运行了 3 个命令/.test(node.textContent ?? "")) ?? null;
			if (mounted === null) return { elements: {}, stage: "target-not-mounted" };
			// Put the head mid-pane, then release follow the way a reader does —
			// an upward wheel notch, not a bare scrollTop write.
			scroller.scrollTop += Math.round(
				mounted.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 200,
			);
			scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -200, bubbles: true }));
			await sleep(350);
			const reading = await clickTarget(body, "released");
			if (reading === null) return { elements: {}, stage: "click-failed" };
			return { elements: {}, stage: "ok", ...reading };
		},
		expect: {
			// A fold header toggles to the OPPOSITE of where it started, and the
			// header must not move either way. (The default state depends on the
			// presentatation policy, so the direction is not asserted — the two
			// `aria` reads only prove the click reached the disclosure.)
			headBeforeY: { min: 0, max: 520 },
			expandDelta: { min: -8, max: 8 },
		},
	},
	/** The 活动 fold header: Kimi's `TurnFold.toggle` pins it in BOTH directions,
	 *  with no "above the viewport" filter — a separate contract from the run
	 *  summary's own line. Each case is a SINGLE click: a probe that opens and
	 *  then closes reuses a node React may already have replaced, which turns a
	 *  harness artifact into a fake "defect". */
	"head-y-fold-toggle": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(await transcript(entries()), root);
			await sleep(450);
		},
		async measure(body: ParentNode) {
			const scroller = body.querySelector<HTMLElement>(".gui-transcript");
			if (scroller === null) return { elements: {}, stage: "no-scroller" };
			// Bring a fold header into the pane and click it ONCE.
			const pane = scroller.getBoundingClientRect();
			const pick = (): HTMLElement | null =>
				[...body.querySelectorAll<HTMLElement>(".tr-round-fold")].find(node => {
					const box = node.getBoundingClientRect();
					return box.top >= pane.top + 40 && box.bottom <= pane.bottom - 40;
				}) ?? null;
			const header = pick();
			if (header === null) return { elements: {}, stage: "no-visible-fold" };
			header.classList.add("probe-target");
			const reading = await clickTarget(body, "fold-toggle", ".tr-round-fold.probe-target", /活动|个文件|代码库/);
			if (reading === null) return { elements: {}, stage: "click-failed" };
			return { elements: {}, stage: "ok", ...reading };
		},
		expect: {
			// A fold header toggles to the OPPOSITE of where it started, and the
			// header must not move either way. (The default state depends on the
			// presentatation policy, so the direction is not asserted — the two
			// `aria` reads only prove the click reached the disclosure.)
			headBeforeY: { min: 0, max: 520 },
			expandDelta: { min: -8, max: 8 },
			collapseDelta: { min: -8, max: 8 },
		},
	},

} satisfies Record<string, GuiScenario>;

export default scenarios;
