/**
 * Fold postures: the four states a HarmonyOS device reports, and what each one
 * must actually change.
 *
 * The native side has published `data-harmony-fold` for a while and nothing
 * consumed it — the layout branched on width alone, so a half-folded device got
 * an unfolded one's arrangement and the composer landed on the hinge. This
 * scenario drives the attribute the way the shell does and reads computed
 * style, so "the rule exists" and "the rule applies" cannot be confused.
 *
 * A rule that is written but not matched is invisible in a screenshot at one
 * posture; that is why each posture is measured, including the two that are
 * supposed to change nothing (folded, expanded beyond the width rules).
 */
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

/** The shell skeleton the fold rules key off, with the attributes they need. */
function shellMarkup(fold: string) {
	return (
		<div className="sh-app" data-surface="mobile" data-harmony-fold={fold}>
			<main className="sh-main">
				<div className="sh-transcript">
					{/* The scroll container is `.tr-root`: the row padding lives there,
					 *  not on the shell wrapper, so a stand-in without it would
					 *  measure a rule applied to the wrong element. */}
					<div className="tr-root">
						<p>a reply that must stay clear of the hinge</p>
					</div>
				</div>
			</main>
			<div className="sh-composer">
				<textarea aria-label="composer" />
			</div>
		</div>
	);
}

async function measureFold(fold: string) {
	const read = () => {
		const app = document.querySelector<HTMLElement>(".sh-app");
		const transcript = document.querySelector<HTMLElement>(".sh-transcript");
		const scroll = document.querySelector<HTMLElement>(".tr-root");
		const composer = document.querySelector<HTMLElement>(".sh-composer");
		const cs = (node: HTMLElement | null) => (node ? getComputedStyle(node) : null);
		const box = (node: HTMLElement | null) => {
			const r = node?.getBoundingClientRect();
			return r ? { w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top) } : null;
		};
		const appCs = cs(app);
		const trCs = cs(transcript);
		const compCs = cs(composer);
		return {
			elements: {
				app: readElement(app),
				transcript: readElement(transcript),
				composer: readElement(composer),
			},
			// `column` is the visible fact behind "the composer is in the lower
			// pane": the transcript and the composer are stacked, not overlaid.
			appDirection: appCs?.flexDirection ?? "",
			// Computed values resolve `rem` to px, so the assertion below states
			// pixels: 56rem at the probe's 16px root.
			transcriptMaxWidth: trCs ? Math.round(Number.parseFloat(trCs.maxWidth) || 0) : 0,
			// Read off the real scroll container: the wrapper has no vertical
			// padding, so measuring it would report 0 for every posture and the
			// assertion would pass without proving anything.
			transcriptPaddingBottom: scroll
				? Math.round(Number.parseFloat(getComputedStyle(scroll).paddingBottom) || 0)
				: 0,
			composerRadius: compCs?.borderTopLeftRadius ?? "",
			composerRadiusPx: compCs ? Math.round(Number.parseFloat(compCs.borderTopLeftRadius) || 0) : -1,
			composerBox: box(composer),
			transcriptBox: box(transcript),
			// The composer must sit BELOW the transcript, not on top of it.
			composerBelowTranscript: (() => {
				const t = box(transcript);
				const c = box(composer);
				return t && c ? c.top >= t.top + t.h - 1 : false;
			})(),
		};
	};
	return read();
}

const scenarios = {
	// Laptop mode: stacked, composer in the reachable lower pane, transcript
	// kept clear of the crease.
	"fold-half": {
		async render(root: HTMLElement) {
			await mount(shellMarkup("half") as never, root);
			await new Promise(resolve => setTimeout(resolve, 200));
		},
		async measure() {
			return measureFold("half");
		},
		expect: {
			appDirection: "column",
			// The reply must not end exactly at the hinge.
			transcriptPaddingBottom: { min: 20 },
			// Stacked, so the composer is a pane rather than an overlay card.
			composerRadius: "0px",
			composerBelowTranscript: true,
		},
	},
	// Unfolded: wider reading measure, but still not full bleed.
	"fold-expanded": {
		async render(root: HTMLElement) {
			await mount(shellMarkup("expanded") as never, root);
			await new Promise(resolve => setTimeout(resolve, 200));
		},
		async measure() {
			return measureFold("expanded");
		},
		expect: {
			appDirection: "row",
			transcriptMaxWidth: 896,
		},
	},
	// Two hinges: nothing centres across the seam.
	"fold-dual": {
		async render(root: HTMLElement) {
			await mount(shellMarkup("dual") as never, root);
			await new Promise(resolve => setTimeout(resolve, 200));
		},
		async measure() {
			return measureFold("dual");
		},
		expect: {
			// `none` resolves to 0 here: a centred measure would put half of every
			// line on each side of the hinge, and 0 is the "no cap" reading.
			transcriptMaxWidth: 0,
			appDirection: "row",
		},
	},
	// Folded (outer screen): the phone arrangement stands, untouched.
	"fold-folded": {
		async render(root: HTMLElement) {
			await mount(shellMarkup("folded") as never, root);
			await new Promise(resolve => setTimeout(resolve, 200));
		},
		async measure() {
			return measureFold("folded");
		},
		expect: {
			// The negative assertion: no fold rule may leak into this posture.
			// A number, not the raw `0px` string, so a bound can express it.
			composerRadiusPx: 0,
			// The transcript's own 24px row padding, unchanged by any fold rule:
			// the half-fold rule adds on top of this baseline, so "folded" must
			// still read 24 and not 40.
			transcriptPaddingBottom: 24,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
