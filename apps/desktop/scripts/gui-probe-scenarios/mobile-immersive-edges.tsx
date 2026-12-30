/**
 * The phone's immersive edges: a long conversation must dissolve into the
 * header above and the composer below instead of being cut by a hard line.
 *
 * What is asserted is the CSS contract the transcript writes: the scroller
 * carries `data-top-scroll` / `data-bottom-scroll` only when it really
 * overflows past that edge, and the phone stylesheet turns those attributes
 * into a mask. Measured, not eyeballed — the failure mode this catches is a
 * mask that is always on (a short conversation would lose its first and last
 * line) or never on (no feather at all).
 */
import type { AssistantMessage, SessionEntry } from "@musepi/pi-wire";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

function usage(): AssistantMessage["usage"] {
	return { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { total: 0 } };
}
const BASE = 1_700_000_000_000;
let seq = 0;
const nt = () => BASE + ++seq * 1000;
const ni = () => new Date(nt()).toISOString();

function conversation(rounds: number): SessionEntry[] {
	const out: SessionEntry[] = [];
	for (let r = 0; r < rounds; r++) {
		const ts = nt();
		out.push({
			type: "message",
			id: `u-${ts}`,
			parentId: null,
			timestamp: ni(),
			message: { role: "user", content: `第 ${r} 轮：这条消息够长，用来把手机上的会话撑出滚动。`, timestamp: ts },
		});
		const ats = nt();
		out.push({
			type: "message",
			id: `a-${ats}`,
			parentId: null,
			timestamp: ni(),
			message: {
				role: "assistant",
				content: [{ type: "text", text: `回复 ${r}：${"这一行模拟真实会话里的长回答。".repeat(4)}` }],
				model: "test",
				usage: usage(),
				stopReason: "stop",
				timestamp: ats,
			},
		});
	}
	return out;
}

/** The phone shell, reduced to the boxes the feather depends on. */
function phone(children: React.ReactNode): React.ReactNode {
	return (
		<div
			className="sh-app"
			data-surface="mobile"
			style={{ width: 390, height: 844, display: "flex", flexDirection: "column" }}
		>
			<header className="sh-header" style={{ minHeight: 56, flex: "none" }} />
			<main className="sh-main" style={{ flex: 1, minHeight: 0, display: "flex" }}>
				<section
					className="sh-content"
					data-rail="false"
					style={{ flex: 1, minWidth: 0, minHeight: 0, overflow: "hidden" }}
				>
					<div
						className="sh-transcript"
						style={{ display: "flex", flexDirection: "column", minHeight: 0, height: "100%" }}
					>
						{children}
					</div>
				</section>
			</main>
			<div className="sh-composer" style={{ minHeight: 96, flex: "none" }} />
		</div>
	);
}

const scenarios = {
	"mobile-immersive-edges": {
		preset: "phone",
		capture: ".sh-app",
		rootClasses: ["sh-mobile", "sh-has-tabbar"],
		async render(root: HTMLElement) {
			const { Transcript } = await import("@musepi/client-core/src/components/transcript/Transcript");
			await mount(
				phone(
					<Transcript
						entries={conversation(24) as never}
						stream={null}
						streamDone
						activeTools={new Map()}
						working={false}
						defaultRoundFoldExpanded
						sessionKey="probe-immersive"
					/>,
				) as never,
				root,
			);
			await sleep(400);
			// Land mid-scroll: both edges are covered, which is the state the
			// two-ramp mask exists for. Positioned from the SCROLLABLE distance,
			// not from scrollHeight — content shorter than 45% of its own height
			// would clamp to the bottom and the assertion would measure a
			// different state in each theme.
			const scroller = root.querySelector<HTMLElement>(".tr-root");
			if (scroller !== null) {
				scroller.scrollTop = (scroller.scrollHeight - scroller.clientHeight) * 0.5;
				await sleep(250);
			}
		},
		async measure(body: ParentNode) {
			const scroller = body.querySelector<HTMLElement>(".tr-root");
			const header = body.querySelector<HTMLElement>(".sh-header");
			const composer = body.querySelector<HTMLElement>(".sh-composer");
			const style = (node: HTMLElement | null) => (node === null ? null : getComputedStyle(node));
			return {
				elements: {
					header: readElement(header),
					scroller: readElement(scroller),
					composer: readElement(composer),
				},
				// The attributes the transcript writes, read back after the scroll.
				topScroll: scroller?.dataset.topScroll ?? null,
				bottomScroll: scroller?.dataset.bottomScroll ?? null,
				// The masks that make those attributes visible. Kept as
				// booleans: the expectation vocabulary compares strings exactly,
				// and the browser's own serialisation of a gradient is not a
				// contract worth pinning.
				scrollerHasMask: Boolean(style(scroller)?.maskImage && style(scroller)?.maskImage !== "none"),
				// The header is in flow and never has content under it, so it must
				// NOT carry a mask: a static one would fade its own buttons' edges.
				headerHasMask: Boolean(style(header)?.maskImage && style(header)?.maskImage !== "none"),
				// The composer keeps painting over the transcript rather than
				// starting with a line.
				composerBackground: style(composer)?.backgroundImage ?? null,
				// No live blur on the full-width bands: that is the 0.8.0 frame cost.
				headerBackdrop: style(header)?.backdropFilter ?? null,
				// The scroller must still be the scroller.
				overflows: scroller === null ? null : scroller.scrollHeight > scroller.clientHeight,
			};
		},
		expect: {
			// Both edges covered mid-scroll → both attributes on.
			topScroll: "true",
			bottomScroll: "true",
			overflows: true,
			// A mask is present on the scroller; the in-flow header keeps a clean
			// edge, and neither full-width band blurs its backdrop (0.8.0 frame cost).
			scrollerHasMask: true,
			headerHasMask: false,
			// The 0.8.0 constraint: neither full-width band blurs its backdrop.
			headerBackdrop: "none",
		},
	},
	"mobile-immersive-short": {
		preset: "phone",
		capture: ".sh-app",
		rootClasses: ["sh-mobile", "sh-has-tabbar"],
		async render(root: HTMLElement) {
			const { Transcript } = await import("@musepi/client-core/src/components/transcript/Transcript");
			await mount(
				phone(
					<Transcript
						entries={conversation(1) as never}
						stream={null}
						streamDone
						activeTools={new Map()}
						working={false}
						defaultRoundFoldExpanded
						sessionKey="probe-immersive-short"
					/>,
				) as never,
				root,
			);
			await sleep(400);
		},
		async measure(body: ParentNode) {
			const scroller = body.querySelector<HTMLElement>(".tr-root");
			return {
				topScroll: scroller?.dataset.topScroll ?? null,
				bottomScroll: scroller?.dataset.bottomScroll ?? null,
				overflows: scroller === null ? null : scroller.scrollHeight > scroller.clientHeight,
			};
		},
		// A conversation that fits keeps clean edges: no fade on its first or
		// last line, which is the bug a fixed mask would introduce.
		expect: {
			topScroll: "false",
			bottomScroll: "false",
			overflows: false,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
