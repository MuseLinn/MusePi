/**
 * Empty-state suggestion chips (the kirocrew-inspired reference) beside a
 * shared Cancel / Create pair, so the form language can be compared to the
 * chips rather than guessed from the dialogs alone.
 */
import type { CSSProperties, ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

const scene = (): ReactNode => (
	<div
		className="chip-reference-scene"
		style={
			{
				width: 560,
				padding: "48px 32px 40px",
				background: "var(--color-background)",
				color: "var(--color-text)",
			} as CSSProperties
		}
	>
		<div className="gui-suggest" data-chip-reference="">
			<button type="button" className="gui-suggest-chip">
				<span>Write a brief</span>
			</button>
			<button type="button" className="gui-suggest-chip">
				<span>Plan the week</span>
			</button>
			<button type="button" className="gui-suggest-chip">
				<span>Review the diff</span>
			</button>
		</div>
		<div
			style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 28 }}
			data-chip-reference-actions=""
		>
			<button type="button" className="gui-btn">
				Cancel
			</button>
			<button type="button" className="gui-btn gui-btn-primary">
				Create
			</button>
		</div>
		<input className="gui-input" defaultValue="Hagen" aria-label="Name" style={{ marginTop: 20, width: "100%" }} />
	</div>
);

const scenarios = {
	"empty-state chips reference": {
		capture: ".chip-reference-scene",
		async render(root) {
			await mount(scene(), root);
			await sleep(200);
			return undefined;
		},
		measure(body) {
			const chip = body.querySelector<HTMLElement>(".gui-suggest-chip");
			const btn =
				[...body.querySelectorAll<HTMLElement>(".gui-btn")].find(
					el => !el.classList.contains("gui-btn-primary"),
				) ?? null;
			const input = body.querySelector<HTMLElement>(".gui-input");
			const styleOf = (el: HTMLElement | null) => (el ? getComputedStyle(el) : null);
			const chipStyle = styleOf(chip);
			const btnStyle = styleOf(btn);
			const inputStyle = styleOf(input);
			return {
				elements: {
					chip: readElement(chip),
					button: readElement(btn),
					input: readElement(input),
					chipBg: chipStyle?.backgroundColor ?? "",
					btnBg: btnStyle?.backgroundColor ?? "",
					inputBg: inputStyle?.backgroundColor ?? "",
					chipShadow: chipStyle?.boxShadow ?? "",
					btnShadow: btnStyle?.boxShadow ?? "",
					inputShadow: inputStyle?.boxShadow ?? "",
					btnBorder: btnStyle?.borderWidth ?? "",
					usesControlWell:
						(btnStyle?.boxShadow ?? "").includes("var(--control-rim)") ||
						(inputStyle?.boxShadow ?? "").includes("inset 0 1px 0") &&
							!(inputStyle?.boxShadow ?? "").includes("inset 0 -1px 0"),
				},
			};
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
