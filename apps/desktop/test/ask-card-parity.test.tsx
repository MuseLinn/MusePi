import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { type AskAnswer, AskCard, type AskRequest } from "../src/components/AskCard";

/**
 * Ask-card parity gaps vs the TUI selector/dialog: caller helpText renders
 * under the title, disabled indices render inert, and the timeout fallback
 * skips disabled options (initialIndex included).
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

describe("AskCard help/disabled parity", () => {
	it("renders the caller helpText under the title", async () => {
		const { host } = await mount({
			requestId: "p-help",
			title: "Pick?",
			mode: "select",
			options: ["A", "B"],
			multi: false,
			questions: null,
			helpText: "Only A is ready",
		});
		expect(host.querySelector(".gui-ask-help")?.textContent).toBe("Only A is ready");
	});

	it("renders disabled options inert", async () => {
		const { answers, host } = await mount({
			requestId: "p-disabled",
			title: "Pick?",
			mode: "select",
			options: ["A", "B", "C"],
			multi: false,
			questions: null,
			disabledIndices: [1],
		});
		const buttons = [...host.querySelectorAll<HTMLButtonElement>(".gui-ask-opt")];
		expect(buttons).toHaveLength(3);
		expect(buttons[1].disabled).toBe(true);
		expect(buttons[1].className).toContain("gui-ask-opt--disabled");
		await act(async () => {
			buttons[1].click();
			await Bun.sleep(200);
		});
		expect(answers).toEqual([]);
	});

	it("timeout fallback skips disabled options", async () => {
		const { answers } = await mount({
			requestId: "p-fallback",
			title: "Pick?",
			mode: "select",
			options: ["A", "B", "C"],
			multi: false,
			questions: null,
			disabledIndices: [1],
			initialIndex: 1,
			timeoutMs: 150,
		});
		await act(async () => {
			await Bun.sleep(600);
		});
		expect(answers).toEqual(["A"]);
	});
});
