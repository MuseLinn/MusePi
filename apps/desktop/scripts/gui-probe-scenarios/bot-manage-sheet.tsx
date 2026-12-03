/**
 * The mobile/narrow bot-manage sheet: how it is opened, the details home
 * (Memory as a Manage row), and the knowledge page.
 */
import type { CSSProperties, ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";
import { BotManageSheet } from "@musepi/client-core/src/components/bot-manage/BotManageSheet";
import type { SessionClient } from "@musepi/client-core/src/lib/client";
import { BotManagePane } from "../../src/components/BotManagePane";
import { PromptProvider } from "../../src/lib/prompt-dialog";

const bot = {
	id: "hagen",
	name: "Hagen",
	avatar: "pet/heart",
	color: "#2563eb",
	model: "mock/alpha",
	preset: "work",
	workspace: "/tmp/hagen",
	main: true as const,
};

const rpc = {
	request: async (method: string, params?: unknown) => {
		if (method === "bot.get" || method === "bot.list") return method === "bot.list" ? [bot] : { ...bot };
		if (method === "bot.upsert") return { ...bot, ...(params as object) };
		if (method === "bot.persona") return { identity: "", soul: "Keep the weekly brief short.", user: "" };
		if (method === "cron.list") return { tasks: [{ id: "r1", name: "Morning check-in", enabled: true, botId: "hagen" }] };
		if (method === "memory.workspace") return { supported: true, files: [{ name: "MEMORY.md", size: 240 }] };
		if (method === "memory.workspaceRead") return { content: "Hagen remembers the 0.8.0 plan." };
		if (method === "notes.list")
			return { notes: [{ id: "brief", body: "Keep the weekly brief short.\nNext: ship 0.8." }] };
		return { ok: true };
	},
	rpc: async (method: string, params?: unknown) => rpc.request(method, params),
} as unknown as SessionClient & { request: (method: string, params?: unknown) => Promise<unknown> };

const frame = (children: ReactNode, openButton = false): ReactNode => (
	<div
		className="bot-manage-sheet-scene"
		data-surface="mobile"
		style={
			{
				width: 390,
				height: 844,
				background: "var(--color-background)",
				color: "var(--color-text)",
				position: "relative",
				display: "flex",
				flexDirection: "column",
			} as CSSProperties
		}
	>
		<header
			className="sh-header"
			style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "8px 12px" }}
		>
			<span className="sh-title">Hagen</span>
			<button
				type="button"
				className="sh-btn sh-btn-icon"
				data-bot-manage-open=""
				aria-label="Bot"
				style={{ opacity: openButton ? 1 : 1 }}
			>
				Bot
			</button>
		</header>
		<div style={{ flex: 1, padding: 16, color: "var(--color-text-muted)", fontSize: 14 }}>
			The conversation sits here. The Bot button opens manage as a sheet.
		</div>
		{children}
	</div>
);

export default {
	"bot manage sheet closed": {
		capture: "viewport",
		async render(root) {
			await mount(frame(null, true), root);
			await sleep(150);
			return undefined;
		},
		measure(body) {
			return {
				elements: {
					open: readElement(body.querySelector("[data-bot-manage-open]")),
					sheet: body.querySelector("[data-bot-manage-sheet]"),
				},
			};
		},
	},
	"bot manage sheet open": {
		capture: "viewport",
		async render(root) {
			await mount(
				frame(
					<BotManageSheet client={rpc} bot={bot} open onClose={() => {}} />,
				),
				root,
			);
			await sleep(250);
			return undefined;
		},
		measure(body) {
			const sheet = document.querySelector("[data-bot-manage-sheet-card]");
			return {
				elements: {
					card: readElement(sheet instanceof HTMLElement ? sheet : null),
					memory: readElement(document.querySelector("[data-bot-manage-memory]")),
					knowledge: readElement(document.querySelector("[data-bot-manage-knowledge]")),
				},
				hasManage: (sheet?.textContent ?? "").includes("Manage"),
				dumpsFilesOnHome: (sheet?.textContent ?? "").includes("MEMORY.md"),
			};
		},
		expect: {
			card: { borderRadius: "16px", display: "flex" },
			memory: { display: "flex", "box.w": { min: 280 } },
			knowledge: { display: "flex", "box.w": { min: 280 } },
			hasManage: true,
			dumpsFilesOnHome: false,
		},
	},
	"bot manage sheet knowledge": {
		capture: "viewport",
		async render(root) {
			await mount(
				frame(<BotManageSheet client={rpc} bot={bot} open onClose={() => {}} />),
				root,
			);
			await sleep(200);
			document.querySelector<HTMLButtonElement>("[data-bot-manage-knowledge]")?.click();
			await sleep(200);
			return undefined;
		},
		measure() {
			const page = document.querySelector("[data-bot-manage-page='knowledge']");
			return {
				elements: { page: readElement(page instanceof HTMLElement ? page : null) },
				hasBrief: (page?.textContent ?? "").includes("Brief") || (page?.textContent ?? "").includes("weekly"),
			};
		},
	},
	"bot manage pane paged": {
		capture: ".gui-bot-manage",
		async render(root) {
			await mount(
				<div style={{ width: 390, height: 844, background: "var(--color-background)", padding: 12 } as CSSProperties}>
					<PromptProvider>
						<BotManagePane rpc={rpc as never} bot={bot} onOpenKnowledge={() => {}} />
					</PromptProvider>
				</div>,
				root,
			);
			await sleep(200);
			return undefined;
		},
		measure(body) {
			const pane = body.querySelector<HTMLElement>(".gui-bot-manage");
			return {
				elements: {
					pane: readElement(pane),
					memory: readElement(body.querySelector("[data-bot-manage-memory]")),
				},
				hasManage: (pane?.textContent ?? "").includes("Manage"),
				dumpsFilesOnHome: (pane?.textContent ?? "").includes("MEMORY.md"),
			};
		},
		expect: {
			memory: { display: "flex", "box.w": { min: 280 } },
			hasManage: true,
			dumpsFilesOnHome: false,
		},
	},
} satisfies Record<string, GuiScenario>;
