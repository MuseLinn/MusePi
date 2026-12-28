import type { RpcClient } from "@musepi/client-core";
import { Segmented, t, useLocale } from "@musepi/client-core";
import {
	BROWSER_PREFERENCES_CHANGED_EVENT,
	type BrowserSettingsTab,
	readBrowserSettingsTab,
	readBrowserShowFullUrl,
	writeBrowserSettingsTab,
	writeBrowserShowFullUrl,
} from "@musepi/client-core/src/lib/browser-preferences";
import { getHostState, subscribeHost } from "@musepi/client-core/src/lib/managed-browser-host";
import { Button, GuiSelect } from "@musepi/client-ui-primitives";
import { Switch } from "@musepi/client-ui-settings-form";
import type { CSSProperties, ReactNode } from "react";

/** Computer-tier label keys (mirrors BotComputerPane's map, #W329 — the
 *  settings page keeps its own copy to avoid pulling the bot pane graph). */
const LEVEL_LABEL_KEYS: Record<string, string> = {
	off: "agents.botControlOff",
	view: "agents.botControlView",
	background: "agents.botControlBackground",
	foreground: "agents.botControlForeground",
	full: "agents.botControlFull",
};

import { useEffect, useState, useSyncExternalStore } from "react";
import { pickDirectory } from "../../lib/electron";
import { BrowserExtensionsPanel } from "./browser-extensions-panel";
import { BrowserImportCard } from "./browser-import-card";

interface BrowserTabInfo {
	targetId: string;
	title: string;
	url: string;
}

/** Browser engine and Agent defaults, real-Chrome Relay/extensions, and
 *  shared-profile data operations. Each view owns one task group. */
