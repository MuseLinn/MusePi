/**
 * Bot-mode topbar + bot list cards (#W341): GuiHeader in botLane mode
 * (minimal identity title without tabs; bot-only tab strip with the
 * title menu gated to read-only exports), the workbench form unchanged,
 * and the bot lane panel's solid rounded tile/row cards.
 */
import type { RpcClient } from "@musepi/client-core";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { GuiHeader } from "@musepi/client-ui-layout/src/client/GuiHeader";
import type { SessionTabRow } from "@musepi/client-ui-sidebar/src/client/SessionTabsStrip";
import { OnboardingOverlay } from "@musepi/client-ui-composer/src/composer/OnboardingOverlay";
import BotPanel from "../../src/plugins/bot-lane/panel";
import type { GuiScenario } from "../gui-probe-helpers";
import { clickText, countAll, mount, sleep } from "../gui-probe-helpers";

const rpc = {
	request: async (method: string) => {
		if (method === "bot.list") {
			return [
				{ id: "whale", name: "鲸娘", main: true, pinned: true, color: "#4c8dff" },
				{ id: "poet", name: "砥柱", pinned: true, color: "#e0688a" },
				{ id: "fox", name: "阿狐" },
			];
		}
		if (method === "group.list") return [];
		return {};
	},
	addEventListener: () => () => {},
} as unknown as RpcClient;

function botRow(id: string, label: string, tint: string): SessionTabRow {
	return {
		id,
		label,
		working: false,
		unread: false,
		bot: {
			tint,
			face: <AgentAvatar size={16} preset="orb" seed={id} tint={tint} />,
		},
	};
}

function header(props: {
	botLane?: boolean;
	botIdentity?: React.ReactNode;
	tabs?: SessionTabRow[];
}) {
	return (
		<GuiHeader
			store={null}
			rpc={rpc}
			sideCollapsed={false}
			botLane={props.botLane ?? false}
			botIdentity={props.botIdentity}
			onNewSession={() => {}}
			onOpenSettings={() => {}}
			onOpenSearch={() => {}}
			onGoBack={() => {}}
			onGoForward={() => {}}
			terminalOpen={false}
			onToggleTerminal={() => {}}
			project={null}
			onAddProject={() => {}}
			sessions={[]}
			onSelectSession={() => {}}
			onRenameSession={() => {}}
			onOpenCollab={() => {}}
			onDeleteSession={async () => true}
			tabs={props.tabs}
			onSelectTab={() => {}}
			onKeepOpenTab={() => {}}
			onCloseTab={() => {}}
			onCloseOtherTabs={() => {}}
			onArchiveTab={() => {}}
			onExportSession={async () => true}
			onOpenMiniChat={() => {}}
			onReorderTabs={() => {}}
		/>
	);
}

const botIdentityNode = (
	<span className="gui-header-bot-id">
		<AgentAvatar size={18} preset="orb" seed="whale" tint="#4c8dff" />
		<span>鲸娘</span>
	</span>
);

