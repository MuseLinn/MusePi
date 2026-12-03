/**
 * The mobile/narrow bot-manage sheet: the real HeaderBar opener, the
 * paged details home, and a pushed knowledge page.
 */
import type { CSSProperties, ReactNode } from "react";
import { HeaderBar } from "@musepi/client-core/src/components/shell/HeaderBar";
import type { GuestSnapshot, SessionClient } from "@musepi/client-core/src/lib/client";
import type { WorkspaceSessionInfo } from "@musepi/pi-wire";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";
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

const sessions: WorkspaceSessionInfo[] = [
	{
		id: "s-hagen",
		title: "Weekly brief",
		cwd: "/tmp/hagen",
		messageCount: 3,
		working: false,
		paused: false,
		live: true,
		owner: { kind: "bot", id: "hagen" },
		ownerName: "Hagen",
		updatedAt: 1_767_000_000_000,
	},
];

async function request(method: string, params?: unknown): Promise<unknown> {
	if (method === "bot.get" || method === "bot.list") return method === "bot.list" ? [bot] : { ...bot };
	if (method === "bot.upsert") return { ...bot, ...(params as object) };
	if (method === "bot.persona") return { identity: "", soul: "Keep the weekly brief short.", user: "" };
	if (method === "cron.list") return { tasks: [{ id: "r1", name: "Morning check-in", enabled: true, botId: "hagen" }] };
	if (method === "memory.workspace") return { supported: true, files: [{ name: "MEMORY.md", size: 240 }] };
	if (method === "memory.workspaceRead") return { content: "Hagen remembers the 0.8.0 plan." };
	if (method === "notes.list") return { notes: [{ id: "brief", body: "Keep the weekly brief short.\nNext: ship 0.8." }] };
	if (method === "group.list") return [];
	return { ok: true };
}

const snapshot: GuestSnapshot = {
	phase: "live",
	endedReason: null,
	header: { type: "session", id: "s-hagen", timestamp: "2026-12-03T00:00:00Z", cwd: "/tmp/hagen", title: "Hagen" },
	entries: [],
	state: { isStreaming: false, queuedMessageCount: 0, cwd: "/tmp/hagen", participants: [], sessionName: "Hagen" },
	agents: [],
	progress: new Map(),
	lifecycle: new Map(),
	stream: null,
	streamDone: false,
	activeTools: new Map(),
	working: false,
	compacting: false,
	roundDurations: new Map(),
	readOnly: false,
	workspace: sessions,
	focusedSessionId: "s-hagen",
	uiRequest: null,
	uiRequestPending: false,
	approvalRequest: null,
};

const client = {
	subscribe: () => () => {},
	getSnapshot: () => snapshot,
	sendPrompt: async () => {},
	sendThinkingLevel: () => {},
	sendAbort: () => {},
	selectWorkspaceSession: () => {},
	sendUiResponse: () => {},
	sendAgentCmd: () => {},
	fetchTranscript: async () => null,
	rpc: async (method: string, params?: unknown) => request(method, params),
	onDaemonEvent: () => () => {},
	approvalRequest: null,
	respondApproval: () => {},
	plaintext: true,
	workspace: sessions,
	focusedSessionId: "s-hagen",
} as unknown as SessionClient;

const rpc = {
	request,
	rpc: request,
} as unknown as SessionClient & { request: (method: string, params?: unknown) => Promise<unknown> };

const phoneScene = (header: ReactNode, rest?: ReactNode): ReactNode => (
	<div
		className="sh-app"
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
		{header}
		<div style={{ flex: 1, padding: 16, color: "var(--color-text-muted)", fontSize: 14 }}>
			The conversation sits here. The header button opens manage as a sheet.
		</div>
		{rest}
	</div>
);

const header = (
	<HeaderBar
		client={client}
		railOpen={false}
		onToggleRail={() => {}}
		onLeave={() => {}}
		activePanel={null}
		onSelectPanel={() => {}}
		currentLink="musepi://guest"
		onSwitchTo={() => {}}
		sessions={sessions}
		focusedSessionId="s-hagen"
		onSelectSession={() => {}}
		onNewSession={() => {}}
	/>
);

export default {
	"bot manage sheet closed": {
		capture: "viewport",
		async render(root) {
			await mount(phoneScene(header), root);
			await sleep(250);
			return undefined;
		},
		measure(body) {
			return {
				elements: {
					open: readElement(body.querySelector("[data-bot-manage-open]")),
					header: readElement(body.querySelector("header.sh-header")),
					sheet: body.querySelector("[data-bot-manage-sheet]"),
				},
			};
		},
		expect: {
			open: { display: "flex", "box.h": { min: 40 }, "box.w": { min: 40 } },
		},
	},
	"bot manage sheet open": {
		capture: "viewport",
		async render(root) {
			await mount(phoneScene(header), root);
			await sleep(200);
			document.querySelector<HTMLButtonElement>("[data-bot-manage-open]")?.click();
			await sleep(300);
			return undefined;
		},
		measure() {
			const sheet = document.querySelector("[data-bot-manage-sheet-card]");
			return {
				elements: {
					card: readElement(sheet instanceof HTMLElement ? sheet : null),
					memory: readElement(document.querySelector("[data-bot-manage-memory]")),
					knowledge: readElement(document.querySelector("[data-bot-manage-knowledge]")),
					persona: readElement(document.querySelector("[data-bot-manage-persona]")),
				},
				hasPersona: (sheet?.textContent ?? "").includes("Persona"),
				hasManageLabel: (sheet?.textContent ?? "").includes("Manage"),
				dumpsFilesOnHome: (sheet?.textContent ?? "").includes("MEMORY.md"),
			};
		},
		expect: {
			card: { borderRadius: "16px", display: "flex" },
			memory: { display: "flex", "box.w": { min: 280 } },
			knowledge: { display: "flex", "box.w": { min: 280 } },
			persona: { display: "flex", "box.w": { min: 280 } },
			hasPersona: true,
			hasManageLabel: false,
			dumpsFilesOnHome: false,
		},
	},
	"bot manage sheet knowledge": {
		capture: "viewport",
		async render(root) {
			await mount(phoneScene(header), root);
			await sleep(200);
			document.querySelector<HTMLButtonElement>("[data-bot-manage-open]")?.click();
			await sleep(250);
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
					persona: readElement(body.querySelector("[data-bot-manage-persona]")),
				},
				hasPersona: (pane?.textContent ?? "").includes("Persona"),
				hasManageLabel: (pane?.textContent ?? "").includes("Manage"),
				dumpsFilesOnHome: (pane?.textContent ?? "").includes("MEMORY.md"),
			};
		},
		expect: {
			memory: { display: "flex", "box.w": { min: 280 } },
			persona: { display: "flex", "box.w": { min: 280 } },
			hasPersona: true,
			hasManageLabel: false,
			dumpsFilesOnHome: false,
		},
	},
} satisfies Record<string, GuiScenario>;