export function BrowserSection({ rpc }: { rpc: RpcClient | null }): ReactNode {
	const locale = useLocale();
	const isZh = locale.toLowerCase().startsWith("zh");
	const [settingsTab, setSettingsTab] = useState<BrowserSettingsTab>(readBrowserSettingsTab);
	const [showFullUrl, setShowFullUrl] = useState(readBrowserShowFullUrl);
	const [headless, setHeadless] = useState<boolean | null>(null);
	const [relay, setRelay] = useState<boolean | null>(null);
	const [gui, setGui] = useState<boolean | null>(null);
	const [restrictToPublic, setRestrictToPublic] = useState<boolean | null>(null);
	const [agentControl, setAgentControl] = useState<boolean | null>(null);
	const [mainSessionMode, setMainSessionMode] = useState<"subagent-only" | "allow-all">("subagent-only");
	const [cmux, setCmux] = useState<boolean | null>(null);
	const [searchEngine, setSearchEngine] = useState("google");
	const [zoom, setZoom] = useState("1");
	const [userAgent, setUserAgent] = useState("");
	const [askWhereToSave, setAskWhereToSave] = useState<boolean | null>(null);
	const [downloadDir, setDownloadDir] = useState("");
	const [agentMaxBytes, setAgentMaxBytes] = useState("5368709120");
	const [endpoint, setEndpoint] = useState<string | null>(null);
	const [profileDir, setProfileDir] = useState<string | null>(null);
	const [tabCount, setTabCount] = useState<number | null>(null);
	const [clearing, setClearing] = useState(false);
	const [glow, setGlow] = useState<boolean | null>(null);
	const [viewer, setViewer] = useState<boolean | null>(null);
	// Current computer holder for the glow preview identity bar (#W329):
	// defensive read of the holders registry; absent RPC = empty state.
	const [holderEntry, setHolderEntry] = useState<{
		name?: string;
		appName?: string;
		task?: string;
		level?: string;
		color?: string;
	} | null>(null);
	// Demo identity for the banner (#W342): when no holder is live, the
	// banner shows the roster's main bot as an explicitly-labelled demo
	// (same bot.list source as the lane) — never a fake lock row.
	const [demoBot, setDemoBot] = useState<{ name: string; color?: string } | null>(null);
	// 托管浏览器桥是**渲染端**事实(主进程 CDP 桥的绑定端口、agent 标签页),
	// 不经过 daemon —— 直接订阅宿主 store,与右栏面板同源。
	const [guiUrl, setGuiUrl] = useState<string | null>(null);
	const host = useSyncExternalStore(subscribeHost, getHostState);
	const bridgePort = host.port;
	const agentTab = host.tabs.find(tab => tab.agent) ?? null;

	useEffect(() => {
		const onPreferences = (event: Event): void => {
			const detail = (event as CustomEvent<{ key?: string; value?: unknown }>).detail;
			if (detail?.key === "settingsTab" && typeof detail.value === "string") {
				setSettingsTab(readBrowserSettingsTab());
			} else if (detail?.key === "showFullUrl") {
				setShowFullUrl(readBrowserShowFullUrl());
			}
		};
		window.addEventListener(BROWSER_PREFERENCES_CHANGED_EVENT, onPreferences);
		return () => window.removeEventListener(BROWSER_PREFERENCES_CHANGED_EVENT, onPreferences);
	}, []);

	const refresh = (): void => {
		if (!rpc) return;
		void rpc
			.request<{ [k: string]: unknown }>("settings.get", {
				keys: [
					"browser.headless",
					"browser.relay",
					"browser.gui",
					"browser.guiUrl",
					"browser.cmux",
					"browser.policy.restrictToPublic",
					"browser.agentControl",
					"browser.mainSessionMode",
					"browser.searchEngine",
					"browser.zoom",
					"browser.userAgent",
					"browser.download.askWhereToSave",
					"browser.download.dir",
					"browser.download.agentMaxBytes",
					"computer.glow",
					"computer.viewer",
				],
			})
			.then(res => {
				setHeadless(res["browser.headless"] === true);
				setRelay(res["browser.relay"] === true);
				setGui(res["browser.gui"] === true);
				if (typeof res["browser.cmux"] === "boolean") setCmux(res["browser.cmux"]);
				if (typeof res["browser.guiUrl"] === "string") setGuiUrl(res["browser.guiUrl"]);
				setRestrictToPublic(res["browser.policy.restrictToPublic"] === true);
				setAgentControl(res["browser.agentControl"] !== false);
				if (res["browser.mainSessionMode"] === "allow-all" || res["browser.mainSessionMode"] === "subagent-only") {
					setMainSessionMode(res["browser.mainSessionMode"]);
				}
				if (typeof res["browser.searchEngine"] === "string") setSearchEngine(res["browser.searchEngine"]);
				if (typeof res["browser.zoom"] === "number") setZoom(String(res["browser.zoom"]));
				if (typeof res["browser.userAgent"] === "string") setUserAgent(res["browser.userAgent"]);
				setAskWhereToSave(res["browser.download.askWhereToSave"] !== false);
				if (typeof res["browser.download.dir"] === "string") setDownloadDir(res["browser.download.dir"]);
				if (typeof res["browser.download.agentMaxBytes"] === "number") {
					setAgentMaxBytes(String(res["browser.download.agentMaxBytes"]));
				}
				setGlow(res["computer.glow"] !== false);
				setViewer(res["computer.viewer"] !== false);
			})
			.catch(() => {});
		void rpc
			.request<{ wsEndpoint?: string; profileDir?: string }>("browser.endpoint", {})
			.then(res => {
				setEndpoint(res?.wsEndpoint ?? null);
				setProfileDir(res?.profileDir ?? null);
			})
			.catch(() => setEndpoint(null));
		void rpc
			.request<{ tabs?: BrowserTabInfo[] }>("browser.tabs", {})
			.then(res => setTabCount(res?.tabs?.length ?? 0))
			.catch(() => setTabCount(0));
		void rpc
			.request<{ holders?: unknown; rows?: unknown } | unknown[]>("cua.holders", {})
			.then(res => {
				const rows = Array.isArray(res)
					? res
					: ((res as { holders?: unknown })?.holders ?? (res as { rows?: unknown })?.rows);
				const first = Array.isArray(rows) ? (rows[0] as Record<string, unknown> | undefined) : undefined;
				const next =
					first && typeof first === "object"
						? {
								name: typeof first.name === "string" ? first.name : undefined,
								appName: typeof first.appName === "string" ? first.appName : undefined,
								task: typeof first.task === "string" ? first.task : undefined,
								level: typeof first.level === "string" ? first.level : undefined,
								color:
									typeof first.color === "string" && /^#[0-9a-fA-F]{3,8}$/.test(first.color)
										? first.color
										: undefined,
							}
						: null;
				// refresh() is re-created every render and its effect re-runs —
				// a fresh object identity each tick would loop renders forever.
				setHolderEntry(prev => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
			})
			.catch(() => {});
		void rpc
			.request<unknown[]>("bot.list", {})
			.then(res => {
				const list = Array.isArray(res) ? (res as Array<Record<string, unknown>>) : [];
				const pick = list.find(bot => bot.main === true) ?? list[0];
				const next =
					pick && typeof pick.name === "string" && pick.name
						? {
								name: pick.name,
								color:
									typeof pick.color === "string" && /^#[0-9a-fA-F]{3,8}$/.test(pick.color)
										? pick.color
										: undefined,
							}
						: null;
				setDemoBot(prev => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
			})
			.catch(() => {});
	};

	useEffect(() => {
		refresh();
		const id = setInterval(() => {
			if (!document.hidden) refresh();
		}, 4000);
		return () => clearInterval(id);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [refresh]);

	const setBool = (
		key:
			| "browser.headless"
			| "browser.relay"
			| "browser.gui"
			| "browser.cmux"
			| "browser.policy.restrictToPublic"
			| "browser.agentControl"
			| "browser.download.askWhereToSave"
			| "computer.glow"
			| "computer.viewer",
		next: boolean,
	): void => {
		void rpc?.request("settings.set", { key, value: next }).then(() => {
			refresh();
			// The app's glow latch caches this setting — poke it to re-read.
			if (key === "computer.glow") window.dispatchEvent(new Event("musepi-glow-setting"));
			else window.dispatchEvent(new Event("musepi-browser-settings-changed"));
		});
	};

	// Banner identity: live CUA holder when the registry has one; otherwise a
	// clean MusePi demo identity explicitly badged as 示意/Demo (mirrors the
	// real OS identity capsule in electron/computer-indicator.cjs).
	const shownHolder =
		holderEntry ??
		(demoBot
			? {
					name: demoBot.name,
					task: isZh ? "整理工作区文档并检查输出" : "Reviewing workspace output",
					level: "background",
					color: demoBot.color,
				}
			: {
					name: "MusePi",
					task: isZh ? "整理工作区文档并检查输出" : "Reviewing workspace output",
					level: "background",
					color: undefined,
				});
	const holderIsDemo = !holderEntry;

	const setValue = (key: string, value: string | number): void => {
		void rpc?.request("settings.set", { key, value }).then(() => {
			refresh();
			window.dispatchEvent(new Event("musepi-browser-settings-changed"));
		});
	};

	return (
		<>
			<p className="gui-settings-page-desc">{t("tools.browserSettingsDescription")}</p>
			<Segmented
				className="gui-browser-settings-tabs"
				value={settingsTab}
				onChange={next => {
					setSettingsTab(next);
					writeBrowserSettingsTab(next);
				}}
				ariaLabel={t("settings.browser")}
				options={[
					{ value: "general", label: t("settings.general2") },
					{ value: "extensions", label: t("tools.browserExternalIntegrations") },
					{ value: "data", label: t("tools.browserData") },
				]}
			/>
			{settingsTab === "general" && (
				<>
					<div className="gui-settings-section">
						<div className="gui-settings-section-title">{t("tools.browserEngine")}</div>
						<div className="gui-settings-group-card">
							<div className="gui-settings-row">
								<div>
									<div className="gui-settings-row-label">{t("tools.headlessBrowser")}</div>
									<div className="gui-settings-row-desc">{t("tools.headlessBrowserDescription")}</div>
								</div>
								<Switch
									checked={headless === true}
									onChange={next => setBool("browser.headless", next)}
									ariaLabel={t("tools.headlessBrowser")}
								/>
							</div>
							<div className="gui-settings-row">
								<div>
									<div className="gui-settings-row-label">{t("tools.browserRelay")}</div>
									<div className="gui-settings-row-desc">{t("tools.browserRelayDescription")}</div>
								</div>
								<Switch
									checked={relay === true}
									onChange={next => setBool("browser.relay", next)}
									ariaLabel={t("tools.browserRelay")}
								/>
							</div>
							<div className="gui-settings-row">
								<div>
									<div className="gui-settings-row-label">{t("tools.managedBrowser")}</div>
									<div className="gui-settings-row-desc">{t("tools.managedBrowserDescription")}</div>
								</div>
								<Switch
									checked={gui === true}
									onChange={next => setBool("browser.gui", next)}
									ariaLabel={t("tools.managedBrowser")}
								/>
							</div>
							{/* 托管浏览器桥地址:桥运行时以它的实际端口为准(9230-9239
							 * 是重试区间),这里填的值只在没有桥时兜底。 */}
							<div className="gui-settings-row">
								<div className="min-w-0 flex-1">
									<div className="gui-settings-row-label">{t("tools.managedBrowserUrl")}</div>
									<div className="gui-settings-row-desc">{t("tools.managedBrowserUrlDescription")}</div>
									<input
										className="gui-input mt-1.5"
										value={guiUrl ?? ""}
										spellCheck={false}
										placeholder="http://127.0.0.1:9230"
										aria-label={t("tools.managedBrowserUrl")}
										onChange={e => setGuiUrl(e.target.value)}
										onBlur={() => {
											if (guiUrl === null) return;
											void rpc
												?.request("settings.set", { key: "browser.guiUrl", value: guiUrl.trim() })
												.then(() => {
													refresh();
													window.dispatchEvent(new Event("musepi-browser-settings-changed"));
												})
												.catch(() => {});
										}}
									/>
								</div>
							</div>
							{/* cmux 排在受管浏览器之前：有 cmux socket 时它先被选中，所以它
							 * 必须和 gui 一样能在这里关掉，否则优先级说明无法兑现。 */}
							<div className="gui-settings-row">
								<div>
									<div className="gui-settings-row-label">{t("tools.cmuxBrowser")}</div>
									<div className="gui-settings-row-desc">{t("tools.cmuxBrowserDescription")}</div>
								</div>
								<Switch
									checked={cmux === true}
									onChange={next => setBool("browser.cmux", next)}
									ariaLabel={t("tools.cmuxBrowser")}
								/>
							</div>
							<div className="gui-settings-row">
								<div>
									<div className="gui-settings-row-label">{t("tools.browserChannelPriority")}</div>
									<div className="gui-settings-row-desc">{t("tools.browserChannelPriorityDescription")}</div>
								</div>
							</div>
							<div className="gui-settings-row">
								<div>
									<div className="gui-settings-row-label">{t("tools.publicInternetOnly")}</div>
									<div className="gui-settings-row-desc">{t("tools.publicInternetOnlyDescription")}</div>
								</div>
								<Switch
									checked={restrictToPublic === true}
									onChange={next => setBool("browser.policy.restrictToPublic", next)}
									ariaLabel={t("tools.publicInternetOnly")}
								/>
							</div>
						</div>
					</div>
					<div className="gui-settings-section">
						<div className="gui-settings-section-title">{t("settings.browserAgentSettings")}</div>
						<div className="gui-settings-group-card">
							<div className="gui-settings-row">
								<div>
									<div className="gui-settings-row-label">{t("settings.browserAgentControl")}</div>
									<div className="gui-settings-row-desc">{t("settings.browserAgentControlDescription")}</div>
								</div>
								<Switch
									checked={agentControl === true}
									onChange={next => setBool("browser.agentControl", next)}
									ariaLabel={t("settings.browserAgentControl")}
								/>
							</div>
							<div className="gui-settings-row">
								<div>
									<div className="gui-settings-row-label">{t("settings.browserMainSessionMode")}</div>
									<div className="gui-settings-row-desc">
										{t("settings.browserMainSessionModeDescription")}
									</div>
								</div>
								<GuiSelect
									className="gui-input max-w-[200px]"
									value={mainSessionMode}
									onChange={v => setValue("browser.mainSessionMode", v)}
									ariaLabel={t("settings.browserMainSessionMode")}
									options={[
										{ value: "subagent-only", label: t("settings.browserMainSessionModeSubagentOnly") },
										{ value: "allow-all", label: t("settings.browserMainSessionModeAllowAll") },
									]}
								/>
							</div>
							<div className="gui-settings-row">
								<div>
									<div className="gui-settings-row-label">{t("settings.browserSearchEngine")}</div>
									<div className="gui-settings-row-desc">{t("settings.browserSearchEngineDescription")}</div>
								</div>
								<GuiSelect
									className="gui-input max-w-[200px]"
									value={searchEngine}
									onChange={v => setValue("browser.searchEngine", v)}
									ariaLabel={t("settings.browserSearchEngine")}
									options={[
										{ value: "google", label: t("settings.browserSearchGoogle") },
										{ value: "bing", label: t("settings.browserSearchBing") },
										{ value: "duckduckgo", label: t("settings.browserSearchDuckDuckGo") },
										{ value: "baidu", label: t("settings.browserSearchBaidu") },
									]}
								/>
							</div>
							<div className="gui-settings-row">
								<div>
									<div className="gui-settings-row-label">{t("settings.browserAskWhereToSave")}</div>
									<div className="gui-settings-row-desc">{t("settings.browserAskWhereToSaveDescription")}</div>
								</div>
								<Switch
									checked={askWhereToSave === true}
									onChange={next => setBool("browser.download.askWhereToSave", next)}
									ariaLabel={t("settings.browserAskWhereToSave")}
								/>
							</div>
							<div className="gui-settings-row">
								<div className="min-w-0 flex-1">
									<div className="gui-settings-row-label">{t("settings.browserDownloadDir")}</div>
									<div className="gui-settings-row-desc">{t("settings.browserDownloadDirDescription")}</div>
									<div className="mt-1.5 flex gap-1.5">
										<input
											className="gui-input min-w-0 flex-1"
											value={downloadDir}
											spellCheck={false}
											placeholder={t("settings.browserDownloadDirPlaceholder")}
											aria-label={t("settings.browserDownloadDir")}
											onChange={e => setDownloadDir(e.target.value)}
											onBlur={() => setValue("browser.download.dir", downloadDir.trim())}
										/>
										<Button
											size="xs"
											onClick={() => {
												void pickDirectory().then(dir => {
													if (!dir) return;
													setDownloadDir(dir);
													setValue("browser.download.dir", dir);
												});
											}}
										>
											{t("settings.browserDownloadDirChoose")}
										</Button>
									</div>
								</div>
							</div>
							<div className="gui-settings-row">
								<div>
									<div className="gui-settings-row-label">{t("settings.browserDownloadLimit")}</div>
									<div className="gui-settings-row-desc">{t("settings.browserDownloadLimitDescription")}</div>
								</div>
								<GuiSelect
									className="gui-input max-w-[200px]"
									value={agentMaxBytes}
									onChange={v => setValue("browser.download.agentMaxBytes", Number(v))}
									ariaLabel={t("settings.browserDownloadLimit")}
									options={[
										{ value: "536870912", label: `512 ${t("settings.browserSizeMb")}` },
										{ value: "1073741824", label: `1 ${t("settings.browserSizeGb")}` },
										{ value: "2147483648", label: `2 ${t("settings.browserSizeGb")}` },
										{ value: "5368709120", label: `5 ${t("settings.browserSizeGb")}` },
										{ value: "10737418240", label: `10 ${t("settings.browserSizeGb")}` },
									]}
								/>
							</div>
							<div className="gui-settings-row">
								<div>
									<div className="gui-settings-row-label">{t("settings.browserDefaultZoom")}</div>
									<div className="gui-settings-row-desc">{t("settings.browserDefaultZoomDescription")}</div>
								</div>
								<GuiSelect
									className="gui-input max-w-[200px]"
									value={zoom}
									onChange={v => setValue("browser.zoom", Number(v))}
									ariaLabel={t("settings.browserDefaultZoom")}
									options={[
										{ value: "0.75", label: "75%" },
										{ value: "0.9", label: "90%" },
										{ value: "1", label: "100%" },
										{ value: "1.1", label: "110%" },
										{ value: "1.25", label: "125%" },
										{ value: "1.5", label: "150%" },
									]}
								/>
							</div>
							<div className="gui-settings-row">
								<div className="min-w-0 flex-1">
									<div className="gui-settings-row-label">{t("settings.browserUserAgent")}</div>
									<div className="gui-settings-row-desc">{t("settings.browserUserAgentDescription")}</div>
									<input
										className="gui-input mt-1.5"
										value={userAgent}
										spellCheck={false}
										placeholder={t("settings.browserUserAgentPlaceholder")}
										aria-label={t("settings.browserUserAgent")}
										onChange={e => setUserAgent(e.target.value)}
										onBlur={() => setValue("browser.userAgent", userAgent.trim())}
									/>
								</div>
							</div>
						</div>
					</div>
					{/* Computer-use screen glow: full-screen edge + target highlight
					 * while the agent operates the desktop (computer.glow) — its own
					 * section, this tab covers desktop automation too. The mock is
					 * the group's top banner (#W342), same seat and rhythm as the
					 * appearance page's hero: preview first, switch rows below. */}
					<div className="gui-settings-section">
						<div className="gui-settings-section-title">{t("tools.desktopOperationHints")}</div>
						<div className="gui-settings-group-card">
							{glow === true && (
								<div
									className="gui-computer-glow-preview gui-cua-preview"
									data-cua-preview=""
									aria-hidden="true"
									style={
										shownHolder?.color ? ({ "--cgp-accent": shownHolder.color } as CSSProperties) : undefined
									}
								>
									{/* 4-edge screen halo glow matching electron/glow.html */}
									<div className="gui-cgp-edge" />
									{/* Real single top-center OS identity capsule matching electron/computer-indicator.cjs */}
									<div className="gui-cua-capsule" data-holder={holderEntry ? "live" : "demo"}>
										<span className="gui-cua-capsule-hang" title={shownHolder.name}>
											{holderEntry ? (
												String(shownHolder.name ?? "M").slice(0, 1)
											) : (
												<span className="gui-cua-brand-mark" aria-hidden="true" />
											)}
										</span>
										<span className="gui-cua-capsule-live" />
										<span className="gui-cua-capsule-status">
											{isZh ? "AI 正在操作桌面" : "AI is operating the desktop"}
										</span>
										<span className="gui-cua-capsule-sep" />
										<span className="gui-cua-capsule-task">
											{shownHolder.task || shownHolder.appName || shownHolder.name}
										</span>
										{shownHolder.level && LEVEL_LABEL_KEYS[shownHolder.level] && !holderIsDemo ? (
											<span className="gui-cua-capsule-level">
												{t(LEVEL_LABEL_KEYS[shownHolder.level] as never)}
											</span>
										) : null}
										{holderIsDemo ? (
											<span className="gui-cua-capsule-demo">{t("tools.computerGlowDemo")}</span>
										) : null}
										<span className="gui-cua-capsule-dur">0:18</span>
										<span className="gui-cua-capsule-stop" aria-hidden="true">
											<span className="gui-cua-capsule-stop-sq" />
										</span>
									</div>
									{/* Real target window outline (cobalt 3px frame + top action pill from glow.html) */}
									<div className="gui-cua-target-window" data-cua-target="">
										<span className="gui-cua-target-label">
											{isZh ? "点击 · 确认发布" : "Click · Confirm"}
										</span>
										<div className="gui-cua-target-bar">
											<span className="gui-cua-target-dot" />
											<span className="gui-cua-target-dot" />
											<span className="gui-cua-target-dot" />
											<span className="gui-cua-target-title">
												{holderEntry?.appName || (isZh ? "MusePi 工作区" : "MusePi Workspace")}
											</span>
										</div>
										<div className="gui-cua-target-body">
											<div className="gui-cua-target-nav">
												<span className="gui-cua-target-bar-line gui-cua-target-bar-line--active" />
												<span className="gui-cua-target-bar-line" />
												<span className="gui-cua-target-bar-line" />
											</div>
											<div className="gui-cua-target-canvas">
												<span className="gui-cua-target-card" />
												<span className="gui-cua-target-cta" />
											</div>
										</div>
									</div>
									{/* Real pure-arrowhead virtual pointer + press ring + action pill from glow.html */}
									<div className="gui-cua-cursor" data-cua-cursor="">
										<span className="gui-cua-cursor-arrow" />
										<span className="gui-cua-cursor-ring" />
										<span className="gui-cua-cursor-tag">{isZh ? "点击" : "Click"}</span>
									</div>
								</div>
							)}
							<div className="gui-settings-row">
								<div>
									<div className="gui-settings-row-label">{t("tools.computerGlow")}</div>
									<div className="gui-settings-row-desc">{t("tools.computerGlowDescription")}</div>
								</div>
								<Switch
									checked={glow === true}
									ariaLabel={t("tools.computerGlow")}
									onChange={next => setBool("computer.glow", next)}
								/>
							</div>
							<div className="gui-settings-row">
								<div>
									<div className="gui-settings-row-label">{t("tools.computerViewer")}</div>
									<div className="gui-settings-row-desc">{t("tools.computerViewerDescription")}</div>
								</div>
								<Switch
									checked={viewer === true}
									onChange={next => setBool("computer.viewer", next)}
									ariaLabel={t("tools.computerViewer")}
								/>
							</div>
						</div>
					</div>
				</>
			)}
			{settingsTab === "data" && (
				<div className="gui-settings-section">
					<div className="gui-settings-section-title">{t("tools.browserData")}</div>
					<BrowserImportCard rpc={rpc} />
					<div className="gui-settings-group-card">
						<div className="gui-settings-row">
							<div>
								<div className="gui-settings-row-label">{t("tools.clearBrowserCache")}</div>
								<div className="gui-settings-row-desc">{t("tools.clearBrowserCacheDescription")}</div>
							</div>
							<Button
								size="xs"
								disabled={clearing}
								onClick={() => {
									if (!rpc || clearing) return;
									setClearing(true);
									void rpc.request("browser.clearCache", {}).finally(() => setClearing(false));
								}}
							>
								{clearing ? "…" : t("tools.clearCache")}
							</Button>
						</div>
						<div className="gui-settings-row">
							<div>
								<div className="gui-settings-row-label">{t("tools.clearAllBrowserData")}</div>
								<div className="gui-settings-row-desc">{t("tools.clearAllBrowserDataDescription")}</div>
							</div>
							<Button
								variant="danger"
								size="xs"
								disabled={clearing}
								onClick={() => {
									if (!rpc || clearing) return;
									setClearing(true);
									void rpc.request("browser.clearAll", {}).finally(() => setClearing(false));
								}}
							>
								{clearing ? "…" : t("tools.clearAll")}
							</Button>
						</div>
					</div>
				</div>
			)}
			{settingsTab === "general" && (
				<div className="gui-settings-section">
					<div className="gui-settings-section-title">{t("tools.runningState")}</div>
					<div className="gui-settings-group-card">
						{/* 通道一:托管浏览器桥(桌面应用右栏内置浏览器,agent 默认接管) */}
						<div className="gui-settings-row">
							<div>
								<div className="gui-settings-row-label">{t("tools.managedBrowserBridge")}</div>
								<div className="gui-settings-row-desc">
									{bridgePort !== null
										? t("tools.managedBrowserBridgeRunningWithPort", { port: String(bridgePort) })
										: t("tools.managedBrowserBridgeIdle")}
									{" · "}
									{agentTab ? t("tools.managedBrowserAgentTab") : t("tools.managedBrowserAgentTabIdle")}
								</div>
							</div>
							{bridgePort !== null && <span className="gui-provider-chip">{t("tools.running")}</span>}
						</div>
						{/* 通道二:共享无头浏览器(没有托管桥时的兜底) */}
						<div className="gui-settings-row">
							<div>
								<div className="gui-settings-row-label">{t("tools.sharedHeadlessBrowser")}</div>
								<div className="gui-settings-row-desc">
									{endpoint
										? t("tools.sharedBrowserRunningTabsWithTabs", { tabs: tabCount ?? 0 })
										: t("tools.sharedBrowserIdle")}
								</div>
							</div>
							{endpoint && <span className="gui-provider-chip">{t("tools.running")}</span>}
						</div>
						{profileDir && (
							<div className="px-3 pb-2">
								<div className="truncate text-[11px] text-[var(--color-text-faint)]" title={profileDir}>
									{profileDir}
								</div>
							</div>
						)}
					</div>
				</div>
			)}
			{settingsTab === "extensions" && (
				<>
					<div className="gui-settings-section">
						<BrowserExtensionsPanel rpc={rpc} />
					</div>
					<div className="gui-settings-section">
						<div className="gui-settings-group-card">
							<div className="gui-settings-row">
								<div>
									<div className="gui-settings-row-label">{t("tools.browserShowFullUrl")}</div>
									<div className="gui-settings-row-desc">{t("tools.browserShowFullUrlDescription")}</div>
								</div>
								<Switch
									checked={showFullUrl}
									ariaLabel={t("tools.browserShowFullUrl")}
									onChange={next => {
										setShowFullUrl(next);
										writeBrowserShowFullUrl(next);
									}}
								/>
							</div>
						</div>
					</div>
				</>
			)}
		</>
	);
}

/** Plugin entry: the settings.section mount renders the default export. */
export default BrowserSection;
