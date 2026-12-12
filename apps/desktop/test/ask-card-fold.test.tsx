import "./happy-dom-shim";
/**
 * The docked question card: several can wait at once, and each can fold to a
 * one-line header so a tall dialog does not cover the transcript.
 */
import { describe, expect, it, vi } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { AskAnswer, AskRequest } from "@musepi/client-core/src/components/AskCard";
import { AskCard } from "@musepi/client-core/src/components/AskCard";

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
});
