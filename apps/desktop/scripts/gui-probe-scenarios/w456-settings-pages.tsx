import { t } from "@musepi/client-core";
import { GuiHeader } from "@musepi/client-ui-layout/src/client/GuiHeader";
/**
 * W456 settings pages: real SettingsView + resident GuiHeader + real tab pages.
 *
 * Proves the three contracts visually and numerically:
 *  - the shared top bar carries NO settings page title; the visible large h2
 *    (18px/600) sits at the top of the active tab's content;
 *  - 通用 (renamed from 常规) opens with the product banner (shared headphone
 *    orb BrandMark mark #W457, MusePi + version, GitHub Star button with a REAL
 *    count from the API stub, ask line), the update-channel Segmented
 *    (稳定版/测试版) writing `update.channel`, and the merged About rows
 *    (release notes / repo / report issue) without duplicate update/version rows;
 *  - switching tabs (总览、外观、模型与供应商) paints that tab's own title at
 *    the top while the nav's shared sliding thumb follows the active row.
 */
import { useEffect } from "react";
import type { ReactNode } from "react";
import { SettingsView } from "../../src/plugins/settings-shell/SettingsView";
import AppearanceSettingsPage from "../../src/plugins/ui-settings-appearance/page";
import GeneralSettingsPage from "../../src/plugins/ui-settings-general/page";
import ModelSettingsPage from "../../src/plugins/ui-settings-models/page";
import OverviewSettingsPage from "../../src/plugins/ui-settings-overview/page";
import type { GuiScenario } from "../gui-probe-helpers";
import { countAll, measure, mount, readElement, sleep } from "../gui-probe-helpers";

const powerSchema = [
	{
		key: "power.sleepPrevention",
		type: "enum",
		default: "prevent",
		ui: {
			group: "电源",
			label: "运行时防止休眠",
			description: "插电运行时阻止系统进入睡眠，后台任务继续推进。",
			options: [
				{ value: "prevent", label: "阻止休眠" },
				{ value: "allow", label: "允许休眠" },
			],
		},
	},
	{
		key: "power.preventLidSleep",
		type: "boolean",
		default: false,
		ui: {
			group: "电源",
			label: "合盖时保持运行",
			description: "外接电源时合盖不挂起，守护进程保持在线。",
		},
	},
];

/** Every plugin-owned settings section the real nav shows, so the frame keeps
 *  all groups populated. The four real pages are mounted from their actual
 *  components; the rest stay small placeholder pages (not captured here). */
const SECTION_PAGES: Array<{ id: string; label: string; icon: string; real?: boolean }> = [
	{ id: "overview", label: t("settings.overview"), icon: "eye", real: true },
	{ id: "general", label: t("settings.general2"), icon: "settings-3", real: true },
	{ id: "appearance", label: t("settings.appearance"), icon: "palette", real: true },
	{ id: "notifications", label: t("settings.notificationsSound"), icon: "notification-3" },
	{ id: "pet", label: t("settings.agentCompanion"), icon: "robot-2" },
	{ id: "session-memory", label: t("settings.sessionMemory"), icon: "brain" },
	{ id: "git", label: t("general.gitSettings"), icon: "git-branch" },
	{ id: "shortcuts", label: t("general.shortcuts"), icon: "command" },
	{ id: "model", label: t("settings.modelSettings"), icon: "ai-agent", real: true },
	{ id: "interaction", label: t("settings.interaction"), icon: "shuffle" },
	{ id: "voice", label: t("voice settings"), icon: "mic" },
	{ id: "context", label: t("settings.context"), icon: "stack" },
	{ id: "shell", label: t("settings.shell"), icon: "terminal-window" },
	{ id: "tools", label: t("settings.tools"), icon: "plug-2" },
	{ id: "media", label: t("settings.imageVideoGeneration"), icon: "image-download" },
	{ id: "files", label: t("general.filesLsp"), icon: "file-text" },
	{ id: "skills", label: t("tools.extensionsPlugins"), icon: "sparkling" },
	{ id: "subagents", label: t("settings.tasksSubagents"), icon: "user" },
	{ id: "bots", label: t("settings.botManagement"), icon: "robot" },
	{ id: "connectors", label: t("settings.connectors"), icon: "plug" },
	{ id: "secrets", label: t("settings.secrets"), icon: "key" },
	{ id: "commands", label: t("settings.commands"), icon: "terminal-box" },
	{ id: "hooks", label: t("settings.hooks"), icon: "node-tree" },
	{ id: "modes", label: t("settings.modesTitle"), icon: "stack" },
	{ id: "browser", label: t("settings.browser"), icon: "compass-3" },
	{ id: "indexes", label: t("settings.indexLibrary"), icon: "book" },
	{ id: "usage", label: t("settings.usageStatistics"), icon: "star" },
	{ id: "migration", label: t("settings.dataMigration"), icon: "download" },
];

