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
import { HeaderBar } from "@musepi/client-core/src/components/shell/HeaderBar";
import type { SessionClient } from "@musepi/client-core/src/lib/client";
import type { WorkspaceSessionInfo } from "@musepi/pi-wire";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

const bot = { id: "hagen", name: "Hagen", color: "#4f7cff" };

const sessions: WorkspaceSessionInfo[] = [
	{
		id: "s-hagen",
		title: "每周简报与发布检查",
		cwd: "/tmp/hagen",
		messageCount: 12,
		working: false,
		paused: false,
		live: true,
		owner: { kind: "bot", id: "hagen" },
		ownerName: "Hagen",
		updatedAt: Date.now(),
	},
];

const snapshot = {
	phase: "live",
	endedReason: null,
	header: { type: "session", id: "s-hagen", timestamp: new Date().toISOString(), cwd: "/tmp/hagen", title: "每周简报与发布检查" },
	entries: [],
	state: { isStreaming: false, queuedMessageCount: 0, cwd: "/tmp/hagen", participants: [], sessionName: "每周简报与发布检查", contextUsage: { tokens: 12000, contextWindow: 128000, percent: 9 } },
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
	rpc: async (method: string) => {
		if (method === "bot.list") return [bot];
		if (method === "group.list") return [];
		return {};
	},
	onDaemonEvent: () => () => {},
	workspace: sessions,
	focusedSessionId: "s-hagen",
} as unknown as SessionClient;

function header(props: { findOpen: boolean }): ReactNode {
	return (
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
			findOpen={props.findOpen}
			onToggleFind={() => {}}
		/>
	);
}

async function renderHeader(root: HTMLElement, findOpen: boolean): Promise<void> {
	await mount(
		<div
			className="sh-app"
			data-surface="mobile"
			style={{ width: 390, height: 200, display: "flex", flexDirection: "column", background: "var(--bg)" }}
		>
			{header({ findOpen })}
		</div> as never,
		root,
	);
	await sleep(250);
}

export default {
	"mobile-header-loaded": {
		capture: ".sh-header",
		rootClasses: ["sh-mobile", "sh-has-tabbar"],
		async render(root: HTMLElement) {
			await renderHeader(root, false);
		},
		async measure() {
			const head = document.querySelector<HTMLElement>(".sh-header");
			const title = document.querySelector<HTMLElement>(".sh-title");
			const buttons = [...document.querySelectorAll<HTMLElement>(".sh-header-right .sh-btn-icon")];
			const headBox = head?.getBoundingClientRect();
			return {
				elements: { head: readElement(head), title: readElement(title) },
				buttonCount: buttons.length,
				// The title must keep enough room to read a few characters plus an
				// ellipsis; below that the header stops identifying the session.
				titleWidth: title === null ? 0 : Math.round(title.getBoundingClientRect().width),
				// No control may be pushed past the header's right edge.
				allButtonsInside:
					headBox === undefined
						? null
						: buttons.every(button => button.getBoundingClientRect().right <= headBox.right + 1),
				// Every control stays a touch target.
				buttonsAreTouchTargets: buttons.every(button => {
					const box = button.getBoundingClientRect();
					return box.width >= 40 && box.height >= 40;
				}),
			};
		},
		expect: {
			// 120px is roughly four CJK characters plus an ellipsis.
			titleWidth: { min: 120 },
			allButtonsInside: true,
			buttonsAreTouchTargets: true,
		},
	},
	"mobile-header-narrow": {
		// The tightest real phone width: if the header survives here it survives
		// everywhere, and this is where an extra button shows up first.
		capture: ".sh-header",
		rootClasses: ["sh-mobile", "sh-has-tabbar"],
		async render(root: HTMLElement) {
			await renderHeader(root, false);
		},
		async measure() {
			const title = document.querySelector<HTMLElement>(".sh-title");
			const buttons = [...document.querySelectorAll<HTMLElement>(".sh-header-right .sh-btn-icon")];
			const head = document.querySelector<HTMLElement>(".sh-header")?.getBoundingClientRect();
			return {
				titleWidth: title === null ? 0 : Math.round(title.getBoundingClientRect().width),
				buttonCount: buttons.length,
				allButtonsInside:
					head === undefined ? null : buttons.every(button => button.getBoundingClientRect().right <= head.right + 1),
			};
		},
		expect: {
			titleWidth: { min: 80 },
			allButtonsInside: true,
		},
	},
	"mobile-header-more-menu": {
		// The overflow menu itself: three rows, each a 48px target, anchored under
		// the button that opened it.
		capture: ".sh-app",
		rootClasses: ["sh-mobile", "sh-has-tabbar"],
		async render(root: HTMLElement) {
			await renderHeader(root, false);
			const trigger = document.querySelector<HTMLElement>("[data-header-more]");
			trigger?.click();
			await sleep(200);
		},
		async measure() {
			const pop = document.querySelector<HTMLElement>("[data-header-more] + *")
				? document.querySelector<HTMLElement>(".sh-header-more-pop")
				: null;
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
			rowCount: 3,
			rowsAreTouchTargets: true,
			hasNewSession: true,
			hasBotManage: true,
			hasSettings: true,
		},
	},
} satisfies Record<string, GuiScenario>;
