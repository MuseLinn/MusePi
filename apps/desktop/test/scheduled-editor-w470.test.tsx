import "./happy-dom-shim";
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { CronEditor } from "../src/plugins/scheduled-tasks/ScheduledTasksPage";

const baseTask = {
	id: "cron-1",
	name: "Daily check",
	enabled: true,
	prompt: "Check the queue",
	cwd: "/repo",
	triggers: [
		{ kind: "schedule", schedule: { kind: "daily", times: ["09:00", "18:30"] } },
		{ kind: "watch", watch: { kind: "files", paths: ["/repo/CHANGELOG.md"] }, everyMinutes: 15 },
	],
	state: { createdAt: 1 },
};

const watchTask = {
	...baseTask,
	id: "cron-watch",
	triggers: [{ kind: "watch", watch: { kind: "command", command: "git status --porcelain" }, everyMinutes: 30 }],
};

let host: HTMLDivElement | null = null;
let root: Root | null = null;

async function flush(frames = 5): Promise<void> {
	await act(async () => {
		for (let i = 0; i < frames; i++) await Bun.sleep(10);
	});
}

async function mountEditor(task: unknown, onSave?: (next: unknown) => void): Promise<void> {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => {
		root!.render(
			createElement(CronEditor, {
				open: true,
				rpc: {
					request: async (method: string) => {
						if (method === "models.listAvailable") return [];
						return {};
					},
				},
				task: task as never,
				busy: false,
				onCancel: () => {},
				onSave: next => onSave?.(next),
			}),
		);
	});
	await flush();
}

function dialog(): HTMLElement {
	const el = document.querySelector<HTMLElement>(".gui-cron-dialog");
	if (!el) throw new Error("cron dialog not mounted");
	return el;
}

function sharedCheckboxes(scope: ParentNode = dialog()): HTMLButtonElement[] {
	return [...scope.querySelectorAll<HTMLButtonElement>('[role="checkbox"]')];
}

afterEach(async () => {
	if (root) await act(async () => root!.unmount());
	root = null;
	host?.remove();
	host = null;
	document.body.innerHTML = "";
	window.localStorage.clear();
});