function pageCode(id: string, real: boolean, label: string): string {
	if (!real) {
		return [
			"const React = window.MusePiReact;",
			`export default function ProbePlaceholder() {`,
			`  return React.createElement("p", { style: { color: "var(--color-text-muted)", fontSize: 12 } }, ${JSON.stringify(label)});`,
			"}",
		].join("\n");
	}
	return [
		"const React = window.MusePiReact;",
		"export default function ProbeSettingsPage(props) {",
		`  const Comp = window.__W456Pages[${JSON.stringify(id)}];`,
		"  return React.createElement(Comp, { rpc: props.rpc || window.__W456Rpc });",
		"}",
	].join("\n");
}

function makeRpc(starsMode: "ok" | "fail") {
	const extensions = {
		extensions: [],
		tabs: [],
		providers: [],
		components: SECTION_PAGES.map(section => ({
			slot: "settings.section",
			extensionId: `w456-${section.id}`,
			id: section.id,
			label: section.label,
			icon: section.icon,
			code: pageCode(section.id, section.real === true, section.label),
		})),
		toolViews: [],
		widgets: [],
		statusBarSegments: [],
		slots: { exact: [], prefixes: [] },
	};
	const rpc = {
		request: async (method: string, params: Record<string, unknown> = {}) => {
			if (method === "extensions.list") return extensions;
			if (method === "settings.schema") return { general: powerSchema };
			if (method === "settings.get") {
				const keys = Array.isArray(params.keys) ? (params.keys as string[]) : [];
				const all: Record<string, unknown> = {
					"update.channel": "stable",
					"update.autoRestart": true,
					busyEnter: "steer",
					"power.sleepPrevention": "prevent",
					"power.preventLidSleep": false,
				};
				if (keys.length === 0) return all;
				return Object.fromEntries(keys.filter(key => key in all).map(key => [key, all[key]]));
			}
			if (method === "settings.set") return { ok: true };
			if (method === "system.meta") {
				return {
					version: "0.8.3",
					musepiVersion: "0.8.3",
					engineVersion: "0.7.7",
					dataRoot: "C:\\Users\\you\\.musepi",
					configDir: "C:\\Users\\you\\.musepi",
				};
			}
			if (method === "system.getAutostart") return { enabled: false, supported: true };
			if (method === "providers.list") return { oauth: [], api: [] };
			if (method === "models.listCustom") return { providers: {} };
			if (method === "models.catalog" || method === "models.listAvailable" || method === "presets.list") return [];
			if (method === "session.list" || method === "bot.list" || method === "group.list") return [];
			if (method === "connectors.list") return { servers: [] };
			if (method === "memory.status") {
				return {
					id: "local",
					status: { backend: "local", active: true, projectLessons: 0, globalLessons: 0 },
				};
			}
			if (method === "stats.dashboard") {
				return {
					overall: {
						totalInputTokens: 0,
						totalOutputTokens: 0,
						totalCacheReadTokens: 0,
						totalCacheWriteTokens: 0,
					},
					timeSeries: [],
				};
			}
			if (method === "remote.hosts") return { hosts: [], sshfs: true };
			if (method === "bot.works") return [];
			return {};
		},
		addEventListener: () => () => {},
	};
	return { rpc: rpc as never, extensions, starsMode };
}