export default {
	"bot-topbar-minimal": {
		capture: ".gui-header",
		async render(root) {
			await mount(<div style={{ width: 900 }}>{header({ botLane: true, botIdentity: botIdentityNode })}</div>, root);
			await sleep(300);
			return undefined;
		},
		async measure(body) {
			return {
				botTitle: countAll(body, ".gui-header-bot-title"),
				switchers: countAll(body, '[data-header-trigger="switcher"]'),
				titleMenus: countAll(body, '[data-header-trigger="titleMenu"]'),
				subrows: countAll(body, ".gui-header-subrow"),
			};
		},
		expect: {
			botTitle: 1,
			switchers: 0,
			titleMenus: 0,
			subrows: 0,
		},
	},
	"bot-topbar-tabs-menu": {
		capture: "viewport",
		async render(root) {
			await mount(
				<div style={{ width: 900 }}>
					{header({
						botLane: true,
						tabs: [botRow("s-whale", "鲸娘", "#4c8dff"), botRow("s-poet", "砥柱", "#e0688a")],
					})}
				</div>,
				root,
			);
			await sleep(300);
			// Open the first tab's context menu: bot-lane gating must keep
			// delete/worktree/rename out (mutation: ungating turns this red).
			root.querySelector<HTMLElement>(".gui-session-tab-ctl")?.click();
			await sleep(400);
			return undefined;
		},
		async measure(body) {
			const tabs = [...body.querySelectorAll<HTMLElement>("[data-bot-tab]")];
			const first = tabs[0] ? getComputedStyle(tabs[0]).getPropertyValue("--tab-tint").trim() : "";
			const menuText = body.querySelector(".gui-context-menu")?.textContent ?? "";
			return {
				botTabs: tabs.length,
				faces: countAll(body, ".gui-session-tab-face"),
				firstTintVar: first,
				menuHasDelete: menuText.includes("删除会话") ? 1 : 0,
				menuHasWorktree: menuText.includes("移至新工作树") ? 1 : 0,
				menuHasExport: menuText.includes("导出") ? 1 : 0,
			};
		},
		expect: {
			botTabs: 2,
			faces: 2,
			firstTintVar: "#4c8dff",
			menuHasDelete: 0,
			menuHasWorktree: 0,
			menuHasExport: 1,
		},
	},
	"workbench-topbar-unchanged": {
		capture: ".gui-header",
		async render(root) {
			await mount(
				<div style={{ width: 900 }}>
					{header({ tabs: [{ id: "s1", label: "Demo session", working: false, unread: false }] })}
				</div>,
				root,
			);
			await sleep(300);
			root.querySelector<HTMLElement>(".gui-session-tab-ctl")?.click();
			await sleep(400);
			return undefined;
		},
		async measure(body) {
			const menuText = body.querySelector(".gui-context-menu")?.textContent ?? "";
			return {
				botTabs: countAll(body, "[data-bot-tab]"),
				plainTabs: countAll(body, ".gui-session-tab:not([data-bot-tab])"),
				menuHasDelete: menuText.includes("删除会话") ? 1 : 0,
			};
		},
		expect: {
			botTabs: 0,
			plainTabs: 1,
			menuHasDelete: 1,
		},
	},
	"bot-onboarding-tabs-copy": {
		capture: "viewport",
		async render(root) {
			localStorage.setItem("musepi-gui-onboarding-done", "1");
			await mount(
				<div style={{ width: 900, height: 640 }}>
					<OnboardingOverlay rpc={rpc} />
				</div>,
				root,
			);
			await sleep(400);
			window.dispatchEvent(new CustomEvent("musepi-open-onboarding", { detail: { step: 2 } }));
			await sleep(600);
			return undefined;
		},
		async measure(body) {
			const text = body.querySelector(".gui-obo-card")?.textContent ?? body.textContent ?? "";
			return {
				hasBotModeCopy: text.includes("Bot 模式") ? 1 : 0,
				hasSwitch: countAll(body, "button[role='switch']"),
			};
		},
		expect: {
			hasBotModeCopy: 1,
		},
	},
	"bot-list-solid-cards": {
		capture: "viewport",
		async render(root) {
			await mount(
				<div style={{ width: 300, height: 640, position: "relative" }}>
					<BotPanel rpc={rpc} />
				</div>,
				root,
			);
			await sleep(700);
			return undefined;
		},
		async measure(body) {
			const tile = body.querySelector<HTMLElement>(".gui-bot-tile");
			const row = body.querySelector<HTMLElement>(".gui-bot-row");
			return {
				tiles: countAll(body, ".gui-bot-tile"),
				tileBg: tile ? getComputedStyle(tile).backgroundColor : "",
				tileRadius: tile ? getComputedStyle(tile).borderTopLeftRadius : "",
				rows: countAll(body, ".gui-bot-row"),
				rowBg: row ? getComputedStyle(row).backgroundColor : "",
			};
		},
		expect: {
			tiles: { min: 1 },
			rows: { min: 1 },
		},
	},
} satisfies Record<string, GuiScenario>;
