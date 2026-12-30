import "./happy-dom-shim";
/**
 * The docked question card: several can wait at once, and each can fold to a
 * one-line header so a tall dialog does not cover the transcript.
 */
import { describe, expect, it, vi } from "bun:test";
import { t } from "@musepi/client-core";
import type { AskAnswer, AskRequest } from "@musepi/client-core/src/components/AskCard";
import { AskCard } from "@musepi/client-core/src/components/AskCard";
import { renderToStaticMarkup } from "react-dom/server";

function dialogAsk(overrides: Partial<AskRequest> = {}): AskRequest {
	return {
		requestId: "r1",
		title: "Which auth method?",
		options: null,
		multi: false,
		mode: "dialog",
		questions: [
			{
				id: "q1",
				question: "Which auth method?",
				options: [{ label: "JWT" }, { label: "Session" }],
			},
		],
		...overrides,
	};
}

describe("AskCard folding", () => {
	it("renders its body when expanded and only the header when folded", () => {
		const expanded = renderToStaticMarkup(<AskCard ask={dialogAsk()} onAnswer={() => {}} />);
		// The option list lives in the body (gui-ask-opts), not the header.
		expect(expanded).toContain("gui-ask-opts");
		expect(expanded).toContain("JWT");

		const folded = renderToStaticMarkup(
			<AskCard ask={dialogAsk()} onAnswer={() => {}} collapsed onToggleCollapsed={() => {}} />,
		);
		// Folded: the header (with the queue badge) survives; the body is gone.
		expect(folded).toContain("Which auth method?");
		expect(folded).not.toContain("gui-ask-opts");
		expect(folded).toContain("gui-ask-card-head--toggle");
	});

	it("shows a queue position so a second waiting question is visible", () => {
		const html = renderToStaticMarkup(
			<AskCard ask={dialogAsk()} onAnswer={() => {}} badge="2 / 3" onToggleCollapsed={() => {}} />,
		);
		expect(html).toContain("2 / 3");
	});

	it("shows the collapse chevron on an expanded card that can fold", () => {
		// The live dock always offers folding, so an expanded card keeps the
		// chevron visible (pointing down toward collapse) instead of losing the
		// only affordance that closes it again.
		const html = renderToStaticMarkup(<AskCard ask={dialogAsk()} onAnswer={() => {}} onToggleCollapsed={() => {}} />);
		expect(html).toContain("gui-ask-card-chevron");
		// Open state, not the collapsed orientation.
		expect(html).toContain("gui-ask-card-chevron--open");
		// The body is still expanded on an expanded card.
		expect(html).toContain("gui-ask-opts");
	});

	it("does not make the header toggleable when no fold callback is given", () => {
		const html = renderToStaticMarkup(<AskCard ask={dialogAsk()} onAnswer={() => {}} />);
		expect(html).not.toContain("gui-ask-card-head--toggle");
		// No callback, no chevron: nothing to open or close.
		expect(html).not.toContain("gui-ask-card-chevron");
	});

	it("still answers from an expanded card", () => {
		const onAnswer = vi.fn<(answer: AskAnswer) => void>();
		const html = renderToStaticMarkup(<AskCard ask={dialogAsk()} onAnswer={onAnswer} />);
		// The option buttons are real controls, present while expanded.
		expect(html).toContain("JWT");
		expect(html).toContain("Session");
	});

	it("keeps footer actions outside the scrolling options list and localizes Other + recommended", () => {
		const html = renderToStaticMarkup(
			<AskCard
				ask={dialogAsk({
					questions: [
						{
							id: "tower_scope",
							question: "三渲二魔塔做多少层比较合适？",
							options: [
								{ label: "6 层迷你完整版", description: "核心循环完整" },
								{ label: "10 层进阶版", description: "路线更丰富" },
							],
							recommended: 0,
						},
					],
				})}
				onAnswer={() => {}}
			/>,
		);
		expect(html).toContain("gui-ask-card--question");
		expect(html).toContain("gui-ask-opt-rec-pill");
		expect(html).toContain(t("composer.recommended"));
		expect(html).not.toContain('gui-ask-opt-rec"');
		expect(html).toContain(t("settings.askOtherOption"));
		const doc = document.createElement("div");
		doc.innerHTML = html;
		const opts = doc.querySelector(".gui-ask-opts");
		const footer = doc.querySelector(".gui-ask-footer");
		expect(opts !== null).toBe(true);
		expect(footer !== null).toBe(true);
		expect(opts?.contains(footer)).toBe(false);
		expect(footer?.textContent).toContain(t("settings.submit2"));
		expect(footer?.textContent).toContain(t("settings.cancel"));
		expect(footer?.textContent).toContain(t("settings.chatAbout"));
	});

	it("localizes the wire Other option in select mode", () => {
		const html = renderToStaticMarkup(
			<AskCard
				ask={{
					requestId: "r-select",
					title: "Pick one",
					mode: "select",
					options: ["Option A", "Other (type your own)"],
					multi: false,
					questions: null,
				}}
				onAnswer={() => {}}
			/>,
		);
		expect(html).toContain(t("settings.askOtherOption"));
	});
});