describe("routine editor W470: shared Checkbox", () => {
	test("footer switches are shared checkbox buttons and drive save state", async () => {
		let saved: Record<string, unknown> | null = null;
		await mountEditor(baseTask, next => {
			saved = next as Record<string, unknown>;
		});
		const root = dialog();
		// No browser-native checkbox survives in the editor.
		expect(root.querySelectorAll("input[type=checkbox]").length).toBe(0);
		const boxes = sharedCheckboxes(root.querySelector(".gui-cron-form-foot")!);
		expect(boxes.length).toBe(2);
		expect(boxes.every(b => b.tagName === "BUTTON" && b.getAttribute("type") === "button")).toBe(true);
		expect(boxes.every(b => (b.textContent ?? "").trim().length > 0)).toBe(true);
		expect(boxes.every(b => b.querySelector(".gui-checkbox-box")?.getAttribute("aria-hidden") === "true")).toBe(true);
		expect(boxes[0]!.getAttribute("aria-checked")).toBe("true");
		expect(boxes[1]!.getAttribute("aria-checked")).toBe("false");

		await act(async () => boxes[0]!.click());
		await act(async () => boxes[1]!.click());
		await flush(2);
		expect(sharedCheckboxes(root.querySelector(".gui-cron-form-foot")!)[0]!.getAttribute("aria-checked")).toBe(
			"false",
		);
		expect(sharedCheckboxes(root.querySelector(".gui-cron-form-foot")!)[1]!.getAttribute("aria-checked")).toBe(
			"true",
		);

		const save = root.querySelector<HTMLButtonElement>(".gui-cron-form-actions .gui-btn--primary");
		expect(save !== null).toBe(true);
		expect(save!.disabled).toBe(false);
		await act(async () => save!.click());
		await flush(2);
		expect(saved).not.toBeNull();
		expect((saved as unknown as { enabled: boolean }).enabled).toBe(false);
		expect((saved as unknown as { silent?: boolean }).silent).toBe(true);
	});

	test("watch editor and add-trigger menu use the shared checkbox as well", async () => {
		let saved: Record<string, unknown> | null = null;
		await mountEditor(watchTask, next => {
			saved = next as Record<string, unknown>;
		});
		const root = dialog();
		expect(root.querySelectorAll("input[type=checkbox]").length).toBe(0);
		// Two footer boxes + the selected watch trigger's loud checkbox.
		expect(sharedCheckboxes(root).length).toBe(3);
		const loud = sharedCheckboxes(root).find(b => (b.textContent ?? "").includes("Note the change"));
		expect(loud !== undefined).toBe(true);
		expect(loud!.getAttribute("aria-checked")).toBe("true");
		await act(async () => loud!.click());
		await flush(2);

		const save = root.querySelector<HTMLButtonElement>(".gui-cron-form-actions .gui-btn--primary")!;
		await act(async () => save.click());
		await flush(2);
		const triggers = (saved as unknown as { triggers: Array<{ kind: string; suppressNote?: boolean }> }).triggers;
		expect(triggers[0]!.suppressNote).toBe(true);

		// The add-trigger menu is portalled; its watch loud switch is shared too.
		const add = root.querySelector<HTMLButtonElement>("[data-cron-trigger-add]")!;
		await act(async () => add.click());
		await flush(4);
		const menu = document.querySelector<HTMLElement>(".gui-cron-trigger-menu");
		expect(menu !== null).toBe(true);
		expect(menu!.querySelectorAll("input[type=checkbox]").length).toBe(0);
		expect(menu!.querySelectorAll('[role="checkbox"]').length).toBe(1);
	});
});

function ruleBody(css: string, selector: string): string {
	const marker = `${selector} {`;
	const start = css.indexOf(marker);
	if (start < 0) return "";
	const end = css.indexOf("}", start);
	return end < 0 ? "" : css.slice(start, end);
}