function installGlobals(starsMode: "ok" | "fail") {
	const ctx = makeRpc(starsMode);
	const win = window as unknown as Record<string, unknown>;
	win.__W456Pages = {
		overview: OverviewSettingsPage,
		general: GeneralSettingsPage,
		appearance: AppearanceSettingsPage,
		model: ModelSettingsPage,
	};
	win.__W456Rpc = ctx.rpc;
	const realFetch = globalThis.fetch;
	win.__W456RealFetch = realFetch;
	globalThis.fetch = (async (input: RequestInfo | URL) => {
		const url = String(input);
		if (url.includes("api.github.com") && url.includes("MusePi")) {
			if (starsMode === "fail") throw new Error("offline");
			return {
				ok: true,
				json: async () => ({ stargazers_count: 1287 }),
			} as Response;
		}
		return realFetch(input);
	}) as typeof fetch;
	return ctx;
}

function Host({ section, starsMode = "ok" }: { section: string; starsMode?: "ok" | "fail" }): ReactNode {
	useEffect(
		() => () => {
			const win = window as unknown as Record<string, unknown>;
			if (typeof win.__W456RealFetch === "function") globalThis.fetch = win.__W456RealFetch as typeof fetch;
		},
		[],
	);
	const rpc = (window as unknown as { __W456Rpc?: unknown }).__W456Rpc as never;
	return (
		<div
			data-w456-settings
			style={{
				width: 1180,
				height: 860,
				display: "flex",
				flexDirection: "column",
				overflow: "hidden",
				background: "var(--color-background)",
				color: "var(--color-text)",
			}}
		>
			<GuiHeader
				store={null}
				rpc={rpc}
				sideCollapsed={false}
				settingsActive
				onNewSession={() => {}}
				onOpenSettings={() => {}}
				onOpenSearch={() => {}}
				onGoBack={() => {}}
				onGoForward={() => {}}
				canGoBack={false}
				canGoForward={false}
				terminalOpen={false}
				onToggleTerminal={() => {}}
				project={null}
				onAddProject={() => {}}
				sessions={[]}
				onSelectSession={() => {}}
				onRenameSession={() => {}}
				onOpenCollab={() => {}}
				onDeleteSession={async () => true}
				onTogglePause={() => {}}
			/>
			<div style={{ display: "flex", flex: 1, minHeight: 0 }}>
				<div id="gui-settings-nav-slot" className="gui-settings-nav-slot" style={{ width: 256, height: "100%" }} />
				<div style={{ display: "flex", flex: 1, minWidth: 0, flexDirection: "column", minHeight: 0 }}>
					<SettingsView
						rpc={rpc}
						sessionId={null}
						settingsShell={{ providerEvent: null, onBack: () => {}, initialSection: section }}
					/>
				</div>
			</div>
		</div>
	);
}

function measureSettings(body: ParentNode) {
	const visibleWrapper = [...body.querySelectorAll<HTMLElement>(".gui-settings-content > div")].find(
		wrapper => !wrapper.hidden,
	);
	const title = visibleWrapper?.querySelector<HTMLElement>(".gui-settings-page-title");
	const titleStyle = title ? getComputedStyle(title) : null;
	const banner = body.querySelector<HTMLElement>("[data-settings-banner]");
	const channelRow = body.querySelector<HTMLElement>("[data-setting-row='update.channel']");
	const channelButtons = channelRow ? [...channelRow.querySelectorAll<HTMLElement>("button")] : [];
	return {
		elements: measure(body, {
			header: ".gui-header",
			nav: ".gui-settings-nav-col",
			title: ".gui-settings-page-title",
			banner: "[data-settings-banner]",
			star: "[data-settings-repo-star]",
			channel: "[data-setting-row='update.channel']",
			aboutGroup: "[data-settings-about-group]",
		}),
		titleText: title?.textContent?.trim() ?? "",
		titleSize: titleStyle ? Number.parseFloat(titleStyle.fontSize) : -1,
		titleWeight: titleStyle ? Number.parseInt(titleStyle.fontWeight, 10) : -1,
		headerTitleCount: countAll(body, ".gui-settings-header-title"),
		headerSlotText: body.querySelector("#gui-settings-header-title-slot")?.textContent?.trim() ?? "",
		pageTitleCount: countAll(body, ".gui-settings-page-title"),
		navActiveLabel:
			body.querySelector(".gui-settings-nav--active .gui-settings-nav-label")?.textContent?.trim() ?? "",
		navThumbOpacity: body.querySelector(".gui-settings-nav-scroll .gui-slide-thumb")
			? Number(getComputedStyle(body.querySelector(".gui-settings-nav-scroll .gui-slide-thumb")!).opacity)
			: -1,
		bannerText: banner?.textContent?.trim() ?? "",
		bannerMarkIsOrb: banner?.querySelector("[data-settings-banner-mark] .gui-brand-mark-svg") !== null,
		bannerMarkIsLegacyPi: banner?.querySelector(".gui-brand-mark") !== null,
		starCountText: body.querySelector("[data-repo-star-count]")?.textContent?.trim() ?? "",
		starHasCount: body.querySelector("[data-repo-star-count]") !== null,
		channelLabels: channelButtons.map(button => button.textContent?.trim() ?? ""),
		channelChecked:
			channelButtons.find(button => button.getAttribute("aria-checked") === "true")?.textContent?.trim() ?? "",
		aboutGroupText: body.querySelector("[data-settings-about-group]")?.textContent ?? "",
		aboutGroupChars: (body.querySelector("[data-settings-about-group]")?.textContent ?? "").length,
	};
}

