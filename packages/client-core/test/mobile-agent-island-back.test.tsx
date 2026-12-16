/**
 * The mobile island's Android-back layer must exist only while its deck is
 * actually on screen.
 *
 * The capsule click toggles `expanded` unconditionally, but the deck renders
 * only when there are pods. Registering the back handler on `expanded`
 * alone meant an idle tap (no approval, no running tool) registered a
 * handler for a deck that never appeared — and swallowed the back press
 * that should have left the conversation.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ComponentType } from "react";
import { setLocale } from "../src/i18n/index.js";
import type { PeerSnapshot, SessionClient } from "../src/lib/client";

let Island: ComponentType<{ client: SessionClient; sessionId: string | null; sessionTitle: string }>;
let createRoot: typeof import("react-dom/client").createRoot;
let act: typeof import("react").act;
let backLayerDepth: typeof import("../src/lib/back-stack").backLayerDepth;
let dispatchBack: typeof import("../src/lib/back-stack").dispatchBack;
let resetBackLayers: typeof import("../src/lib/back-stack").resetBackLayers;

beforeAll(async () => {
	GlobalRegistrator.register();
	(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
	setLocale("en-US");
	Island = (await import("../src/components/shell/MobileAgentIsland")).MobileAgentIsland;
	({ createRoot } = await import("react-dom/client"));
	act = (await import("react")).act;
	({ backLayerDepth, dispatchBack, resetBackLayers } = await import("../src/lib/back-stack"));
});

afterAll(() => {
	GlobalRegistrator.unregister();
});

afterEach(() => {
	resetBackLayers();
	document.body.innerHTML = "";
});

function snapshot(over: Record<string, unknown> = {}): PeerSnapshot {
	return {
		phase: "live",
		endedReason: null,
		header: { id: "s1" },
		entries: [],
		state: null,
		agents: [],
		progress: new Map(),
		lifecycle: new Map(),
		stream: null,
		streamDone: false,
		activeTools: new Map(),
		working: false,
		compacting: false,
		roundDurations: new Map(),
		readOnly: false,
		workspace: null,
		focusedSessionId: "s1",
		uiRequest: null,
		uiRequestPending: false,
		approvalRequest: null,
		...over,
	} as unknown as PeerSnapshot;
}

function fakeClient(snap: PeerSnapshot): SessionClient {
	return {
		getSnapshot: () => snap,
		subscribe: () => () => {},
		rpc: async () => ({}),
	} as unknown as SessionClient;
}

async function renderIsland(snap: PeerSnapshot) {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	await act(async () => {
		root.render(<Island client={fakeClient(snap)} sessionId="s1" sessionTitle="Chat" />);
	});
	const capsule = container.querySelector<HTMLButtonElement>("button.gui-agent-island-main");
	if (!capsule) throw new Error("island capsule did not render");
	return {
		container,
		capsule,
		async clickCapsule() {
			await act(async () => {
				capsule.click();
			});
		},
		async unmount() {
			await act(async () => root.unmount());
			container.remove();
		},
	};
}

describe("MobileAgentIsland back layer", () => {
	it("an idle tap registers no back layer (nothing to close)", async () => {
		const view = await renderIsland(snapshot());
		try {
			expect(backLayerDepth()).toBe(0);
			await view.clickCapsule();
			// Expanded toggled, but with no pods the deck renders nothing —
			// so no handler may be registered to swallow the back press.
			expect(view.container.querySelector(".sh-mobile-island-deckwrap")).toBeNull();
			expect(backLayerDepth()).toBe(0);
			expect(dispatchBack()).toBe(false);
		} finally {
			await view.unmount();
		}
	});

	it("with a pod present, expanding registers the layer and back closes the deck", async () => {
		const view = await renderIsland(snapshot({ approvalRequest: { tool: "bash", prompt: "Run it?" } }));
		try {
			await view.clickCapsule();
			expect(view.container.querySelector(".sh-mobile-island-deckwrap")).not.toBeNull();
			expect(backLayerDepth()).toBe(1);
			let consumed = false;
			await act(async () => {
				consumed = dispatchBack();
			});
			expect(consumed).toBe(true);
			expect(backLayerDepth()).toBe(0);
			expect(view.container.querySelector(".sh-mobile-island-deckwrap")).toBeNull();
		} finally {
			await view.unmount();
		}
	});
});
