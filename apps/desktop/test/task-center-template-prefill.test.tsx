import "./happy-dom-shim";
import { afterEach, describe, expect, test } from "bun:test";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ScheduledTasksPage } from "../src/plugins/scheduled-tasks/ScheduledTasksPage";

/**
 * Task-center template cards must prefill the editor with THAT template.
 *
 * The reported failure was "点击模板卡打开的是无关内容" (clicking a template
 * opened something unrelated). Root cause: the editor dialog is mounted for
 * the whole life of the page (DialogFrame drives enter/exit off `open`), so
 * its `useState` seed ran once against the empty placeholder task and never
 * picked up the task the page handed in later. Every open then showed the
 * stale form — empty on the first template click, the previous task after
 * that. These tests mount the real page and click the real cards, so they
 * fail on that seed-once behaviour and pass once the editor re-seeds from the
 * task on each open.
 */

const TEMPLATES = [
	{ key: "nightly", name: "Nightly build watch", cron: null, time: "02:00" },
	{ key: "errors", name: "Error digest", cron: "0 */6 * * *", time: null },
	{ key: "standup", name: "Standup brief", cron: null, time: "08:45" },
	{ key: "deploy", name: "Deploy verify", cron: "*/30 * * * *", time: null },
] as const;

function emptyRpc() {
	return {
		request: async (method: string): Promise<unknown> => {
			if (method === "cron.list") return { tasks: [], runs: [] };
			if (method === "cron.runs") return { runs: [] };
			if (method === "cron.nextRuns") return { runs: [] };
			if (method === "models.listAvailable") return [];
			if (method === "bot.list") return [];
			return {};
		},
	};
}

let host: HTMLDivElement | null = null;
let root: Root | null = null;

async function flush(frames = 8): Promise<void> {
	for (let index = 0; index < frames; index++) {
		await act(async () => Bun.sleep(10));
	}
}

async function mountPage(): Promise<void> {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () =>
		root!.render(createElement(ScheduledTasksPage, { rpc: emptyRpc() as never, onBack: () => {} })),
	);
	await flush();
}

/** The editor portals to `document.body`, so read it off the document. */
function readEditor(): {
	present: boolean;
	name: string | null;
	cron: string | null;
	time: string | null;
	prompt: string | null;
} {
	const dialog = document.querySelector<HTMLElement>(".gui-cron-dialog");
	const name = dialog?.querySelector<HTMLInputElement>(".gui-cron-form input.gui-task-input") ?? null;
	const cron = dialog?.querySelector<HTMLInputElement>(".gui-cron-expr") ?? null;
	// Schedule fields live with the selected trigger in the right column; the
	// left column's "Ends at" time input is unrelated to the routine schedule.
	const time = dialog?.querySelector<HTMLInputElement>('.gui-cron-trigger-edit input[type="time"]') ?? null;
	const prompt = dialog?.querySelector<HTMLTextAreaElement>(".gui-cron-textarea--prompt") ?? null;
	return {
		present: dialog !== null,
		name: name?.value ?? null,
		cron: cron?.value ?? null,
		time: time?.value ?? null,
		prompt: prompt?.value ?? null,
	};
}

async function openTemplate(key: string): Promise<void> {
	const card = document.querySelector<HTMLButtonElement>(`[data-task-template="${key}"]`);
	expect(card === null).toBe(false);
	await act(async () => {
		card?.click();
	});
	await flush();
}

async function cancelEditor(): Promise<void> {
	const cancel = Array.from(document.querySelectorAll<HTMLButtonElement>(".gui-cron-form-actions .gui-btn")).find(
		node => (node.textContent ?? "").trim() === "Cancel",
	);
	await act(async () => {
		cancel?.click();
	});
	await flush();
}

afterEach(async () => {
	if (root) await act(async () => root?.unmount());
	root = null;
	host?.remove();
	host = null;
	document.body.innerHTML = "";
	window.localStorage.clear();
});

describe("task-center template cards prefill the editor", () => {
	for (const template of TEMPLATES) {
		test(`clicking "${template.name}" opens the editor with that template's fields`, async () => {
			await mountPage();
			await openTemplate(template.key);

			const editor = readEditor();
			expect(editor.present).toBe(true);
			// Name + prompt identify the template; the schedule field is the one
			// its kind renders (a cron expression for cron kinds, the first time
			// input for daily/weekly).
			expect(editor.name).toBe(template.name);
			expect(editor.prompt?.trim().length ?? 0).toBeGreaterThan(10);
			if (template.cron !== null) {
				expect(editor.cron).toBe(template.cron);
			} else {
				expect(editor.time).toBe(template.time);
			}
		});
	}

	test("two different templates in one page do not cross-contaminate", async () => {
		// The seed-once bug is invisible in isolation for the SECOND open: it
		// would still show the first template. Opening two in a row on the same
		// page proves each open re-seeds from the card that was clicked.
		await mountPage();

		await openTemplate("errors");
		const errors = readEditor();
		expect(errors.name).toBe("Error digest");
		expect(errors.cron).toBe("0 */6 * * *");

		await cancelEditor();
		await openTemplate("deploy");
		const deploy = readEditor();
		expect(deploy.name).toBe("Deploy verify");
		expect(deploy.cron).toBe("*/30 * * * *");
		// Nothing from the first template survives into the second.
		expect(deploy.name).not.toBe(errors.name);
		expect(deploy.cron).not.toBe(errors.cron);
		expect(deploy.prompt).not.toBe(errors.prompt);
	});
});
