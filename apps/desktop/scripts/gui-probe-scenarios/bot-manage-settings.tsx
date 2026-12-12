/**
 * The desktop bot pane after the DS-hierarchy pass: pinned hero + gear,
 * labeled sections on the details home, the settings page (identity card,
 * profile, code mode), and the library tab's conversation-content chrome.
 */
import type { CSSProperties } from "react";
import { BotManagePane } from "../../src/components/BotManagePane";
import { PromptProvider } from "../../src/lib/prompt-dialog";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

const bot = {
	id: "hagen",
	name: "Hagen",
	avatar: "pet/heart",
	color: "#2563eb",
	model: "mock/alpha",
	preset: "work",
	workspace: "/tmp/hagen",
	title: "Chief of Staff",
	main: true as const,
};

async function request(method: string, params?: unknown): Promise<unknown> {
	if (method === "bot.get" || method === "bot.list") return method === "bot.list" ? [bot] : { ...bot };
	if (method === "bot.upsert") return { ...bot, ...(params as object) };
	if (method === "bot.persona") return { identity: "Keeps the brief short.", soul: "Dry.", user: "" };
	if (method === "models.listAvailable")
		return [{ id: "alpha", name: "Alpha", provider: "mock", providerLabel: "Mock" }];
	if (method === "presets.list") return { modes: [{ id: "work", label: "Work" }] };
	if (method === "memory.workspace")
		return { supported: true, files: [{ name: "MEMORY.md", size: 240, mtimeMs: Date.now() }] };
	if (method === "notes.list") return { notes: [] };
	if (method === "bot.skills") return { approved: ["brief-writer"], pending: [] };
	if (method === "cron.list") return { tasks: [] };
	if (method === "approval.audit") return { records: [] };
	if (method === "settings.get") return { modelRoles: { default: "mock/alpha" } };
	return {};
}

const rpc = { request } as never;

const frame = (child: React.ReactNode) => (
	<div style={{ width: 400, height: 900, background: "var(--color-background)", padding: 12 } as CSSProperties}>
		<PromptProvider>
			<BotManagePane rpc={rpc} bot={bot} onOpenKnowledge={() => {}} />
		</PromptProvider>
		{child}
	</div>
);

function sectionOrder(text: string, labels: string[]): boolean {
	let at = -1;
	for (const label of labels) {
		const next = text.indexOf(label, at + 1);
		if (next < 0) return false;
		at = next;
	}
	return true;
}

export default {
	"bot manage details hierarchy": {
		capture: ".gui-bot-manage",
		async render(root) {
			await mount(frame(null), root);
			await sleep(300);
			return undefined;
		},
		measure(body) {
			const pane = body.querySelector<HTMLElement>(".gui-bot-manage");
			const text = pane?.textContent ?? "";
			return {
				elements: {
					gear: readElement(body.querySelector("[data-bot-manage-settings-open]")),
					about: readElement(body.querySelector("[data-bot-manage-about]")),
				},
				// DS order: model, preset, permission, workspace, about, memory.
				orderOk: sectionOrder(text, ["模型", "预设", "权限", "工作目录", "关于", "记忆"]),
				hasPersonaRow: body.querySelector("[data-bot-manage-persona]") !== null,
			};
		},
		expect: {
			gear: { display: "grid", "box.w": { min: 24 } },
			about: { "box.w": { min: 280 } },
			orderOk: true,
			hasPersonaRow: false,
		},
	},
	"bot manage settings page": {
		capture: ".gui-bot-manage",
		async render(root) {
			await mount(frame(null), root);
			await sleep(250);
			document.querySelector<HTMLButtonElement>("[data-bot-manage-settings-open]")?.click();
			await sleep(300);
			return undefined;
		},
		measure(body) {
			const page = body.querySelector<HTMLElement>("[data-bot-manage-page='settings']");
			return {
				elements: {
					page: readElement(page),
					identityCard: readElement(body.querySelector(".bm-settings-id")),
					codeMode: readElement(body.querySelector("[data-bot-code-mode]")),
				},
				hasProfile: (page?.textContent ?? "").includes("资料"),
				hasCodeMode: body.querySelector("[data-bot-code-mode]") !== null,
			};
		},
		expect: {
			identityCard: { display: "flex", "box.w": { min: 280 } },
			codeMode: { display: "block", "box.w": { min: 280 } },
			hasProfile: true,
			hasCodeMode: true,
		},
	},
	"bot manage library tab": {
		capture: ".gui-bot-manage",
		async render(root) {
			await mount(frame(null), root);
			await sleep(250);
			const tab = Array.from(document.querySelectorAll<HTMLButtonElement>(".gui-seg-item")).find(item =>
				(item.textContent ?? "").includes("资料库"),
			);
			tab?.click();
			await sleep(300);
			return undefined;
		},
		measure(body) {
			return {
				elements: {
					search: readElement(body.querySelector("[data-bot-library] input")),
					chips: readElement(body.querySelector(".bm-library-chips")),
				},
				hasFile: (body.querySelector("[data-bot-library]")?.textContent ?? "").includes("MEMORY.md"),
				hasSkill: (body.querySelector("[data-bot-library]")?.textContent ?? "").includes("brief-writer"),
			};
		},
		expect: {
			search: { "box.w": { min: 200 } },
			hasFile: true,
			hasSkill: true,
		},
	},
} satisfies Record<string, GuiScenario>;
