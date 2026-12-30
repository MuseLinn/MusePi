import { t } from "@musepi/client-core";
import { HeaderBar } from "@musepi/client-core/src/components/shell/HeaderBar";
import type { PeerSnapshot, SessionClient } from "@musepi/client-core/src/lib/client";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import { BotManagePane } from "@musepi/client-ui-agents/src/client/BotManagePane";
import type { WorkspaceSessionInfo } from "@musepi/pi-wire";
/**
 * The mobile/narrow bot-manage sheet: the real HeaderBar opener, the
 * paged details home, and a pushed knowledge page.
 *
 * Run at PHONE width (`--width 390`): below 600px the probe emulates a
 * phone (touch + no-hover), which is what makes HeaderBar take its
 * mobile branch and show the manage opener at all. At desktop width the
 * same surface is the docked right pane — covered by bot-chat-chrome's
 * right-panel scenario instead.
 */
import type { CSSProperties, ReactNode } from "react";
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
	if (method === "cron.list")
		return { tasks: [{ id: "r1", name: "Morning check-in", enabled: true, botId: "hagen" }] };
	if (method === "cron.toggle")
		return { tasks: [{ id: "r1", name: "Morning check-in", enabled: false, botId: "hagen" }] };
	if (method === "cron.runNow") return { ok: true };
	if (method === "models.listAvailable")
		return [
			{ id: "alpha", name: "Alpha", provider: "mock", providerLabel: "Mock" },
			{ id: "beta", name: "Beta Long Name That Must Not Push The Row", provider: "mock", providerLabel: "Mock" },
		];
	if (method === "presets.list")
		return {
			modes: [
				{ id: "work", label: "Work" },
				{ id: "chat", label: "Chat" },
			],
		};
	if (method === "memory.workspace") return { supported: true, files: [{ name: "MEMORY.md", size: 240 }] };
	if (method === "memory.workspaceRead") return { content: "Hagen remembers the 0.8.0 plan." };
	if (method === "notes.list")
		return { notes: [{ id: "brief", body: "Keep the weekly brief short.\nNext: ship 0.8." }] };
	if (method === "group.list") return [];
	return { ok: true };
}

const snapshot: PeerSnapshot = {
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
		currentLink="musepi://peer"
		onSwitchTo={() => {}}
		sessions={sessions}
		focusedSessionId="s-hagen"
		onSelectSession={() => {}}
		onNewSession={() => {}}
	/>
);

async function openManageSheet(tab?: "identity"): Promise<void> {
	const direct = document.querySelector<HTMLButtonElement>("[data-bot-manage-open]");
	if (direct) {
		direct.click();
	} else {
		document.querySelector<HTMLButtonElement>("[data-header-more]")?.click();
		await sleep(120);
		document.querySelector<HTMLButtonElement>("[data-header-more-bot]")?.click();
	}
	await sleep(250);
	if (tab) {
		document.querySelector<HTMLButtonElement>(`[data-bot-hub-tab="${tab}"]`)?.click();
		await sleep(250);
	}
}

