/**
 * CronEditor multi-trigger surface: the trigger list (schedule + watch rows),
 * the add-trigger menu (schedule presets + watch form), and the watch
 * trigger's own editor fields. Renders the REAL CronEditor against a stub
 * RPC (models/preview only — no daemon calls on open).
 */
import type { GuiScenario } from "../gui-probe-helpers";
import { clickText, countAll, mount, sleep } from "../gui-probe-helpers";
import { CronEditor } from "../../src/plugins/scheduled-tasks/ScheduledTasksPage";

const stubRpc = {
	request(method: string): Promise<unknown> {
		if (method === "models.listAvailable") return Promise.resolve([]);
		if (method === "cron.nextRuns") return Promise.resolve({ runs: [] });
		return Promise.resolve({});
	},
};

const baseTask = {
	id: "cron-1",
	name: "每日检查",
	enabled: true,
	prompt: "检查队列",
	cwd: "/repo",
	state: { createdAt: 1 },
};

const mixedTask = {
	...baseTask,
	triggers: [
		{ kind: "schedule", schedule: { kind: "daily", time: "09:00" } },
		{ kind: "watch", watch: { kind: "files", paths: ["/repo/CHANGELOG.md"] }, everyMinutes: 15 },
	],
};

const watchTask = {
	...baseTask,
	triggers: [{ kind: "watch", watch: { kind: "command", command: "git status --porcelain" }, everyMinutes: 30 }],
};

function editor(task: unknown) {
	return (
		<div className="gui-main" style={{ width: 1180, height: 760 }}>
			{/* biome-ignore lint/suspicious/noExplicitAny: probe stub, not the product RPC */}
			<CronEditor open rpc={stubRpc as any} task={task as any} busy={false} onCancel={() => {}} onSave={() => {}} />
		</div>
	);
}

const scenarios = {
	"cron-triggers-list": {
		capture: ".gui-cron-dialog",
		async render(root: HTMLElement) {
			await mount(editor(mixedTask), root);
			await sleep(300);
		},
		async measure(body: ParentNode) {
			return {
				triggerRows: countAll(body, ".gui-cron-trigger-row"),
				addButton: countAll(body, "[data-cron-trigger-add]"),
			};
		},
		expect: { triggerRows: 2, addButton: 1 },
	},
	"cron-triggers-addmenu": {
		// No capture crop: the add menu portals below the dialog, so the full
		// viewport frame is the evidence.
		async render(root: HTMLElement) {
			await mount(editor(mixedTask), root);
			await sleep(300);
			await clickText(document.body, "button", "添加触发器");
			await sleep(400);
		},
		async measure(body: ParentNode) {
			return {
				triggerRows: countAll(body, ".gui-cron-trigger-row"),
				presets: countAll(body, ".gui-cron-trigger-preset"),
				menuPresent: body.querySelector(".gui-cron-trigger-menu") ? 1 : 0,
			};
		},
		expect: { triggerRows: 2, presets: 6, menuPresent: 1 },
	},
	"cron-triggers-watchform": {
		capture: ".gui-cron-dialog",
		async render(root: HTMLElement) {
			await mount(editor(watchTask), root);
			await sleep(300);
		},
		async measure(body: ParentNode) {
			const commandInput = body.querySelector<HTMLInputElement>(".gui-cron-dialog input[value*='git status']");
			return {
				triggerRows: countAll(body, ".gui-cron-trigger-row"),
				commandFieldPresent: commandInput ? 1 : 0,
			};
		},
		expect: { triggerRows: 1, commandFieldPresent: 1 },
	},
	"cron-triggers-addwatch": {
		capture: ".gui-cron-dialog",
		async render(root: HTMLElement) {
			await mount(editor(mixedTask), root);
			await sleep(300);
			await clickText(document.body, "button", "添加触发器");
			await sleep(300);
			const textarea = document.body.querySelector<HTMLTextAreaElement>(".gui-cron-trigger-menu textarea");
			if (textarea) {
				const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
				setter?.call(textarea, "/repo/package.json");
				textarea.dispatchEvent(new Event("input", { bubbles: true }));
			}
			await sleep(300);
			// The menu's add button is its last gui-btn (添加触发器 label repeats the
			// opener's text; click the one inside the menu). Query fresh: typing
			// re-rendered the menu, so any earlier node handle is detached.
			const menuButtons = [...document.body.querySelectorAll<HTMLButtonElement>(".gui-cron-trigger-menu .gui-btn")];
			menuButtons.at(-1)?.click();
			await sleep(400);
		},
		async measure(body: ParentNode) {
			return {
				triggerRows: countAll(body, ".gui-cron-trigger-row"),
			};
		},
		expect: { triggerRows: 3 },
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
