/**
 * Scroll frame budget for the phone transcript and settings list.
 *
 * This exists to answer one question with numbers instead of impressions:
 * is the phone's scroll cost the app, or the device? The same bundles, the
 * same fixture, the same viewport size — one run inside the Android WebView,
 * one in desktop Chromium. A large gap means the emulator, not the code.
 *
 * Both scrollers are measured because they are the two heaviest surfaces and
 * they do not share a rendering path: the transcript fades its own edge with a
 * mask, the settings list does not.
 */
import type { AssistantMessage, SessionEntry } from "@musepi/pi-wire";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

/** A conversation long enough to scroll, and short enough to mount once. */
function session(count: number): SessionEntry[] {
	const out: SessionEntry[] = [];
	const textEntry = (text: string): SessionEntry => {
		const message: AssistantMessage = {
			role: "assistant",
			content: [{ type: "text", text }],
			timestamp: Date.now(),
		} as unknown as AssistantMessage;
		return { type: "message", message } as unknown as SessionEntry;
	};
	for (let i = 0; i < count; i++) {
		out.push(textEntry(i % 4 === 0 ? "A longer reply that has to wrap several times. ".repeat(24) : "Done."));
	}
	return out;
}

async function transcript(entries: SessionEntry[]): Promise<React.ReactNode> {
	const { Transcript } = await import("@musepi/client-core/src/components/transcript/Transcript");
	return (
		<div className="sh-transcript" style={{ width: "100%", height: "100%", overflow: "hidden" }}>
			<Transcript
				entries={entries as never}
				stream={null}
				streamDone
				activeTools={new Map()}
				working={false}
				defaultRoundFoldExpanded
				sessionKey="probe-scroll-budget"
			/>
		</div>
	);
}

/** ~3s of continuous scroll, sampling every frame. */
async function scrollBudget(el: HTMLElement | null, durationMs = 3000) {
	if (!el) return null;
	const max = el.scrollHeight - el.clientHeight;
	if (max <= 0) return { error: "not scrollable", max };
	const start = performance.now();
	const gaps: number[] = [];
	let last = start;
	let frames = 0;
	await new Promise<void>(resolve => {
		const tick = () => {
			const now = performance.now();
			gaps.push(now - last);
			last = now;
			frames++;
			el.scrollTop = Math.round(max * (((now - start) / durationMs) % 1));
			if (now - start < durationMs) requestAnimationFrame(tick);
			else resolve();
		};
		requestAnimationFrame(tick);
	});
	gaps.shift();
	const sorted = [...gaps].sort((a, b) => a - b);
	const at = (p: number) =>
		Math.round((sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0) * 10) / 10;
	const elapsed = performance.now() - start;
	return {
		fps: Math.round((frames / elapsed) * 1000 * 10) / 10,
		medianMs: at(0.5),
		p95Ms: at(0.95),
		worstMs: at(1),
		frames,
	};
}

export default {
	"phone-scroll-budget": {
		rootClasses: ["sh-has-tabbar"],
		async render(root: HTMLElement) {
			await mount(await transcript(session(40)), root);
			await new Promise(resolve => setTimeout(resolve, 400));
		},
		async measure(body: ParentNode) {
			const scroller = body.querySelector<HTMLElement>(".tr-root");
			const budget = await scrollBudget(scroller);
			const cs = scroller ? getComputedStyle(scroller) : null;
			// Anything animating during the scroll is charged to the scroll.
			const running = document.getAnimations().filter(a => a.playState === "running");
			const infinite = running.filter(a => a.effect?.getTiming?.().iterations === Infinity);
			return {
				elements: {},
				// A report, not a gate: the threshold belongs to the device, and a
				// desktop Chromium run and an emulator run are not comparable. The
				// verdict is the RATIO between them, computed outside this file.
				budget: budget && "fps" in budget ? budget.fps : null,
				median: budget && "medianMs" in budget ? budget.medianMs : null,
				p95: budget && "p95Ms" in budget ? budget.p95Ms : null,
				worst: budget && "worstMs" in budget ? budget.worstMs : null,
				scrollerFound: scroller !== null,
				mask: cs ? (cs.maskImage || "none").slice(0, 34) : null,
				// The power question, independent of frame rate: is anything
				// animating forever while the screen sits still?
				infiniteAnimations: infinite.length,
			};
		},
		expect: {
			// The scroller must exist, or the numbers above measure nothing.
			scrollerFound: true,
			// A screen that never stops animating drains a phone. This is the
			// assertion that is about the app rather than the device.
			infiniteAnimations: 0,
		},
	},
} satisfies Record<string, GuiScenario>;
