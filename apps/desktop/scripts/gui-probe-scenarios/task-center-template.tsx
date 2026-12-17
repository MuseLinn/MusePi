/**
 * Task-center template cards and the editor's height chain.
 *
 * Two defects reported from a real session:
 *
 *  1. Clicking a template card opened an editor that was unrelated to the
 *     card — the four starters (Nightly build watch / Error digest / Standup
 *     brief / Deploy verify) each must prefill name + schedule + prompt.
 *  2. The editor panel could not scroll: content taller than the dialog was
 *     clipped, so the footer (the Save action) sat below the edge with no
 *     scrollbar and no reachable target.
 *
 * Each scenario opens one card and records what the form actually holds plus
 * the height chain (`formScrollH` vs `formClientH`, footer vs dialog bottom).
 * The footer is the proof for (2): `footReachable` is false while it is
 * clipped. `formDisplay` records the morph wrapper's computed display so a
 * block-vs-flex regression in the wrapper is visible in the measurement.
 */
import { act } from "react";
import { ScheduledTasksPage } from "../../src/plugins/scheduled-tasks/ScheduledTasksPage";
import { type GuiScenario, mount } from "../gui-probe-helpers";

function rpc() {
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

async function openTemplate(root: HTMLElement, key: string): Promise<void> {
	await mount(<ScheduledTasksPage rpc={rpc() as never} onBack={() => {}} />, root);
	// The dialog portals to document.body; the card lives in the page body.
	const card = document.querySelector<HTMLButtonElement>(`[data-task-template="${key}"]`);
	if (!card) throw new Error(`template card "${key}" did not render`);
	await act(async () => {
		card.click();
		await new Promise(resolve => setTimeout(resolve, 80));
	});
}

interface FormReading {
	name: string | null;
	cron: string | null;
	time: string | null;
	weekdaysOn: number;
	prompt: string | null;
	formClientH: number;
	formScrollH: number;
	footBottom: number;
	dialogBottom: number;
	formDisplay: string | null;
	morphDisplay: string | null;
}

function readForm(): FormReading {
	const dialog = document.querySelector<HTMLElement>(".gui-cron-dialog");
	const scroll = document.querySelector<HTMLElement>(".gui-cron-form-scroll");
	const foot = document.querySelector<HTMLElement>(".gui-cron-form-foot");
	const morph = document.querySelector<HTMLElement>(".gui-dialog-morph");
	const name = dialog?.querySelector<HTMLInputElement>(".gui-cron-form input.gui-task-input") ?? null;
	const cron = dialog?.querySelector<HTMLInputElement>(".gui-cron-expr") ?? null;
	// W470 moved schedule editing into the trigger column; the left column's
	// first time input is the optional "Ends at" bound, not the routine time.
	const time = dialog?.querySelector<HTMLInputElement>('.gui-cron-trigger-edit input[type="time"]') ?? null;
	const prompt =
		dialog?.querySelector<HTMLTextAreaElement>(".gui-cron-textarea--prompt") ??
		dialog?.querySelector<HTMLTextAreaElement>(".gui-widget-editor-textarea") ??
		null;
	const dialogRect = dialog?.getBoundingClientRect();
	const footRect = foot?.getBoundingClientRect();
	return {
		name: name?.value ?? null,
		cron: cron?.value ?? null,
		time: time?.value ?? null,
		weekdaysOn: dialog?.querySelectorAll(".gui-cron-weekday--on").length ?? 0,
		prompt: prompt?.value ?? null,
		formClientH: scroll ? Math.round(scroll.clientHeight) : 0,
		formScrollH: scroll ? Math.round(scroll.scrollHeight) : 0,
		footBottom: footRect ? Math.round(footRect.bottom) : 0,
		dialogBottom: dialogRect ? Math.round(dialogRect.bottom) : 0,
		formDisplay: scroll ? getComputedStyle(scroll).display : null,
		morphDisplay: morph ? getComputedStyle(morph).display : null,
	};
}

// The probe page mounts with the zh-CN locale (see the screenshots), so the
// expected names are the Chinese template names, not the en-US ones.
const TEMPLATES = {
	nightly: { name: "每晚构建监控", cron: null, time: "02:00", weekdaysOn: 0 },
	errors: { name: "错误摘要", cron: "0 */6 * * *", time: null, weekdaysOn: 0 },
	standup: { name: "站会简报", cron: null, time: "08:45", weekdaysOn: 5 },
	deploy: { name: "部署验证", cron: "*/30 * * * *", time: null, weekdaysOn: 0 },
} as const;

function templateScenario(key: keyof typeof TEMPLATES): GuiScenario {
	const expected = TEMPLATES[key];
	return {
		async render(root) {
			await openTemplate(root, key);
		},
		measure() {
			const form = readForm();
			// Derived booleans keep the contract readable in the JSON dump.
			return {
				...form,
				formScrolls: form.formScrollH - form.formClientH > 8,
				footReachable: form.footBottom <= form.dialogBottom + 1,
			};
		},
		expect: {
			name: expected.name,
			cron: expected.cron,
			formScrolls: true,
			footReachable: true,
			morphDisplay: "flex",
			...(expected.time !== null ? { time: expected.time } : {}),
			...(expected.weekdaysOn > 0 ? { weekdaysOn: expected.weekdaysOn } : {}),
		},
	};
}

export default {
	"task-center-template-nightly": templateScenario("nightly"),
	"task-center-template-errors": templateScenario("errors"),
	"task-center-template-standup": templateScenario("standup"),
	"task-center-template-deploy": templateScenario("deploy"),
};