async function renderSection(
	root: HTMLElement,
	section: string,
	starsMode: "ok" | "fail" = "ok",
	scrollToBottom = false,
): Promise<void> {
	localStorage.removeItem("musepi-gui-repo-stars");
	installGlobals(starsMode);
	await mount(<Host section={section} starsMode={starsMode} />, root);
	await sleep(700);
	if (scrollToBottom) {
		const content = root.querySelector<HTMLElement>(".gui-settings-content");
		if (content) content.scrollTop = content.scrollHeight;
		await sleep(220);
	}
}

export default {
	"w456-settings-general": {
		capture: "[data-w456-settings]",
		render: (root: HTMLElement) => renderSection(root, "general"),
		measure: measureSettings,
		expect: {
			titleText: "通用",
			titleSize: { min: 17, max: 19 },
			titleWeight: { min: 599, max: 601 },
			headerTitleCount: 0,
			headerSlotText: "",
			pageTitleCount: 1,
			navActiveLabel: "通用",
			bannerMarkIsOrb: true,
			bannerMarkIsLegacyPi: false,
			starCountText: "1287",
			starHasCount: true,
			channelChecked: "稳定版",
			navThumbOpacity: 1,
			banner: { display: "flex" },
			title: { display: "block" },
		},
	},
	"w456-settings-overview": {
		capture: "[data-w456-settings]",
		render: (root: HTMLElement) => renderSection(root, "overview"),
		measure: measureSettings,
		expect: {
			titleText: "总览",
			titleSize: { min: 17, max: 19 },
			titleWeight: { min: 599, max: 601 },
			headerTitleCount: 0,
			headerSlotText: "",
			navActiveLabel: "总览",
			navThumbOpacity: 1,
		},
	},
	"w456-settings-appearance": {
		capture: "[data-w456-settings]",
		render: (root: HTMLElement) => renderSection(root, "appearance"),
		measure: measureSettings,
		expect: {
			titleText: "外观",
			titleSize: { min: 17, max: 19 },
			titleWeight: { min: 599, max: 601 },
			headerTitleCount: 0,
			headerSlotText: "",
			navActiveLabel: "外观",
			navThumbOpacity: 1,
		},
	},
	"w456-settings-model": {
		capture: "[data-w456-settings]",
		render: (root: HTMLElement) => renderSection(root, "model"),
		measure: measureSettings,
		expect: {
			titleText: "模型与供应商",
			titleSize: { min: 17, max: 19 },
			titleWeight: { min: 599, max: 601 },
			headerTitleCount: 0,
			headerSlotText: "",
			navActiveLabel: "模型与供应商",
			navThumbOpacity: 1,
		},
	},
	"w456-settings-general-bottom": {
		capture: "[data-w456-settings]",
		render: (root: HTMLElement) => renderSection(root, "general", "ok", true),
		measure: measureSettings,
		expect: {
			titleText: "通用",
			headerTitleCount: 0,
			channelChecked: "稳定版",
			starHasCount: true,
		},
	},
	"w456-settings-general-no-stars": {
		capture: "[data-w456-settings]",
		render: (root: HTMLElement) => renderSection(root, "general", "fail"),
		measure: measureSettings,
		expect: {
			titleText: "通用",
			starCountText: "",
			starHasCount: false,
			channelChecked: "稳定版",
		},
	},
} satisfies Record<string, GuiScenario>;
