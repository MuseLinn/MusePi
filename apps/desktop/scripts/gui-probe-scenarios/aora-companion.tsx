import { setLocale } from "@musepi/client-core";
import type { AgentSignals } from "@musepi/client-core/src/lib/agent-signals";
import { aoraSignalsFromCompanionHost } from "@musepi/client-core/src/lib/aora-state";
import type { CompanionActivity } from "@musepi/client-core/src/lib/companion";
import { AoraAvatar } from "@musepi/client-ui-composer/src/composer/AoraAvatar";
import { CompanionBubbles } from "../../src/companion-bubbles";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const STATES: Array<{ label: string; signals: AgentSignals }> = [
	{ label: "idle", signals: aoraSignalsFromCompanionHost({ companionState: "idle" }) },
	{ label: "thinking", signals: aoraSignalsFromCompanionHost({ companionState: "thinking" }) },
	{ label: "searching", signals: aoraSignalsFromCompanionHost({ companionState: "searching" }) },
	{ label: "writing", signals: aoraSignalsFromCompanionHost({ companionState: "writing" }) },
	{ label: "waiting", signals: aoraSignalsFromCompanionHost({ hostSignals: { approvals: 1 } }) },
	{ label: "dragging", signals: aoraSignalsFromCompanionHost({ dragging: true }) },
	{ label: "sleeping", signals: aoraSignalsFromCompanionHost({ sleeping: true }) },
	{ label: "celebrate", signals: aoraSignalsFromCompanionHost({ companionState: "celebrate" }) },
];

function installBubblesBridge(): { push(payload: CompanionActivity): void } {
	const listeners: Array<(payload: CompanionActivity) => void> = [];
	(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = {
		onPetActivity(cb: (payload: CompanionActivity) => void) {
			listeners.push(cb);
			return () => {};
		},
		onBubblesAdvance() {
			return () => {};
		},
		petOpenSession() {
			return Promise.resolve();
		},
		petAskAnswer() {
			return Promise.resolve();
		},
		petApprove() {
			return Promise.resolve();
		},
		setBubblesVisible() {
			return Promise.resolve();
		},
		setBubblesContentSize() {
			return Promise.resolve();
		},
		setBubblesHitbox() {
			return Promise.resolve();
		},
		bubblesSetMode() {
			return Promise.resolve();
		},
		requestPetState() {
			return Promise.resolve();
		},
	};
	return {
		push(payload) {
			for (const listener of listeners) listener(payload);
		},
	};
}

const scenarios = {
	"aora-states": {
		width: 520,
		height: 360,
		async render(root) {
			setLocale("en-US");
			await mount(
				<div
					data-probe-aora-states=""
					style={{
						display: "grid",
						gridTemplateColumns: "repeat(4, 96px)",
						gap: 16,
						padding: 24,
						background: "var(--color-bg)",
					}}
				>
					{STATES.map(item => (
						<figure key={item.label} style={{ margin: 0, textAlign: "center" }}>
							<AoraAvatar signals={item.signals} size={72} surface="assistant" seed="musepi" />
							<figcaption style={{ marginTop: 8, fontSize: 12, color: "var(--color-text-muted)" }}>
								{item.label}
							</figcaption>
						</figure>
					))}
				</div>,
				root,
			);
			await sleep(200);
		},
		measure(body) {
			const states = [...body.querySelectorAll("[data-aora-state]")].map(
				node => node.getAttribute("data-aora-state") ?? "",
			);
			return {
				count: states.length,
				hasSearching: states.includes("searching"),
				hasDragging: states.includes("dragging"),
				hasSleeping: states.includes("sleeping"),
			};
		},
		expect: {
			count: 8,
			hasSearching: true,
			hasDragging: true,
			hasSleeping: true,
		},
	},
	"aora-ask-bubble": {
		width: 420,
		height: 360,
		async render(root) {
			setLocale("en-US");
			const bridge = installBubblesBridge();
			await mount(
				<div data-probe-aora-bubbles="" style={{ padding: 24, background: "var(--color-bg)", width: 360 }}>
					<CompanionBubbles />
				</div>,
				root,
			);
			bridge.push({
				ask: {
					requestId: "ask-probe",
					title: "Keep the current draft?",
					sessionId: "probe-session",
					mode: "select",
					options: ["Keep", "Rewrite"],
				},
			});
			await sleep(250);
		},
		measure(body) {
			const options = [...body.querySelectorAll(".pet-bubble__ask-option")].map(node => node.textContent ?? "");
			return {
				hasCard: body.querySelector(".pet-bubble") !== null,
				hasKeep: options.includes("Keep"),
				hasRewrite: options.includes("Rewrite"),
			};
		},
		expect: {
			hasCard: true,
			hasKeep: true,
			hasRewrite: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
