import { t } from "@musepi/client-core";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { InstanceButton } from "@musepi/client-ui-connection/src/client/InstanceButton";
import { GuiHeader } from "@musepi/client-ui-layout/src/client/GuiHeader";
import type { SessionTabRow } from "@musepi/client-ui-sidebar/src/client/SessionTabsStrip";
/**
 * #W438 top-bar audit: session chrome only on the Sessions destination,
 * bot-lane switcher removed, command capsule beside the leading cluster,
 * tab width + bot face alignment, and the fixed cluster/spacer geometry.
 *
 * The stage is position:fixed inset:0 so the window-anchored `.gui-header-menu`
 * (position:fixed left:16) lands at the same coordinates as the app shell.
 */
import type { ComponentType, CSSProperties, ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

// `pageDestination` is added by this branch; casting keeps the same probe
// runnable against the pre-change main (the extra prop is ignored there).
const Header = GuiHeader as unknown as ComponentType<Record<string, unknown>>;

const rpc = {
	request: async (method: string) => {
		if (method === "system.meta") return { version: "1.2.3", musepiVersion: "1.2.3" };
		if (method === "remote.hosts") return { hosts: [], sshfs: true };
		if (method === "git.status") return { branch: "main" };
		return {};
	},
	addEventListener: () => () => {},
} as never;

const hosts = [{ id: "local", label: "本地", url: "ws://127.0.0.1:9400" }];

const instance = (
	<InstanceButton
		rpc={rpc}
		connected
		daemonUrl="ws://127.0.0.1:9400"
		hosts={hosts}
		onSwitchHost={() => {}}
		onRemoveHost={() => {}}
		onReconnect={() => {}}
		onOpenManager={() => {}}
		onOpenDisclaimer={() => {}}
	/>
);

const store = new GuiSessionStore("session-w438", { entries: [], cursor: 0 }, "C:/Projects/MusePi Projects");

const plainRow = (id: string, label: string): SessionTabRow => ({ id, label, working: false, unread: false });

function botRow(id: string, label: string, tint: string, preset: string): SessionTabRow {
	return {
		id,
		label,
		working: false,
		unread: false,
		bot: {
			tint,
			face: <AgentAvatar size={16} preset={preset} seed={id} tint={tint} />,
		},
	};
}

const BOT_ROWS = [
	botRow("s-whale", "鲸娘", "#4c8dff", "pet"),
	botRow("s-poet", "砥柱", "#e0688a", "orbs"),
	botRow("s-fox", "阿狐", "#57b56a", "aora"),
];

function stage({
	destination,
	tabs = [],
	botLane = false,
	sideCollapsed = false,
	botIdentity,
	pageCard = false,
}: {
	destination?: "sessions" | "board" | "settings" | "bot";
	tabs?: SessionTabRow[];
	botLane?: boolean;
	sideCollapsed?: boolean;
	botIdentity?: ReactNode;
	pageCard?: boolean;
}): ReactNode {
	const sideWidth = sideCollapsed ? 52 : 308;
	const pageDestination = destination === "board";
	const settingsActive = destination === "settings";
	return (
		<div
			className="gui-main"
			style={
				{
					position: "fixed",
					inset: 0,
					width: "auto",
					height: "auto",
					"--gui-side-w": "256px",
				} as CSSProperties
			}
		>
			<div
				className="w438-side-placeholder"
				style={{
					width: sideWidth,
					flexShrink: 0,
					boxSizing: "border-box",
					padding: sideCollapsed ? 14 : 18,
					color: "var(--color-text-muted)",
					fontSize: 12,
				}}
			>
				<div
					style={{
						height: "calc(100% - 64px)",
						marginTop: 56,
						borderRadius: 16,
						border: "1px solid var(--glass-hairline)",
						background: "var(--glass-card-bg)",
						padding: 16,
					}}
				>
					{sideCollapsed ? "rail" : "会话侧栏"}
				</div>
			</div>
			<div className="gui-chat-col" style={{ minWidth: 0, flex: 1 }}>
				<Header
					store={store}
					rpc={rpc}
					sideCollapsed={sideCollapsed}
					panelAvailable={!pageDestination}
					settingsActive={settingsActive}
					botLane={botLane}
					botIdentity={botIdentity}
					pageDestination={pageDestination}
					onNewSession={() => {}}
					onOpenSettings={() => {}}
					onToggleSidebar={() => {}}
					onToggleRightPanel={() => {}}
					onToggleFocusMode={() => {}}
					onOpenShortcuts={() => {}}
					onOpenSearch={() => {}}
					onGoBack={() => {}}
					onGoForward={() => {}}
					canGoBack={false}
					canGoForward={false}
					terminalOpen={false}
					onToggleTerminal={() => {}}
					project={null}
					onAddProject={() => {}}
					sessions={[{ id: "s-old", label: "早前的会话", timestamp: 1 }]}
					onSelectSession={() => {}}
					onRenameSession={() => {}}
					sessionLabel={undefined}
					onOpenCollab={() => {}}
					onDeleteSession={async () => true}
					tabs={tabs}
					previewTabId={null}
					onSelectTab={() => {}}
					onKeepOpenTab={() => {}}
					onCloseTab={() => {}}
					onCloseOtherTabs={() => {}}
					onArchiveTab={() => {}}
					onExportSession={async () => true}
					onOpenMiniChat={() => {}}
					onReorderTabs={() => {}}
					instanceControl={instance}
				/>
				<div
					className={pageCard ? "gui-page-card" : "gui-chat-surface"}
					style={{ flex: 1, minHeight: 0, margin: 8, padding: 16 }}
				>
					{pageCard ? (
						<div className="gui-workspace-header">
							<span className="gui-workspace-header-title">MusePi Projects</span>
							<span className="w438-page-note">看板页面内容</span>
						</div>
					) : (
						<div className="w438-chat-placeholder" style={{ color: "var(--color-text-muted)", fontSize: 12 }}>
							会话表面
						</div>
					)}
				</div>
			</div>
		</div>
	);
}

function clusters(body: ParentNode) {
	const q = (selector: string) => body.querySelector<HTMLElement>(selector);
	const menuCluster = q(".gui-header-menu");
	const command = q('[data-header-trigger="command"]');
	const instancePill = q('[data-header-trigger="instance"]');
	const title = q(".gui-header-title");
	const titleBtn = q(".gui-header-title-btn");
	const switcher = q('[data-header-trigger="switcher"]');
	const tabs = q(".gui-session-tabs");
	const tabStrip = q(".gui-session-tabs-scroll");
	const titleMenu = q('[data-header-trigger="titleMenu"]');
	const rightCluster = q(".ml-auto");
	const spacer = q(".gui-header-spacer");
	const cmdRect = command?.getBoundingClientRect();
	const pillRect = instancePill?.getBoundingClientRect();
	const menuRect = menuCluster?.getBoundingClientRect();
	const titleRect = title?.getBoundingClientRect();
	const tabsRect = tabs?.getBoundingClientRect();
	const centerLeft = Math.min(titleRect?.left ?? Infinity, tabsRect?.left ?? Infinity);
	const overlapsCenter = menuRect && Number.isFinite(centerLeft) ? menuRect.right > centerLeft + 0.5 : false;
	const spacing = menuRect && Number.isFinite(centerLeft) ? Math.round(centerLeft - menuRect.right) : null;
	return {
		commandInLeadingCluster: menuCluster?.contains(command ?? null) ?? false,
		commandIndexAfterInstance: Boolean(
			command && instancePill && command.compareDocumentPosition(instancePill) & Node.DOCUMENT_POSITION_PRECEDING,
		),
		commandBeforeTitle: Boolean(cmdRect && titleRect && cmdRect.right <= titleRect.left),
		commandBeforeTabs: Boolean(cmdRect && tabsRect && cmdRect.right <= tabsRect.left),
		commandInRightCluster: Boolean(rightCluster?.contains(command ?? null)),
		commandTxt: command?.textContent?.trim() ?? "",
		commandKey: q(".gui-header-command-key")?.textContent?.trim() ?? "",
		commandRect: cmdRect
			? {
					x: Math.round(cmdRect.x),
					y: Math.round(cmdRect.y),
					w: Math.round(cmdRect.width),
					h: Math.round(cmdRect.height),
				}
			: null,
		instanceRect: pillRect ? { x: Math.round(pillRect.x), w: Math.round(pillRect.width) } : null,
		clusterRect: menuRect
			? { x: Math.round(menuRect.x), w: Math.round(menuRect.width), right: Math.round(menuRect.right) }
			: null,
		spacerWidth: spacer ? Math.round(spacer.getBoundingClientRect().width) : null,
		clusterOverlapsCenter: overlapsCenter,
		clusterCenterGap: spacing,
		switcherCount: body.querySelectorAll('[data-header-trigger="switcher"]').length,
		titleButtonCount: body.querySelectorAll(".gui-header-title-btn").length,
		tabStripCount: body.querySelectorAll(".gui-session-tabs").length,
		tabCount: body.querySelectorAll(".gui-session-tab").length,
		titleMenuCount: body.querySelectorAll('[data-header-trigger="titleMenu"]').length,
		headerTitleText: title?.textContent?.trim() ?? "",
		titleSwitcherAria: titleBtn?.getAttribute("aria-label") ?? null,
		recentAria: t("general.recentSessions"),
	};
}

function botGeometry(body: ParentNode) {
	return [...body.querySelectorAll<HTMLElement>(".gui-session-tab-slot")].map(slot => {
		const tab = slot.querySelector<HTMLElement>(".gui-session-tab");
		const face = slot.querySelector<HTMLElement>(".gui-session-tab-face");
		const avatar = slot.querySelector<HTMLElement>(".gui-agent-avatar");
		const art = avatar?.firstElementChild as HTMLElement | null;
		const label = slot.querySelector<HTMLElement>(".gui-session-tab-label");
		const f = face?.getBoundingClientRect();
		const a = avatar?.getBoundingClientRect();
		const r = art?.getBoundingClientRect();
		const l = label?.getBoundingClientRect();
		const center = (box?: DOMRect) => (box ? box.top + box.height / 2 : null);
		return {
			text: label?.textContent ?? "",
			slotWidth: Math.round(slot.getBoundingClientRect().width),
			isBot: tab?.hasAttribute("data-bot-tab") ?? false,
			faceCenter: center(f),
			avatarCenter: center(a),
			artCenter: center(r),
			labelCenter: center(l),
			faceVsLabel: f && l ? +(center(f)! - center(l)!).toFixed(1) : null,
			avatarVsLabel: a && l ? +(center(a)! - center(l)!).toFixed(1) : null,
			artVsLabel: r && l ? +(center(r)! - center(l)!).toFixed(1) : null,
			artTag: art?.tagName ?? null,
			artClass: art?.className ?? null,
			labelFont: label ? getComputedStyle(label).font : null,
			labelLineHeight: label ? getComputedStyle(label).lineHeight : null,
			avatarDisplay: avatar ? getComputedStyle(avatar).display : null,
			avatarLineHeight: avatar ? getComputedStyle(avatar).lineHeight : null,
		};
	});
}

function stageMetrics(body: ParentNode) {
	const bots = botGeometry(body);
	const botTabs = bots.filter(bot => bot.isBot);
	const plainTabs = bots.filter(bot => !bot.isBot);
	const faceOffsets = botTabs.map(bot => bot.artVsLabel).filter((value): value is number => value !== null);
	const identity = body.querySelector<HTMLElement>(".gui-header-bot-id");
	const identityAvatar = identity?.querySelector<HTMLElement>(".gui-agent-avatar");
	const identityArt = identityAvatar?.firstElementChild as HTMLElement | null;
	const identityName = identity?.querySelector<HTMLElement>("span:last-child");
	const idArtBox = identityArt?.getBoundingClientRect();
	const idNameBox = identityName?.getBoundingClientRect();
	const idOffset =
		idArtBox && idNameBox
			? +(idArtBox.top + idArtBox.height / 2 - (idNameBox.top + idNameBox.height / 2)).toFixed(1)
			: null;
	return {
		elements: {
			command: readElement(body.querySelector<HTMLElement>('[data-header-trigger="command"]')),
			pill: readElement(body.querySelector<HTMLElement>('[data-header-trigger="instance"]')),
			firstTabFace: readElement(body.querySelector<HTMLElement>(".gui-session-tab-face")),
			firstTabLabel: readElement(body.querySelector<HTMLElement>(".gui-session-tab-label")),
			firstTab: readElement(body.querySelector<HTMLElement>(".gui-session-tab")),
		},
		...clusters(body),
		bots,
		plainTabWidth: plainTabs[0]?.slotWidth ?? -1,
		botSlotWidth: botTabs[0]?.slotWidth ?? -1,
		botTabsEqualWidth: new Set(botTabs.map(bot => bot.slotWidth)).size <= 1,
		botFacesAligned: faceOffsets.length > 0 && faceOffsets.every(offset => Math.abs(offset) <= 1),
		botFaceOffsets: faceOffsets,
		botIdentityFaceOffset: idOffset,
		botIdentityAligned: idOffset !== null && Math.abs(idOffset) <= 1,
	};
}

const botIdentity = (
	<span className="gui-header-bot-id">
		<AgentAvatar size={18} preset="pet" seed="whale" tint="#4c8dff" />
		<span>鲸娘</span>
	</span>
);

export default {
	"sessions header": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(
				stage({
					destination: "sessions",
					tabs: [plainRow("s-a", "重构模型选择器"), plainRow("s-b", "发布说明")],
				}),
				root,
			);
			await sleep(500);
		},
		measure: stageMetrics,
		expect: {
			switcherCount: 1,
			tabCount: 2,
			plainTabWidth: 176,
			commandInLeadingCluster: true,
			commandBeforeTabs: true,
			commandInRightCluster: false,
			clusterOverlapsCenter: false,
		},
	},
	"sessions header no tabs": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(stage({ destination: "sessions", tabs: [] }), root);
			await sleep(500);
		},
		measure: stageMetrics,
		expect: {
			switcherCount: 1,
			titleButtonCount: 1,
			commandInLeadingCluster: true,
			commandBeforeTitle: true,
			clusterOverlapsCenter: false,
		},
	},
	"bot header tabs": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(stage({ destination: "bot", botLane: true, tabs: BOT_ROWS }), root);
			await sleep(500);
		},
		measure: stageMetrics,
		expect: {
			switcherCount: 0,
			tabCount: 3,
			botSlotWidth: 140,
			botTabsEqualWidth: true,
			botFacesAligned: true,
			commandInLeadingCluster: true,
			clusterOverlapsCenter: false,
		},
	},
	"bot header minimal": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(stage({ destination: "bot", botLane: true, tabs: [], botIdentity }), root);
			await sleep(500);
		},
		measure: stageMetrics,
		expect: {
			switcherCount: 0,
			tabStripCount: 0,
			commandInLeadingCluster: true,
			headerTitleText: "鲸娘",
			botIdentityAligned: true,
		},
	},
	"board destination": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(
				stage({
					destination: "board",
					tabs: [plainRow("s-a", "重构模型选择器")],
					pageCard: true,
				}),
				root,
			);
			await sleep(500);
		},
		measure(body: ParentNode) {
			return {
				...stageMetrics(body),
				pageTitleText: body.querySelector(".gui-workspace-header-title")?.textContent?.trim() ?? "",
			};
		},
		expect: {
			switcherCount: 0,
			titleButtonCount: 0,
			tabStripCount: 0,
			titleMenuCount: 0,
			headerTitleText: "",
			commandInLeadingCluster: true,
			pageTitleText: "MusePi Projects",
		},
	},
	"settings destination": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(stage({ destination: "settings", tabs: [] }), root);
			await sleep(500);
		},
		measure: stageMetrics,
		expect: {
			switcherCount: 0,
			titleButtonCount: 0,
			commandInLeadingCluster: true,
		},
	},
	"collapsed sessions header": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(
				stage({
					destination: "sessions",
					sideCollapsed: true,
					tabs: [plainRow("s-a", "重构模型选择器"), plainRow("s-b", "发布说明")],
				}),
				root,
			);
			await sleep(500);
		},
		measure: stageMetrics,
		expect: {
			switcherCount: 1,
			commandInLeadingCluster: true,
			clusterOverlapsCenter: false,
		},
	},
} satisfies Record<string, GuiScenario>;
