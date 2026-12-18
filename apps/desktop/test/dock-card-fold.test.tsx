import "./happy-dom-shim";
/**
 * The dock's fold state is per card: several waiting cards of one kind can be
 * folded independently, and each card starts open. The queue badge counts
 * within its own kind, so a lone approval never renders "1 / 1".
 */
import { afterEach, describe, expect, test } from "bun:test";
import { DockedApprovalCard, DockedSecretCard } from "@musepi/client-core/src/components/DockCards";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const mounted = new Set<Root>();

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

function host(): { root: Root; node: HTMLElement } {
	const node = document.createElement("div");
	document.body.appendChild(node);
	const root = createRoot(node);
	mounted.add(root);
	return { root, node };
}

const approval = { requestId: "a1", tool: "bash", prompt: "Allow tool: bash\nReason: sync" };

describe("DockedApprovalCard", () => {
	test("starts expanded and folds on the header toggle", async () => {
		const { root, node } = host();
		await act(async () =>
			root.render(<DockedApprovalCard approval={approval} index={0} count={1} onDecide={() => {}} />),
		);
		// Pending cards start open: the decision controls are present.
		expect(node.querySelector(".gui-approval-actions") !== null).toBe(true);
		const head = node.querySelector<HTMLElement>(".gui-ask-card-head")!;
		expect(head.getAttribute("aria-expanded")).toBe("true");

		await act(async () => head.click());
		expect(node.querySelector(".gui-approval-actions") === null).toBe(true);
		expect(node.querySelector(".gui-approval-tool")?.textContent).toBe("bash");
		expect(node.querySelector(".gui-ask-card-head")!.getAttribute("aria-expanded")).toBe("false");
	});

	test("badges the position only when approvals compete", async () => {
		const { root, node } = host();
		await act(async () =>
			root.render(<DockedApprovalCard approval={approval} index={0} count={1} onDecide={() => {}} />),
		);
		expect(node.querySelector(".gui-ask-card-badge") === null).toBe(true);

		await act(async () =>
			root.render(<DockedApprovalCard approval={approval} index={1} count={3} onDecide={() => {}} />),
		);
		expect(node.querySelector(".gui-ask-card-badge")?.textContent).toBe("2 / 3");
	});
});

describe("DockedSecretCard", () => {
	const request = {
		requestId: "s1",
		name: "EXAMPLE_KEY",
		purpose: "Deploy to staging",
		kind: "fill" as const,
		delivery: "env" as const,
	};

	test("folds its form behind the header, keeping the credential name", async () => {
		const { root, node } = host();
		await act(async () =>
			root.render(<DockedSecretCard request={request} index={0} count={2} onAnswer={async () => {}} />),
		);
		expect(node.querySelector(".gui-secret-scope") !== null).toBe(true);

		const head = node.querySelector<HTMLElement>(".gui-ask-card-head")!;
		await act(async () => head.click());
		expect(node.querySelector(".gui-secret-scope") === null).toBe(true);
		expect(node.querySelector(".gui-secret-identity")?.textContent).toBe("$MUSEPI_SECRET_EXAMPLE_KEY");
		expect(node.querySelector(".gui-ask-card-badge")?.textContent).toBe("1 / 2");
	});
});