describe("routine editor W470: dialog scrolling contract", () => {
	test("the morph wrapper continues the dialog's flex column so the body scrolls and the footer stays pinned", () => {
		// Original failure: `.gui-dialog-morph` is block by default, which voids the
		// scroller's `flex: 1 1 auto`; the footer then falls below the fixed-height
		// dialog with no wheel target. Lock the chain in the stylesheet itself —
		// the probe (scheduled-editor.tsx) proves the rendered result in Chromium.
		const css = readFileSync(join(import.meta.dir, "../src/styles/gui-widgets.css"), "utf8");
		const morph = ruleBody(css, ".gui-dialog.gui-cron-dialog > .gui-dialog-morph");
		expect(morph).toContain("display: flex;");
		expect(morph).toContain("flex-direction: column;");
		expect(morph).toContain("min-height: 0;");
		const scroll = ruleBody(css, ".gui-cron-form-scroll");
		expect(scroll).toContain("flex: 1 1 auto;");
		expect(scroll).toContain("min-height: 0;");
		expect(scroll).toContain("overflow-y: auto;");
		const foot = ruleBody(css, ".gui-cron-form-foot");
		expect(foot).toContain("flex-shrink: 0;");
		// Narrow layouts collapse the two columns; the desktop dialog keeps two.
		expect(css).toContain("grid-template-columns: minmax(0, 1fr) minmax(0, 1.04fr);");
		expect(css).toMatch(
			/@media \(max-width: 1100px\) \{\s*\.gui-cron-form-grid \{\s*grid-template-columns: minmax\(0, 1fr\);/,
		);
	});
});

describe("routine editor W470: dialog hierarchy", () => {
	test("visible title + description distinguish new and edit, with header/scroller/footer as the dialog's three parts", async () => {
		await mountEditor({ ...baseTask, id: "", name: "" });
		let dlg = dialog();
		const morph = dlg.querySelector(".gui-dialog-morph")!;
		const parts = [...morph.children].map(el => el.className.split(" ")[0]);
		expect(parts).toEqual(["gui-cron-head", "gui-cron-form-scroll", "gui-cron-form-foot"]);
		const head = dlg.querySelector<HTMLElement>(".gui-cron-head")!;
		expect((head.querySelector(".gui-cron-title")?.textContent ?? "").trim()).toBe("New routine");
		expect((head.querySelector(".gui-cron-desc")?.textContent ?? "").trim().length > 0).toBe(true);
		expect(head.querySelector(".gui-cron-close") !== null).toBe(true);
		const scroller = dlg.querySelector<HTMLElement>(".gui-cron-form-scroll")!;
		const foot = dlg.querySelector<HTMLElement>(".gui-cron-form-foot")!;
		// The actions and switches live outside the scroller: they cannot scroll away.
		expect(scroller.contains(foot)).toBe(false);
		expect(foot.querySelector(".gui-cron-form-actions") !== null).toBe(true);
		expect(foot.querySelectorAll('[role="checkbox"]').length).toBe(2);
		expect(scroller.querySelector(".gui-cron-form-grid") !== null).toBe(true);

		await act(async () => root!.unmount());
		root = null;
		host?.remove();
		host = null;
		document.body.innerHTML = "";
		// Remount as an edit of an existing routine.
		await mountEditor(baseTask);
		dlg = dialog();
		expect((dlg.querySelector(".gui-cron-title")?.textContent ?? "").trim()).toBe("Edit routine");
	});

	test("two columns group task basics/run settings on the left and trigger editing on the right", async () => {
		await mountEditor(baseTask);
		const root = dialog();
		const basics = root.querySelector<HTMLElement>('[data-cron-col="basics"]')!;
		const triggers = root.querySelector<HTMLElement>('[data-cron-col="triggers"]')!;
		expect(basics !== null && triggers !== null).toBe(true);
		expect(basics.querySelector('[data-cron-section="basics"]') !== null).toBe(true);
		expect(basics.querySelector('[data-cron-section="run"]') !== null).toBe(true);
		expect(triggers.querySelector('[data-cron-section="triggers"]') !== null).toBe(true);
		// Required fields are marked and their labels are wired to the inputs.
		const name = root.querySelector<HTMLInputElement>("input[aria-required='true']");
		expect(name !== null).toBe(true);
		expect(name!.id.length > 0).toBe(true);
		const label = root.querySelector<HTMLLabelElement>(`label[for="${name!.id}"]`);
		expect(label !== null).toBe(true);
		expect((label!.textContent ?? "").trim()).toBe("Name *");
		const prompt = root.querySelector<HTMLTextAreaElement>("textarea[aria-required='true']")!;
		expect(root.querySelector(`label[for="${prompt.id}"]`) !== null).toBe(true);
		// Daily fire times belong to the selected trigger's edit surface, not the left column.
		const triggerTimes = [...triggers.querySelectorAll<HTMLInputElement>('input[type="time"]')].map(i => i.value);
		expect(triggerTimes).toContain("09:00");
		expect(triggerTimes).toContain("18:30");
		const basicsTimes = [...basics.querySelectorAll<HTMLInputElement>('input[type="time"]')].map(i => i.value);
		expect(basicsTimes).not.toContain("09:00");
		expect(basicsTimes).not.toContain("18:30");
		// Trigger list, add button and the selected trigger's type selector share the right column.
		expect(triggers.querySelectorAll(".gui-cron-trigger-row").length).toBe(2);
		expect(triggers.querySelector("[data-cron-trigger-add]") !== null).toBe(true);
		expect(triggers.querySelector(".gui-select-trigger") !== null).toBe(true);
	});
});
