/**
 * Routine editor chat trigger (#W249): the add-trigger menu grows a chat
 * section (bot select + keywords), and a selected chat trigger shows its
 * edit surface. Mounted at the CronEditor level under a stub RPC.
 */
import type { RpcClient } from "@musepi/client-core";
import { CronEditor } from "../../src/plugins/scheduled-tasks/ScheduledTasksPage";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

/** typeInto only knows HTMLInputElement; a textarea needs its own setter. */
async function typeIntoTextarea(area: HTMLTextAreaElement, value: string): Promise<void> {
	const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
	setter?.call(area, value);
	area.dispatchEvent(new Event("input", { bubbles: true }));
	await new Promise(resolve => setTimeout(resolve, 100));
}

const rpc = {
	request: async (method: string) => {
		if (method.startsWith("models.list")) return [];
		if (method === "settings.get") return {};
		return {};
	},
	addEventListener: () => () => {},
} as unknown as RpcClient;

const botNames = { hagen: "Hagen", leo: "Leo" };

const diag: {
	menuChatPresent: boolean;
	addDisabled: boolean | null;
	containsAfterType: string | null;
	addBtnFound: boolean;
	menuPresent: boolean;
	menuText: string | null;
} = {
	menuChatPresent: false,
	addDisabled: null,
	containsAfterType: null,
	addBtnFound: false,
	menuPresent: false,
	menuText: null,
};

const scheduleTask = {
	id: "",
	name: "",
	enabled: true,
	triggers: [{ kind: "schedule", schedule: { kind: "daily", time: "09:00" } }],
	prompt: "do the thing",
	cwd: "/tmp",
	state: { createdAt: 0 },
};

const chatTask = {
	id: "t-chat",
	name: "invoices",
	enabled: true,
	triggers: [{ kind: "chat", fromBotId: "hagen", contains: ["invoice"] }],
	prompt: "handle it",
	cwd: "/tmp",
	state: { createdAt: 0 },
};

export default {
	"cron-chat-add": {
		capture: ".gui-cron-dialog",
		async render(root: HTMLElement) {
			await mount(
				<CronEditor
					open
					rpc={rpc}
					task={scheduleTask as never}
					busy={false}
					botNames={botNames}
					onCancel={() => {}}
					onSave={() => {}}
				/>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 500));
			diag.addBtnFound = document.querySelector("[data-cron-trigger-add]") !== null;
			document.querySelector<HTMLElement>("[data-cron-trigger-add]")?.click();
			await new Promise(resolve => setTimeout(resolve, 400));
			diag.menuPresent = document.querySelector(".gui-cron-trigger-menu") !== null;
			diag.menuText = document.querySelector(".gui-cron-trigger-menu")?.textContent?.slice(0, 120) ?? null;
			// The add menu is a portal to document.body, outside `root`.
			const contains = document.querySelector<HTMLTextAreaElement>("[data-cron-chat-contains]");
			diag.menuChatPresent = contains !== null;
			if (contains) await typeIntoTextarea(contains, "invoice");
			await new Promise(resolve => setTimeout(resolve, 200));
			const addBtn = document.querySelector<HTMLButtonElement>("[data-cron-chat-add]");
			diag.addDisabled = addBtn?.disabled ?? null;
			diag.containsAfterType = contains?.value ?? null;
			addBtn?.click();
			await new Promise(resolve => setTimeout(resolve, 500));
		},
		async measure(body: ParentNode) {
			const rows = [...body.querySelectorAll(".gui-cron-trigger-row")].map(el => el.textContent ?? "");
			return {
				...diag,
				rowCount: rows.length,
				chatRowPresent: rows.some(text => text.includes("invoice")),
				chatKindLabel: rows.some(text => text.includes("收到 bot 消息时") || text.includes("bot message")),
			};
		},
		expect: {
			rowCount: 2,
			chatRowPresent: true,
			chatKindLabel: true,
		},
	},
	"cron-chat-edit": {
		capture: ".gui-cron-dialog",
		async render(root: HTMLElement) {
			await mount(
				<CronEditor
					open
					rpc={rpc}
					task={chatTask as never}
					busy={false}
					botNames={botNames}
					onCancel={() => {}}
					onSave={() => {}}
				/>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 500));
		},
		async measure(body: ParentNode) {
			const contains = body.querySelector<HTMLTextAreaElement>("[data-cron-chat-contains-edit]");
			return {
				editSurfacePresent: contains !== null,
				containsValue: contains?.value ?? null,
			};
		},
		expect: {
			editSurfacePresent: true,
			containsValue: "invoice",
		},
	},
} satisfies Record<string, GuiScenario>;
