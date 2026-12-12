import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { type AskAnswer, AskCard, type AskRequest } from "@musepi/client-core/src/components/AskCard";

/**
 * Caller-requested ask timeouts (dialogOptions.timeout parity with the TUI
 * dialog): the card counts down and, at expiry, submits fallback answers —
 * dialog questions fill from their recommended option marked timedOut,
 * select auto-answers its initialIndex option. Answered questions keep the
 * person's own selection unmarked.
 */

const mounted = new Set<Root>();

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
	window.localStorage.clear();
});

async function mount(ask: AskRequest): Promise<{ answers: AskAnswer[]; host: HTMLDivElement }> {
	const answers: AskAnswer[] = [];
	const hostEl = document.createElement("div");
	document.body.appendChild(hostEl);
	const root = createRoot(hostEl);
	mounted.add(root);
	await act(async () =>
		root.render(
			<AskCard
				ask={ask}
				onAnswer={answer => {
					answers.push(answer);
				}}
			/>,
		),
	);
	return { answers, host: hostEl };
}

/** The close path plays a 150ms exit animation before delivering the answer. */
async function settle(ms = 700): Promise<void> {
	await act(async () => {
		await Bun.sleep(ms);
	});
}

describe("AskCard timeout", () => {
	it("shows the countdown chip while a timeout is armed", async () => {
		const { host } = await mount({
			requestId: "t-chip",
			title: "Pick?",
			mode: "select",
			options: ["A", "B"],
			multi: false,
			questions: null,
			timeoutMs: 60_000,
		});
		const chip = host.querySelector(".gui-ask-countdown");
		expect(chip?.textContent).toBe("1:00");
	});

	it("dialog expiry fills unanswered questions from recommended, marked timedOut", async () => {
		const { answers } = await mount({
			requestId: "t-dialog",
			title: "先做哪块？",
			mode: "dialog",
			options: null,
			multi: false,
			questions: [
				{
					id: "q1",
					question: "先做哪块？",
					options: [{ label: "先定目标" }, { label: "直接开工" }],
					recommended: 1,
				},
				{
					id: "q2",
					question: "验收标准？",
					options: [{ label: "能跑通" }, { label: "有测试" }],
				},
			],
			timeoutMs: 150,
		});
		await settle();
		expect(answers).toHaveLength(1);
		const answer = answers[0];
		if (answer === null || typeof answer === "string" || answer.kind !== "submit") {
			throw new Error(`expected submit answer, got ${JSON.stringify(answer)}`);
		}
		const byId = new Map(answer.results.map(r => [r.id, r]));
		// q1's recommended option was preselected at mount — the person's own
		// (preselected) answer stands and is NOT marked timed out.
		expect(byId.get("q1")?.selectedOptions).toEqual(["直接开工"]);
		expect(byId.get("q1")?.timedOut).toBeUndefined();
		// q2 had no selection: fallback is its first option, marked timedOut.
		expect(byId.get("q2")?.selectedOptions).toEqual(["能跑通"]);
		expect(byId.get("q2")?.timedOut).toBe(true);
	});

	it("select expiry auto-answers the initialIndex option", async () => {
		const { answers } = await mount({
			requestId: "t-select",
			title: "Pick?",
			mode: "select",
			options: ["A", "B", "C"],
			multi: false,
			questions: null,
			timeoutMs: 150,
			initialIndex: 2,
		});
		await settle();
		expect(answers).toEqual(["C"]);
	});

	it("no timeout armed: nothing auto-submits", async () => {
		const { answers } = await mount({
			requestId: "t-none",
			title: "Pick?",
			mode: "select",
			options: ["A", "B"],
			multi: false,
			questions: null,
		});
		await settle(300);
		expect(answers).toEqual([]);
	});
});
