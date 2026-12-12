import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { t } from "@musepi/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { type AskAnswer, AskCard, type AskRequest } from "@musepi/client-core/src/components/AskCard";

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

describe("AskCard row-bound notes", () => {
	function dialogAsk(multi: boolean): AskRequest {
		return {
			requestId: "n-dialog",
			title: "先做哪块？",
			mode: "dialog",
			options: null,
			multi: false,
			questions: [
				{
					id: "q1",
					question: "先做哪块？",
					options: [{ label: "先定目标" }, { label: "直接开工" }],
					multi,
				},
			],
		};
	}

	function optionButtons(host: HTMLDivElement): HTMLButtonElement[] {
		return [...host.querySelectorAll<HTMLButtonElement>(".gui-ask-opt")];
	}

	function noteButtons(host: HTMLDivElement): HTMLButtonElement[] {
		return [...host.querySelectorAll<HTMLButtonElement>(".gui-ask-row-note-btn")];
	}

	async function typeInto(el: HTMLTextAreaElement, text: string): Promise<void> {
		await act(async () => {
			const propsKey = Object.keys(el).find(key => key.startsWith("__reactProps$"));
			const props = propsKey
				? (el as unknown as Record<string, { onChange?: (event: unknown) => void }>)[propsKey]
				: undefined;
			if (!props?.onChange) throw new Error("textarea has no React onChange handler");
			el.value = text;
			props.onChange({ target: el, currentTarget: el });
		});
	}

	async function submit(host: HTMLDivElement): Promise<void> {
		const btn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(b =>
			b.textContent?.includes(t("settings.submit2")),
		);
		await act(async () => {
			btn?.click();
			await Bun.sleep(300);
		});
	}

	it("keeps a note anchored to the selected option through submit", async () => {
		const { answers, host } = await mount(dialogAsk(false));
		await act(async () => {
			optionButtons(host)[0]?.click();
		});
		await act(async () => {
			noteButtons(host)[0]?.click();
			await Bun.sleep(20);
		});
		const editor = host.querySelector<HTMLTextAreaElement>(".gui-ask-note-editor textarea");
		if (!editor) throw new Error("note editor did not open under the row");
		await typeInto(editor, "周五前要");
		await submit(host);
		const answer = answers[0];
		if (answer === null || typeof answer === "string" || answer.kind !== "submit") {
			throw new Error(`expected submit answer, got ${JSON.stringify(answer)}`);
		}
		expect(answer.results[0].selectedOptions).toEqual(["先定目标"]);
		expect(answer.results[0].note).toBe("周五前要");
	});

	it("clears the note when single-select switches to another row", async () => {
		const { answers, host } = await mount(dialogAsk(false));
		await act(async () => {
			optionButtons(host)[0]?.click();
		});
		await act(async () => {
			noteButtons(host)[0]?.click();
			await Bun.sleep(20);
		});
		const editor = host.querySelector<HTMLTextAreaElement>(".gui-ask-note-editor textarea");
		if (!editor) throw new Error("note editor did not open under the row");
		await typeInto(editor, "这条作废");
		await act(async () => {
			optionButtons(host)[1]?.click();
		});
		await submit(host);
		const answer = answers[0];
		if (answer === null || typeof answer === "string" || answer.kind !== "submit") {
			throw new Error(`expected submit answer, got ${JSON.stringify(answer)}`);
		}
		expect(answer.results[0].selectedOptions).toEqual(["直接开工"]);
		expect(answer.results[0].note).toBeUndefined();
	});

	it("clears the note when its row is deselected in multi mode", async () => {
		const { answers, host } = await mount(dialogAsk(true));
		await act(async () => {
			optionButtons(host)[0]?.click();
		});
		await act(async () => {
			optionButtons(host)[1]?.click();
		});
		await act(async () => {
			noteButtons(host)[1]?.click();
			await Bun.sleep(20);
		});
		const editor = host.querySelector<HTMLTextAreaElement>(".gui-ask-note-editor textarea");
		if (!editor) throw new Error("note editor did not open under the row");
		await typeInto(editor, "只对第二项有效");
		await act(async () => {
			optionButtons(host)[1]?.click();
		});
		await submit(host);
		const answer = answers[0];
		if (answer === null || typeof answer === "string" || answer.kind !== "submit") {
			throw new Error(`expected submit answer, got ${JSON.stringify(answer)}`);
		}
		expect(answer.results[0].selectedOptions).toEqual(["先定目标"]);
		expect(answer.results[0].note).toBeUndefined();
	});

	it("anchors a note on Other alongside the custom answer", async () => {
		const { answers, host } = await mount(dialogAsk(false));
		const wraps = host.querySelectorAll(".gui-ask-opt-wrap");
		const otherWrap = wraps[wraps.length - 1];
		const otherButton = otherWrap.querySelector<HTMLButtonElement>(".gui-ask-opt");
		await act(async () => {
			otherButton?.click();
			await Bun.sleep(20);
		});
		const custom = host.querySelector<HTMLTextAreaElement>(".gui-ask-reveal textarea");
		if (!custom) throw new Error("custom-answer textarea did not render");
		await typeInto(custom, "先查一下日志");
		const otherNoteBtn = otherWrap.querySelector<HTMLButtonElement>(".gui-ask-row-note-btn");
		await act(async () => {
			otherNoteBtn?.click();
			await Bun.sleep(20);
		});
		const editor = otherWrap.querySelector<HTMLTextAreaElement>(".gui-ask-note-editor textarea");
		if (!editor) throw new Error("other-row note editor did not open");
		await typeInto(editor, "日志在 server.log");
		await submit(host);
		const answer = answers[0];
		if (answer === null || typeof answer === "string" || answer.kind !== "submit") {
			throw new Error(`expected submit answer, got ${JSON.stringify(answer)}`);
		}
		expect(answer.results[0].customInput).toBe("先查一下日志");
		expect(answer.results[0].note).toBe("日志在 server.log");
	});
});
