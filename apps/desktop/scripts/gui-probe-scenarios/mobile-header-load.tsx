import { HeaderBar } from "@musepi/client-core/src/components/shell/HeaderBar";
import type { SessionClient } from "@musepi/client-core/src/lib/client";
import type { WorkspaceSessionInfo } from "@musepi/pi-wire";
/**
 * The phone's chat header under load: title plus the action buttons a bot
 * conversation can have at once.
 *
 * The failure this measures is the one this shell has already had once — the
 * title squeezing to "r... ~__ Claude Haiku 4.5 medium 27%" — and it comes back
 * every time a button is added, because each one is cheap on its own. A bot
 * conversation is the worst case: new session, find, bot manage, and (when the
 * daemon offers a native sheet) the sessions button.
 *
 * The assertion is not "the buttons fit". It is that the TITLE keeps a readable
 * width, and that no control is pushed out of the header band.
 */
import type { ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

const bot = { id: "hagen", name: "Hagen", color: "#4f7cff" };

type LaneCase = {
	id: string;
	title: string;
	kind: WorkspaceSessionInfo["kind"];
	owner: WorkspaceSessionInfo["owner"];
	ownerName?: string;
};

const LANES: Record<string, LaneCase> = {
	workbench: {
		id: "s-work",
		title: "每周简报与发布检查长标题压测",
		kind: "coding",
		owner: { kind: "project", id: "/tmp/work" },
	},
	bot: {
		id: "s-hagen",
		title: "每周简报与发布检查",
		kind: "bot",
		owner: { kind: "bot", id: "hagen" },
		ownerName: "Hagen",
	},
	group: {
		id: "s-group",
		title: "Audit Room",
		kind: "group",
		owner: { kind: "group", id: "audit-room" },
		ownerName: "Audit Room",
	},
	dm: {
		id: "s-dm",
		title: "Scribe ↔ Verifier",
		kind: "group",
		owner: { kind: "group", id: "dm-scribe-verifier" },
		ownerName: "Scribe ↔ Verifier",
	},
};

function makeSessions(lane: LaneCase): WorkspaceSessionInfo[] {
	return [
		{
			id: lane.id,
			title: lane.title,
			cwd: "/tmp/hagen",
			messageCount: 12,
			working: false,
			paused: false,
			live: true,
			kind: lane.kind,
			owner: lane.owner,
			...(lane.ownerName ? { ownerName: lane.ownerName } : {}),
			...(lane.id === "s-dm" ? { dm: true } : {}),
			updatedAt: Date.now(),
		},
	];
}

function makeSnapshot(lane: LaneCase, sessions: WorkspaceSessionInfo[]) {
	return {
		phase: "live",
		endedReason: null,
		header: {
			type: "session",
			id: lane.id,
			timestamp: new Date().toISOString(),
			cwd: "/tmp/hagen",
			title: lane.title,
		},
		entries: [],
		state: {
			isStreaming: false,
			queuedMessageCount: 0,
			cwd: "/tmp/hagen",
			participants: [],
			sessionName: lane.title,
			contextUsage: { tokens: 12000, contextWindow: 128000, percent: 9 },
		},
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
		focusedSessionId: lane.id,
		uiRequest: null,
		uiRequestPending: false,
		approvalRequest: null,
	};
}

function makeClient(lane: LaneCase, sessions: WorkspaceSessionInfo[]): SessionClient {
	const snapshot = makeSnapshot(lane, sessions);
	return {
		subscribe: () => () => {},
		getSnapshot: () => snapshot,
		rpc: async (method: string) => {
			if (method === "bot.list") return [bot];
			if (method === "group.list") return [];
			return {};
		},
		onDaemonEvent: () => () => {},
		workspace: sessions,
		focusedSessionId: lane.id,
	} as unknown as SessionClient;
}

function header(lane: LaneCase, props: { findOpen: boolean }): ReactNode {
	const sessions = makeSessions(lane);
	const client = makeClient(lane, sessions);
	return (
		<HeaderBar
			client={client}
			railOpen={false}
			onToggleRail={() => {}}
			onLeave={() => {}}
			onBack={() => {}}
			activePanel={null}
			onSelectPanel={() => {}}
			currentLink="musepi://guest"
			onSwitchTo={() => {}}
			sessions={sessions}
			focusedSessionId={lane.id}
			onSelectSession={() => {}}
			onNewSession={() => {}}
			findOpen={props.findOpen}
			onToggleFind={() => {}}
		/>
	);
}

async function renderHeader(root: HTMLElement, lane: LaneCase, findOpen: boolean): Promise<void> {
	await mount(
		(
			<div
				className="sh-app"
				data-surface="mobile"
				style={{ width: "100%", height: 200, display: "flex", flexDirection: "column", background: "var(--bg)" }}
			>
				{header(lane, { findOpen })}
			</div>
		) as never,
		root,
	);
	await sleep(250);
}

function headerMeasure() {
	const head = document.querySelector<HTMLElement>(".sh-header");
	const island = document.querySelector<HTMLElement>(".gui-agent-island");
	const name = document.querySelector<HTMLElement>(".gui-agent-island-name");
	const switchBtn = document.querySelector<HTMLElement>(".gui-agent-island-switch");
	const capsule = document.querySelector<HTMLElement>(".sh-header-capsule");
	const capsuleBtns = [...document.querySelectorAll<HTMLElement>(".sh-header-capsule .sh-btn-icon")];
	const allBtns = [...document.querySelectorAll<HTMLElement>(".sh-header button")].filter(b => b.offsetParent);
	const boxOf = (el: HTMLElement | null) => {
		if (!el) return null;
		const r = el.getBoundingClientRect();
		return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
	};
	const headBox = head?.getBoundingClientRect();
	const islandCs = island ? getComputedStyle(island) : null;
	const capsuleCs = capsule ? getComputedStyle(capsule) : null;
	const nameCs = name ? getComputedStyle(name) : null;
	return {
		elements: { head: readElement(head), island: readElement(island), name: readElement(name) },
		headBox: boxOf(head),
		islandBox: boxOf(island),
		capsuleBox: boxOf(capsule),
		nameBox: boxOf(name),
		switchBox: boxOf(switchBtn),
		capsuleButtons: capsuleBtns.length,
		headerButtonLabels: allBtns.map(b => b.getAttribute("aria-label") || b.title || (b.textContent || "").trim()),
		allInside:
			headBox === undefined ? null : allBtns.every(b => b.getBoundingClientRect().right <= headBox.right + 1),
		all44: allBtns.every(b => {
			const r = b.getBoundingClientRect();
			return r.height >= 40;
		}),
		islandHeight: island ? Math.round(island.getBoundingClientRect().height) : 0,
		capsuleHeight: capsule ? Math.round(capsule.getBoundingClientRect().height) : 0,
		islandBg: islandCs?.backgroundColor ?? "",
		capsuleBg: capsuleCs?.backgroundColor ?? "",
		sameBg: Boolean(islandCs && capsuleCs && islandCs.backgroundColor === capsuleCs.backgroundColor),
		nameVisible: Boolean(name && name.getBoundingClientRect().width > 40 && nameCs?.display !== "none"),
		tooltipVisible: (() => {
			const tip = document.querySelector<HTMLElement>(".gui-tooltip");
			return Boolean(tip && getComputedStyle(tip).opacity !== "0" && tip.getBoundingClientRect().width > 0);
		})(),
	};
}

function laneScenario(lane: LaneCase) {
	return {
		capture: "viewport",
		rootClasses: ["sh-mobile", "sh-has-tabbar"],
		async render(root: HTMLElement) {
			await renderHeader(root, lane, false);
		},
		async measure() {
			return headerMeasure();
		},
		expect: {
			capsuleButtons: 2,
			islandHeight: 44,
			capsuleHeight: 44,
			sameBg: true,
			nameVisible: true,
			allInside: true,
			all44: true,
			tooltipVisible: false,
		} as GuiScenario["expect"],
	};
}

export default {
	"mobile-header-workbench": laneScenario(LANES.workbench),
	"mobile-header-bot": laneScenario(LANES.bot),
	"mobile-header-group": laneScenario(LANES.group),
	"mobile-header-dm": laneScenario(LANES.dm),
	"mobile-header-more-menu": {
		// The overflow menu itself: rows are 44px targets, anchored under
		// the button that opened it.
		capture: ".sh-app",
		rootClasses: ["sh-mobile", "sh-has-tabbar"],
		async render(root: HTMLElement) {
			await renderHeader(root, LANES.bot, false);
			const trigger = document.querySelector<HTMLElement>("[data-header-more]");
			trigger?.click();
			await sleep(200);
		},
		async measure() {
			const pop = document.querySelector<HTMLElement>(".sh-header-more-pop");
			const rows = [...document.querySelectorAll<HTMLElement>(".sh-more-row")];
			return {
				elements: { pop: readElement(pop), firstRow: readElement(rows[0] ?? null) },
				rowCount: rows.length,
				rowsAreTouchTargets: rows.every(row => row.getBoundingClientRect().height >= 44),
				// The menu carries the actions the header no longer shows.
				hasNewSession: document.querySelector("[data-header-more-new]") !== null,
				hasBotManage: document.querySelector("[data-header-more-bot]") !== null,
				hasSettings: document.querySelector("[data-header-more-settings]") !== null,
			};
		},
		expect: {
			rowCount: 4,
			rowsAreTouchTargets: true,
			hasNewSession: true,
			hasBotManage: true,
			hasSettings: true,
		},
	},
} satisfies Record<string, GuiScenario>;
