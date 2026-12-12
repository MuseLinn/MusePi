import "./happy-dom-shim";
/**
 * The docked approval card folds like the ask card it sits beside: several
 * approvals can wait at once, and only the one being answered needs to stay
 * open. Folding is the person's choice — a pending card starts expanded.
 */
import { describe, expect, it, vi } from "bun:test";
import { ApprovalCard } from "@musepi/client-core/src/components/ApprovalCard";
import { renderToStaticMarkup } from "react-dom/server";

const PROMPT = ["Allow tool: bash", "Reason: sync the working tree", "Command: git status --short"].join("\n");

function card(overrides: Partial<Parameters<typeof ApprovalCard>[0]> = {}): ReturnType<typeof ApprovalCard> {
	return (
		<ApprovalCard
			requestId="a1"
			tool="bash"
			prompt={PROMPT}
			onDecide={() => {}}
			onAllowForSession={() => {}}
			{...overrides}
		/>
	);
}

describe("ApprovalCard folding", () => {
	it("renders its decision row when expanded and only the header when folded", () => {
		const expanded = renderToStaticMarkup(card());
		expect(expanded).toContain("gui-approval-actions");
		expect(expanded).toContain("git status --short");

		const folded = renderToStaticMarkup(card({ collapsed: true, onToggleCollapsed: () => {} }));
		// The header (tool + queue badge) survives; the decision controls and
		// the evidence are gone.
		expect(folded).toContain("bash");
		expect(folded).toContain("gui-ask-card-head--toggle");
		expect(folded).not.toContain("gui-approval-actions");
		expect(folded).not.toContain("gui-approval-note");
		expect(folded).not.toContain("git status --short");
	});

	it("keeps the alert role in both states", () => {
		expect(renderToStaticMarkup(card())).toContain('role="alert"');
		expect(renderToStaticMarkup(card({ collapsed: true, onToggleCollapsed: () => {} }))).toContain('role="alert"');
	});

	it("shows the queue position so a second waiting approval is visible", () => {
		const html = renderToStaticMarkup(card({ badge: "2 / 3", onToggleCollapsed: () => {} }));
		expect(html).toContain("2 / 3");
		expect(html).toContain("gui-ask-card-badge");
	});

	it("shows the collapse chevron, open, on an expanded card that can fold", () => {
		const html = renderToStaticMarkup(card({ onToggleCollapsed: () => {} }));
		expect(html).toContain("gui-ask-card-chevron");
		expect(html).toContain("gui-ask-card-chevron--open");
		expect(html).toContain('aria-expanded="true"');
	});

	it("marks the header collapsed for assistive technology when folded", () => {
		const html = renderToStaticMarkup(card({ collapsed: true, onToggleCollapsed: () => {} }));
		expect(html).toContain('aria-expanded="false"');
	});

	it("does not make the header toggleable when no fold callback is given", () => {
		const html = renderToStaticMarkup(card());
		expect(html).not.toContain("gui-ask-card-head--toggle");
		expect(html).not.toContain("gui-ask-card-chevron");
		expect(html).not.toContain("aria-expanded");
	});

	it("still decides from an expanded card", () => {
		const decide = vi.fn<(requestId: string, approved: boolean, note?: string) => void>();
		const html = renderToStaticMarkup(card({ onDecide: decide }));
		// The decision controls are real buttons, present while expanded.
		expect(html).toContain("gui-btn-approve");
		expect(html).toContain("gui-btn-stop");
	});
});
