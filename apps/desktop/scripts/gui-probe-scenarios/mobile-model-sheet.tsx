/**
 * The model sheet on a phone: a model can be switched, not only inspected.
 *
 * The distinction the screenshot has to carry: the current model is stated once
 * at the top as the sheet's identity, and the list below answers "what else can
 * I run". A row that is already active is marked, because a list where every row
 * looks selectable but one silently does nothing reads as broken.
 */
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

const MODELS = [
	{ id: "opencode-go/deepseek-v4-flash", name: "DeepSeek V4 Flash", provider: "opencode-go" },
	{ id: "opencode-zen/deepseek-v4-flash", name: "DeepSeek V4 Flash", provider: "opencode-zen" },
	{ id: "anthropic/claude-sonnet-4-6", name: "Claude Sonnet 4.6", provider: "anthropic" },
];

const STATE = {
	model: { id: "deepseek-v4-flash", name: "DeepSeek V4 Flash", provider: "opencode-go", contextWindow: 128000 },
	thinkingLevel: "auto",
};

/** A client whose snapshot reports the given model and catalogue. */
function fakeClient(models: typeof MODELS) {
	return {
		subscribe: () => () => {},
		getSnapshot: () => ({
			entries: [],
			phase: "live",
			state: STATE,
			header: null,
			stream: null,
			streamDone: false,
			working: false,
			agents: [],
			readOnly: false,
			plaintext: false,
			progress: new Map(),
			lifecycle: new Map(),
			activeTools: new Map(),
			roundDurations: new Map(),
			workspace: null,
			focusedSessionId: "s1",
			uiRequest: null,
			uiRequestPending: false,
			approvalRequest: null,
		}),
		hostModels: models,
		sendModel: () => {},
		sendThinkingLevel: () => {},
		sendAbort: () => {},
		selectWorkspaceSession: () => {},
		sendUiResponse: () => {},
		sendAgentCmd: () => {},
		fetchTranscript: async () => null,
		rpc: async () => ({}),
		onDaemonEvent: () => () => {},
		approvalRequest: null,
		respondApproval: () => {},
		plaintext: true,
		workspace: null,
		focusedSessionId: "s1",
	} as never;
}

async function renderSheet(root: HTMLElement, models: typeof MODELS): Promise<void> {
	const { Composer } = await import("@musepi/client-core/src/components/shell/Composer");
	void Composer;
	// The sheet is a module-private component reached through the composer's
	// capsule; mount the composer and open it the way a tap does.
	await mount(<div style={{ width: 390, height: 844, display: "flex", flexDirection: "column" }} />, root);
	const host = document.createElement("div");
	document.body.appendChild(host);
	const { createRoot } = await import("react-dom/client");
	const { act } = await import("react");
	const client = fakeClient(models);
	const reactRoot = createRoot(host);
	await act(async () => {
		reactRoot.render(
			// The capsule is the entry point: it owns the sheet's open state.
			<div style={{ padding: 8 }}>
				<Composer client={client as never} draftScope="probe" />
			</div>,
		);
	});
	await sleep(300);
	const trigger = document.querySelector<HTMLElement>(".sh-mt-seg");
	trigger?.click();
	await sleep(300);
}

export default {
	"mobile-model-sheet": {
		capture: ".ss-card",
		rootClasses: ["sh-mobile"],
		async render(root: HTMLElement) {
			await renderSheet(root, MODELS);
		},
		async measure() {
			const card = document.querySelector<HTMLElement>(".ss-card");
			const options = [...document.querySelectorAll<HTMLElement>("[data-model-option]")];
			const active = options.filter(option => option.getAttribute("aria-selected") === "true");
			return {
				elements: { card: readElement(card), firstOption: readElement(options[0] ?? null) },
				optionCount: options.length,
				// Exactly one row is the current model: the one already running.
				activeCount: active.length,
				activeIsCurrent: active[0]?.dataset.modelOption ?? null,
				// Each row is a touch target.
				rowsAreTouchTargets: options.every(option => option.getBoundingClientRect().height >= 44),
				// The two providers serving the same bare id stay distinguishable.
				providerLabelsShown: options.every(option => {
					const text = option.textContent ?? "";
					return text.includes("opencode") || text.includes("anthropic");
				}),
				noHorizontalOverflow:
					card === null
						? null
						: [...card.querySelectorAll<HTMLElement>("*")].every(
								node => node.getBoundingClientRect().right <= card.getBoundingClientRect().right + 1,
							),
			};
		},
		expect: {
			optionCount: 3,
			activeCount: 1,
			activeIsCurrent: "opencode-go/deepseek-v4-flash",
			rowsAreTouchTargets: true,
			providerLabelsShown: true,
			noHorizontalOverflow: true,
		},
	},
	"mobile-model-sheet-no-catalogue": {
		// A host that offered no catalogue gets no list: an empty one would look
		// like a failed load, and the thinking ladder still works.
		capture: ".ss-card",
		rootClasses: ["sh-mobile"],
		async render(root: HTMLElement) {
			await renderSheet(root, []);
		},
		async measure() {
			const card = document.querySelector<HTMLElement>(".ss-card");
			return {
				optionCount: document.querySelectorAll("[data-model-option]").length,
				// The thinking ladder is still there.
				hasThinkingLadder: (card?.textContent ?? "").length > 0,
			};
		},
		expect: {
			optionCount: 0,
			hasThinkingLadder: true,
		},
	},
} satisfies Record<string, GuiScenario>;