export default {
	"bot manage sheet closed": {
		capture: "viewport",
		rootClasses: ["sh-mobile"],
		async render(root) {
			await mount(phoneScene(header), root);
			await sleep(250);
			return undefined;
		},
		measure(body) {
			return {
				elements: {
					more: readElement(body.querySelector("[data-header-more]")),
					header: readElement(body.querySelector("header.sh-header")),
					sheet: body.querySelector("[data-bot-manage-sheet]"),
				},
			};
		},
		expect: {
			more: { display: "flex", "box.h": { min: 30 }, "box.w": { min: 30 } },
		},
	},
	"bot manage sheet open": {
		capture: "viewport",
		rootClasses: ["sh-mobile"],
		async render(root) {
			await mount(phoneScene(header), root);
			await sleep(200);
			await openManageSheet();
			return undefined;
		},
		measure() {
			const sheet = document.querySelector("[data-bot-manage-sheet-card]");
			const tasksTab = document.querySelector<HTMLElement>('[data-bot-hub-tab="tasks"]');
			const tasksPanel = document.querySelector<HTMLElement>('[data-bot-hub-panel="tasks"]');
			const identityPanel = document.querySelector<HTMLElement>('[data-bot-hub-panel="identity"]');
			return {
				elements: {
					card: readElement(sheet instanceof HTMLElement ? sheet : null),
					tasksTab: readElement(tasksTab),
					tasksPanel: readElement(tasksPanel),
				},
				tasksTabSelected: tasksTab?.getAttribute("aria-selected") === "true",
				tasksPanelVisible: tasksPanel !== null && !tasksPanel.hasAttribute("hidden"),
				identityPanelHidden: identityPanel?.hasAttribute("hidden") === true,
				duplicatePagesMounted: document.querySelector("[data-bot-manage-about]") !== null,
				hasManageLabel: (sheet?.textContent ?? "").includes("Manage"),
				dumpsFilesOnHome: (sheet?.textContent ?? "").includes("MEMORY.md"),
			};
		},
		expect: {
			card: { borderRadius: "22px 22px 0px 0px", display: "flex" },
			tasksTabSelected: true,
			tasksPanelVisible: true,
			identityPanelHidden: true,
			duplicatePagesMounted: false,
			hasManageLabel: false,
			dumpsFilesOnHome: false,
		},
	},
	"bot manage sheet identity": {
		capture: "viewport",
		rootClasses: ["sh-mobile"],
		async render(root) {
			await mount(phoneScene(header), root);
			await sleep(200);
			await openManageSheet("identity");
			return undefined;
		},
		measure() {
			const sheet = document.querySelector("[data-bot-manage-sheet-card]");
			return {
				elements: {
					card: readElement(sheet instanceof HTMLElement ? sheet : null),
					memory: readElement(document.querySelector("[data-bot-manage-memory]")),
					knowledge: readElement(document.querySelector("[data-bot-manage-knowledge]")),
					persona: readElement(document.querySelector("[data-bot-manage-about]")),
				},
				hasPersona: document.querySelector("[data-bot-manage-about]") !== null,
				hasManageLabel: (sheet?.textContent ?? "").includes("Manage"),
				dumpsFilesOnHome: (sheet?.textContent ?? "").includes("MEMORY.md"),
			};
		},
		expect: {
			card: { borderRadius: "22px 22px 0px 0px", display: "flex" },
			memory: { display: "flex", "box.w": { min: 280 } },
			knowledge: { display: "flex", "box.w": { min: 280 } },
			persona: { "box.w": { min: 280 } },
			hasPersona: true,
			hasManageLabel: false,
			dumpsFilesOnHome: false,
		},
	},
	"bot manage sheet knowledge": {
		capture: "viewport",
		rootClasses: ["sh-mobile"],
		async render(root) {
			await mount(phoneScene(header), root);
			await sleep(200);
			await openManageSheet("identity");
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
		expect: {
			hasBrief: true,
		},
	},
	"bot manage sheet model picker": {
		capture: "viewport",
		rootClasses: ["sh-mobile"],
		async render(root) {
			await mount(phoneScene(header), root);
			await sleep(200);
			await openManageSheet("identity");
			document.querySelector<HTMLButtonElement>("[data-bot-manage-catalog='model']")?.click();
			await sleep(250);
			return undefined;
		},
		measure() {
			const page = document.querySelector<HTMLElement>("[data-bot-manage-page='model']");
			const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-bot-picker='model']"));
			const inherit = document.querySelector<HTMLElement>("[data-bot-picker-value='inherit']");
			return {
				elements: {
					page: readElement(page),
					search: readElement(document.querySelector("[data-bot-manage-page='model'] input")),
					first: readElement(rows[0] ?? null),
					last: readElement(rows[rows.length - 1] ?? null),
					inherit: readElement(inherit),
				},
				rowCount: rows.length,
				// The selected row is the one already stored on the identity.
				selected: rows
					.filter(row => row.getAttribute("aria-checked") === "true")
					.map(row => row.dataset.botPickerValue),
			};
		},
		expect: {
			page: { display: "flex", "box.w": { min: 320 } },
			search: { "box.h": { min: 36 } },
			// A full-width touch target: the whole row is the radio, not a 16px dot.
			first: { "box.w": { min: 280 }, "box.h": { min: 48 } },
			last: { "box.w": { min: 280 }, "box.h": { min: 48 } },
			rowCount: 3,
			selected: ["mock/alpha"],
		},
	},
	"bot manage sheet model picker narrow": {
		capture: "viewport",
		rootClasses: ["sh-mobile"],
		async render(root) {
			await mount(phoneScene(header), root);
			await sleep(200);
			await openManageSheet("identity");
			document.querySelector<HTMLButtonElement>("[data-bot-manage-catalog='model']")?.click();
			await sleep(250);
			return undefined;
		},
		measure() {
			const page = document.querySelector<HTMLElement>("[data-bot-manage-page='model']");
			const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-bot-picker='model']"));
			const long = rows[2];
			const label = long?.querySelector<HTMLElement>(".bm-permission-label");
			return {
				elements: {
					page: readElement(page),
					long: readElement(label),
				},
				// A catalog name longer than the row must wrap inside it, not push
				// the row wider than the card.
				overflowsCard:
					long && page ? long.getBoundingClientRect().right > page.getBoundingClientRect().right + 1 : null,
				labelWiderThanRow:
					label && long ? label.getBoundingClientRect().width > long.getBoundingClientRect().width : null,
			};
		},
		expect: {
			overflowsCard: false,
			labelWiderThanRow: false,
		},
	},
	"bot manage sheet routines": {
		capture: "viewport",
		rootClasses: ["sh-mobile"],
		async render(root) {
			await mount(phoneScene(header), root);
			await sleep(200);
			await openManageSheet("identity");
			document.querySelector<HTMLButtonElement>("[data-bot-manage-routines]")?.click();
			await sleep(250);
			return undefined;
		},
		measure() {
			const row = document.querySelector<HTMLElement>("[data-routine-id='r1']");
			return {
				elements: {
					row: readElement(row),
					run: readElement(document.querySelector("[data-routine-action='run']")),
					toggle: readElement(document.querySelector("[data-routine-action='toggle']")),
				},
				// The two controls are the only targets on the row; both must be
				// touch-sized rather than icon-sized.
				runIsTouch: (() => {
					const node = document.querySelector<HTMLElement>("[data-routine-action='run']");
					if (!node) return null;
					const box = node.getBoundingClientRect();
					return box.width >= 44 && box.height >= 44;
				})(),
			};
		},
		expect: {
			row: { display: "flex", "box.h": { min: 52 } },
			run: { display: "flex", "box.h": { min: 44 }, "box.w": { min: 44 } },
			toggle: { "box.h": { min: 44 } },
			runIsTouch: true,
		},
	},
	"bot manage pane paged": {
		capture: ".gui-bot-manage",
		async render(root) {
			await mount(
				<div
					style={{ width: 390, height: 844, background: "var(--color-background)", padding: 12 } as CSSProperties}
				>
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
					persona: readElement(body.querySelector("[data-bot-manage-about]")),
				},
				hasPersona: body.querySelector("[data-bot-manage-about]") !== null,
				hasManageLabel: (pane?.textContent ?? "").includes("Manage"),
				dumpsFilesOnHome: (pane?.textContent ?? "").includes("MEMORY.md"),
			};
		},
		expect: {
			memory: { display: "flex", "box.w": { min: 280 } },
			persona: { "box.w": { min: 280 } },
			hasPersona: true,
			hasManageLabel: false,
			dumpsFilesOnHome: false,
		},
	},
} satisfies Record<string, GuiScenario>;
