import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { createChatQuoteContext } from "@musepi/client-core/src/messages/display-context";
import { HeroComposer } from "@musepi/client-ui-composer/src/composer/HeroComposer";
import {
	readWelcomeDraft,
	resetWelcomeDraftStoreForTests,
	restoreWelcomeLaunch,
	writeWelcomeMeta,
} from "@musepi/client-ui-composer/src/composer/welcome-draft-store";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";

const roots = new Set<Root>();
const rpc = { request: async () => null, addEventListener: () => () => {} } as unknown as RpcClient;

afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	resetWelcomeDraftStoreForTests();
	localStorage.clear();
	document.body.innerHTML = "";
});

describe("HeroComposer welcome quotes and armed mode persistence/rollback", () => {
	it("persists quotes and armed chips across remount and restores raw text + quotes + armed modes on rollback", async () => {
		writeWelcomeMeta([], { planArmed: true, goalArmed: true, guidedArmed: false });
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		roots.add(root);

		await act(async () =>
			root.render(<HeroComposer onSubmit={() => {}} rpc={rpc} initialDraft="原始提问" memoryMode="persistent" />),
		);

		// Append a chat quote via the standard window event.
		await act(async () => {
			window.dispatchEvent(
				new CustomEvent("musepi-gui-quote-append", {
					detail: { displayContext: createChatQuoteContext({ messageId: "m-9", quote: "引用的关键片段" }) },
				}),
			);
		});

		// Armed chips and quote card are visible and persisted.
		expect(container.querySelectorAll(".gui-mode-chip--armed").length).toBe(2);
		expect(readWelcomeDraft().quotes.length).toBe(1);
		expect(readWelcomeDraft().armed).toEqual({ planArmed: true, goalArmed: true, guidedArmed: false });

		// Unmount & remount simulates switching away to an existing session and back.
		await act(async () => root.unmount());
		roots.delete(root);

		let submittedPayload = "";
		const root2 = createRoot(container);
		roots.add(root2);
		await act(async () =>
			root2.render(
				<HeroComposer
					onSubmit={payload => {
						submittedPayload = payload;
					}}
					rpc={rpc}
					initialDraft="原始提问"
					memoryMode="persistent"
				/>,
			),
		);
		expect(container.querySelectorAll(".gui-mode-chip--armed").length).toBe(2);
		expect(container.querySelector(".gui-welcome-quotes")?.textContent).toContain("1");

		// Submit normal form: HeroComposer stages raw text ("原始提问") rather than expanded quote XML.
		const form = container.querySelector<HTMLFormElement>("form.gui-welcome-form");
		expect(form !== null).toBe(true);
		await act(async () => {
			form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
		});
		expect(submittedPayload).toContain("引用的关键片段");
		expect(submittedPayload).toContain("原始提问");
		// After send clears local state:
		expect(container.querySelectorAll(".gui-mode-chip--armed").length).toBe(0);
		expect(container.querySelector(".gui-welcome-quotes") === null).toBe(true);

		// Rollback restores raw text + follow-up, quote, and armed flags onto the mounted composer.
		await act(async () => {
			const restored = restoreWelcomeLaunch("补充追问");
			expect(restored?.text).toBe("原始提问\n\n补充追问");
			expect(restored?.quotes.length).toBe(1);
			expect(restored?.armed).toEqual({ planArmed: true, goalArmed: true, guidedArmed: false });
		});
		expect(container.querySelectorAll(".gui-mode-chip--armed").length).toBe(2);
		expect(container.querySelector(".gui-welcome-quotes")?.textContent).toContain("1");
	});

	it("keeps goalArmed and guidedArmed off in ephemeral mode while restoring planArmed", async () => {
		writeWelcomeMeta([], { planArmed: true, goalArmed: true, guidedArmed: true });
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		roots.add(root);

		await act(async () => root.render(<HeroComposer onSubmit={() => {}} rpc={rpc} memoryMode="ephemeral" />));
		expect(container.querySelectorAll(".gui-mode-chip--armed").length).toBe(1);
		expect(readWelcomeDraft().armed).toEqual({ planArmed: true, goalArmed: false, guidedArmed: false });
	});
});
