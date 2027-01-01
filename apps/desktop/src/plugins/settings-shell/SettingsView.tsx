import { useSettingSearchRows } from "@musepi/client-core/src/lib/settings-search";
import { useProviderCatalog } from "@musepi/client-core/src/lib/use-provider-catalog";
import { useScrollShadow } from "@musepi/client-core/src/lib/use-scroll-shadow";
import type { ReactNode } from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { DEFAULT_SECTION, resolveActiveSection, type SectionId, type SectionRequest } from "../../lib/settings-nav";
import {
	preloadSlotComponent,
	SETTINGS_SECTION_SLOT,
	SlotComponentMount,
	type SlotComponentProps,
	useClientPluginPage,
	useExtensionRegistry,
	useSlotComponents,
} from "../../lib/slot-host";
import { navGroups, SettingsNav } from "./SettingsNav";

/** Entry points address a section by CAPABILITY, the nav addresses it by
 *  PAGE — `providers`/`plugins` are resolved through SECTION_ALIAS (see
 *  lib/settings-nav.ts, which owns the contract + its unit test) so the nav
 *  row highlight and the content branch always agree on one id. Landing on an
 *  alias verbatim used to render a BLANK pane (`providers` has no content
 *  branch) that only a nav click could fill in. */

/** Conditional settings fields animate in/out per the shared standard —
 * see components/Reveal.tsx (useCollapse px height + outer fade). */

interface ProviderInfo {
	id: string;
	name: string;
	available: boolean;
	storeCredentialsAs?: string;
	loginKind?: "oauth" | "api-key";
	loggedIn: boolean;
}

/** Wire shape of one API-key provider row (daemon providers.list → api). */
interface ApiProviderInfo {
	id: string;
	name: string;
	modelCount: number;
	models: string[];
	configured: boolean;
}

interface CustomProvider {
	name: string;
	models: { id: string; name?: string }[];
}

/** Thinking levels storable as a role-selector suffix (TUI
 * formatModelSelectorValue parity: `provider/model:id:level`). */
/**
 * Settings view (ZCode-style, not a modal) — since the 2026-09-24 slot
 * replacement it REUSES the main layout instead of overlaying the chat
 * column: the grouped category tree (SettingsNav) portals into the app
 * sidebar's slot (`.gui-settings-nav-slot`, rendered by app.tsx while the
 * shell is active; collapses to an icon rail on narrow windows) and this
 * component fills the chat column below the resident GuiHeader (the ONE
 * topbar every surface shares; this view portals only the active section
 * name into the header's title slot). Closing settings unmounts both and
 * the workspace keepers unhide (sidebar + session list restore in place).
 * The model
 * section is the real credential manager: provider login/logout runs the
 * daemon's OAuth flow and custom OpenAI-compatible providers are written to
 * models.yml.
 */
export function SettingsView({
	rpc: rpcProp,
	sessionId: sessionIdProp,
	cwd,
	settingsShell,
}: SlotComponentProps): ReactNode {
	const rpc = rpcProp ?? null;
	const sessionId = sessionIdProp ?? null;
	const onBack = settingsShell?.onBack ?? (() => {});
	const initialSection = settingsShell?.initialSection;
	const initialRow = settingsShell?.initialRow;
	const onOpenSession = settingsShell?.onOpenSession;
	const onCreateChat = settingsShell?.onCreateChat;
	const [section, setSection] = useState<SectionRequest | string>(() => {
		return initialSection ?? DEFAULT_SECTION;
	});
	// Bot deep link (the lane menu's 「设置」): the shell opens this page on
	// the `bots` section and hands the bot id over as the pending row key,
	// which the content root exposes as `data-pending-setting` below for the
	// bots page to claim. A page deep link for any other section keeps the
	// established ⌘K scroll-to-row semantics untouched.
	const isBotDeepLink =
		initialRow !== null &&
		initialRow !== undefined &&
		initialRow.section === "bots" &&
		typeof initialRow.key === "string" &&
		initialRow.key.length > 0;
	const initialGroupRequest = initialRow?.group
		? { section: initialRow.section, group: initialRow.group, nonce: initialRow.nonce }
		: null;
	// 内核级 slot(P1):`settings.section` 的每个条目挂为设置页导航项
	// (扩展声明即出现——设置面板=宿主壳,内容由插件贡献)。
	const extSettingsTabs = useSlotComponents(rpc, SETTINGS_SECTION_SLOT);
	// A page whose body is plugin-owned keeps its nav row only while a
	// contribution claims it — but the registry answers asynchronously, so until
	// the first read lands every page would look unclaimed. Hold the rows until
	// the answer is known instead of blinking the nav empty.
	const contributionsKnown = useExtensionRegistry(rpc) !== null;
	/** A page entry takes over its nav id when `id` names an existing page
	 *  (or its alias); pages are plugin-owned (see PLUGIN_OWNED_SECTIONS in
	 *  SettingsNav) — the sessions/memory sub-pages resolve inside the
	 *  session-memory page itself. */
	const extTabFor = (id: string): (typeof extSettingsTabs)[number] | undefined => {
		// A nav id may be a section id (`connectors`) or an ext page row
		// (`ext:widgets`); both resolve to the entry's own `id`.
		const sectionId = id.startsWith("ext:") ? id.slice("ext:".length) : id;
		return extSettingsTabs.find(tab => tab.id === sectionId && (tab.code.length > 0 || tab.url) && !tab.error);
	};
	// Nav groups are the single source of truth for "which section ids exist":
	// resolved ONCE per render (the nav below AND the id validation read it) so
	// a section can never be active without a nav row — and every nav row is
	// guaranteed to have a content branch.
	const groups = navGroups(extSettingsTabs, { contributionsKnown });
	const navSectionIds = new Set(groups.flatMap(g => g.items.map(i => i.id)));
	// The id actually rendered: aliases resolve to their page, anything unknown
	// (a DOM event that reached `initialSection` through `onX={openSettings}`,
	// a retired id) falls back to the default section instead of rendering an
	// empty content pane. Contract + tests: lib/settings-nav.ts.
	const activeSection = resolveActiveSection(section, navSectionIds);
	useClientPluginPage("settings");
	useClientPluginPage(activeSection ? `settings:${activeSection}` : null);
	/** The section's name, shown as the page's own large title inside its
	 *  content pane (#W456). It is no longer portaled into the shared GuiHeader:
	 *  every settings tab carries its own h2 at the top of the scrolling content
	 *  (总览、通用、模型与供应商、外观…), the DS Bot page-head shape. */
	const sectionLabel = (id: string): string => groups.flatMap(g => g.items).find(item => item.id === id)?.label ?? "";
	// Section keep-alive: a visited page stays MOUNTED (hidden) instead of
	// unmounting on every switch. Unmounting re-imported the plugin module,
	// tore down its apply()/styles, refetched its data and restarted the
	// container fade over the old page — the visible flicker on every
	// navigation. Hidden pages are inert + aria-hidden (search highlight
	// and pending-row effects already skip those subtrees).
	const [visitedSections, setVisitedSections] = useState<string[]>([]);
	useEffect(() => {
		// Bounded keep-alive: beyond eight visited pages the oldest unmounts
		// (its timers/subscriptions die with it; revisiting re-mounts
		// synchronously from the component cache, losing only local state —
		// the same trade dsbot's lazy pages make). The active section is
		// always the last entry, never the eviction candidate.
		setVisitedSections(prev => {
			if (prev.includes(activeSection)) return prev;
			const next = [...prev, activeSection];
			while (next.length > 8) next.splice(0, 1);
			return next;
		});
	}, [activeSection]);
	// Idle preload (dsbot's Lazy.preload parity): warm every section module
	// after the shell settles, so the first visit to each page renders from
	// the component cache instead of flashing blank through an import.
	useEffect(() => {
		if (extSettingsTabs.length === 0) return;
		if ((globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT) return;
		let cancelled = false;
		const run = (): void => {
			if (cancelled) return;
			for (const tab of extSettingsTabs) void preloadSlotComponent(tab);
		};
		let idle: number | undefined;
		let timer: ReturnType<typeof setTimeout> | undefined;
		if (typeof window.requestIdleCallback === "function") {
			idle = window.requestIdleCallback(run, { timeout: 3000 });
		} else {
			timer = setTimeout(run, 400);
		}
		return () => {
			cancelled = true;
			if (idle !== undefined) window.cancelIdleCallback?.(idle);
			if (timer !== undefined) clearTimeout(timer);
		};
	}, [extSettingsTabs]);
	const mountedSections = visitedSections.includes(activeSection)
		? visitedSections
		: [...visitedSections, activeSection];
	// 已注册页面统一走工厂:声明即渲染,内置分支只做缺席回退。
	// 页内行席位按 dsh `children` 语义归属页面插件:`settings.item.<page>.<row>`
	// 与 `settings.general.item` 由声明它们的页面自己渲染 (见该页的 `provides`
	// 声明与页内 SlotComponentHost),壳不再按前缀扫描兜底渲染——同一席位只有一个
	// 父级渲染,未声明的席位不渲染。
	// Fixed settings search: filters the nav by section label (live).
	const [settingsQuery, setSettingsQuery] = useState("");
	const settingRows = useSettingSearchRows(rpc);
	const [pendingSetting, setPendingSetting] = useState<{ key: string; nonce: number } | null>(null);

	// Jump from a search result: open the owning page, clear the query (so the
	// page is not left filtered) and hand the row key to the scroll effect.
	const jumpToSetting = useCallback((section: string, key: string): void => {
		setSection(section as SectionRequest);
		setSettingsQuery("");
		if (key) setPendingSetting({ key, nonce: Date.now() });
	}, []);
	// The established composer channel: both the session and welcome composers
	// append the text and focus themselves.
	const applyPrompt = useCallback(
		(text: string): void => {
			window.dispatchEvent(new CustomEvent("musepi-gui-insert-text", { detail: { text } }));
			onBack();
		},
		[onBack],
	);
	// A ⌘K settings result hands the pane its target after mount (the palette
	// closes first, so this cannot be the pane's initial state).
	useEffect(() => {
		if (!initialRow) return;
		// The bot deep link's key names a bot, not a settings row: claim it
		// as pending state for the bots page instead of scroll-jumping.
		if (initialRow.section === "bots" && initialRow.key) {
			setSection("bots" as SectionRequest);
			setSettingsQuery("");
			setPendingSetting({ key: initialRow.key, nonce: Date.now() });
			return;
		}
		jumpToSetting(initialRow.section, initialRow.key);
	}, [initialRow, jumpToSetting]);
	useEffect(() => {
		if (!pendingSetting) return;
		const nonce = pendingSetting.nonce;
		const selector = `[data-setting-key="${pendingSetting.key}"]`;
		let cancelled = false;
		let attempts = 0;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const finish = (): void => {
			setPendingSetting(current => (current?.nonce === nonce ? null : current));
		};
		const center = (): HTMLElement | null => {
			const content = settingsContentRef.current;
			const row = content?.querySelector<HTMLElement>(selector);
			if (!content || !row) return null;
			const offset = row.getBoundingClientRect().top - content.getBoundingClientRect().top + content.scrollTop;
			content.scrollTop = Math.max(0, offset - (content.clientHeight - row.offsetHeight) / 2);
			return row;
		};
		const tick = (): void => {
			if (cancelled) return;
			const content = settingsContentRef.current;
			const row = content?.querySelector<HTMLElement>(selector);
			if (!content || !row) {
				// The page's schema arrives over RPC; give it ~2s before giving up
				// (a condition-hidden or page-excluded row never appears).
				if (++attempts > 32) {
					finish();
					return;
				}
				timer = setTimeout(tick, 60);
				return;
			}
			// Let the section transition (Reveal heights, 240ms) finish first:
			// recentring while the layout grows lands the row off-screen.
			timer = setTimeout(() => {
				if (cancelled) return;
				const target = center();
				if (!target) {
					finish();
					return;
				}
				// One late correction absorbs any height that settled after the
				// first jump; it is an instant assignment, so it cannot overshoot.
				timer = setTimeout(() => {
					if (!cancelled) center();
				}, 320);
				// Inline style, not a class: the page's own schema/values RPC
				// re-renders the row shortly after it mounts, and a React
				// className re-render would wipe an imperatively added class.
				const reduced =
					document.documentElement.classList.contains("gui-motion-off") ||
					window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
				if (reduced) {
					target.style.backgroundColor = "color-mix(in oklab, var(--color-accent) 12%, transparent)";
				} else {
					target.style.animation = "gui-settings-target 1.6s ease-out";
				}
				window.setTimeout(() => {
					target.style.animation = "";
					target.style.backgroundColor = "";
				}, 1800);
				finish();
			}, 320);
		};
		timer = setTimeout(tick, 60);
		return () => {
			cancelled = true;
			if (timer) clearTimeout(timer);
		};
	}, [pendingSetting, activeSection]);
	// Settings search highlight: with an active query, imperatively mark the
	// matching setting rows inside the content area (.gui-settings-field for
	// hand-written sections, .gui-settings-row for schema-driven ones) and
	// scroll the first match into view — once per new query and once per
	// section switch, so further typing never re-scrolls and the pane can't
	// jitter. The class is applied outside React, keeping every section
	// component unaware of the search state.
	const prevSearchRef = useRef<{ q: string; section: SectionId | string }>({
		q: "",
		section: activeSection,
	});
	useEffect(() => {
		const content = settingsContentRef.current;
		if (!content) return;
		const q = settingsQuery.trim().toLowerCase();
		const prev = prevSearchRef.current;
		prevSearchRef.current = { q, section: activeSection };
		if (!q && !prev.q) return;
		content.querySelectorAll<HTMLElement>(".gui-settings-match").forEach(el => {
			el.classList.remove("gui-settings-match");
		});
		if (!q) return;
		// Restrict scan to the visible active keep-alive wrapper so up to 7
		// hidden settings tabs are never walked on every keystroke.
		const activeScope = content.querySelector<HTMLElement>(':scope > [data-settings-page-active="true"]') ?? content;
		const rows = Array.from(
			activeScope.querySelectorAll<HTMLElement>(".gui-settings-field, .gui-settings-row"),
		).filter(
			row => !row.closest("[aria-hidden='true'], [inert]") && (row.textContent ?? "").toLowerCase().includes(q),
		);
		rows.forEach(el => {
			el.classList.add("gui-settings-match");
		});
		const scroll = q !== prev.q || activeSection !== prev.section;
		if (scroll && rows.length > 0) {
			const reduced =
				document.documentElement.classList.contains("gui-motion-off") ||
				window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
			rows[0].scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
		}
	}, [settingsQuery, activeSection]);
	const {
		providers,
		apiProviders,
		custom,
		loginState,
		pendingLogins,
		login,
		logout,
		submitLoginInput,
		cancelLogin,
		reload: loadProviders,
	} = useProviderCatalog({ rpc, sessionId });
	// Content-boundary feather (transcript parity): the section content
	// scrolls inside the settings surface — the shared hook flips its
	// data-top-scroll / data-bottom-scroll mask attrs. (The nav column owns
	// its own scroller since the slot-replacement refactor.)
	const settingsContentRef = useRef<HTMLDivElement | null>(null);
	useScrollShadow(settingsContentRef);
	// The app sidebar's slot filler (app.tsx renders `.gui-settings-nav-slot`
	// while the settings shell is active; gui-window-drag.css makes it the
	// window band). The nav column portals into it so the shell shares the main
	// layout — discovered after mount because the slot div and this view land in
	// the SAME commit.
	const [navSlot, setNavSlot] = useState<HTMLElement | null>(null);
	useLayoutEffect(() => {
		setNavSlot(document.getElementById("gui-settings-nav-slot"));
	}, []);

	return (
		<div className="gui-settings-view">
			{/* No local topbar and no title in the shared GuiHeader (#W456): the
			 * resident header keeps instance pill / bell / window buttons only,
			 * while every tab paints its own large title at the top of its page
			 * content below (see the h2 rendered per section wrapper). */}
			<div className="flex min-h-0 flex-1">
				{/* Left navigation column — mounted into the app sidebar's slot
				 * (.gui-settings-nav-slot, rendered by app.tsx while the settings
				 * shell is active) so the settings shell shares the main layout
				 * geometry instead of floating a second column beside the session
				 * list (slot replacement, 2026-09-24). Falls back to inline
				 * rendering when no slot host exists (standalone/test mounts).
				 *
				 * The slot is the window band (gui-window-drag.css): it owns the
				 * strip above 返回 / 搜索, and the nav column marks itself `off` so
				 * the band never eats a click. */}
				{(() => {
					const nav = (
						<SettingsNav
							extTabs={extSettingsTabs}
							activeSection={activeSection}
							onSelect={id => setSection(id as SectionRequest)}
							onBack={onBack}
							query={settingsQuery}
							onQueryChange={setSettingsQuery}
							settingsRows={settingRows}
							onSelectRow={jumpToSetting}
							onOpenSession={onOpenSession}
							cwd={cwd ?? undefined}
							contributionsKnown={contributionsKnown}
							rpc={rpc}
						/>
					);
					return navSlot ? createPortal(nav, navSlot) : nav;
				})()}
				{/* Right column: the detail card floats over the same glassy
				 * backdrop as the nav (chat-surface parity; no divider line). */}
				<div className="gui-settings-main">
					<div className="gui-settings-surface">
						{/* Section switch is a display toggle between keep-alive
						 * pages (see visitedSections above): no remount, no reload
						 * flash; the active wrapper replays a short fade/rise enter
						 * (.gui-settings-page-enter) off the display none→shown edge.
						 * The scroller is this plain div; its height is the shell's
						 * fixed content height, so there is no height to morph. */}
						<div
							ref={settingsContentRef}
							className={`gui-settings-content${
								activeSection === "model" || activeSection === "skills" ? " gui-settings-content--fill" : ""
							}`}
							data-pending-setting={isBotDeepLink ? initialRow.key : undefined}
						>
							{/* Every page is plugin-owned now (PLUGIN_OWNED_SECTIONS in SettingsNav): a claimed page renders its contribution,
							 *  an unclaimed one has no nav row to land on. */}
							{mountedSections.map(id => {
								const tab = extTabFor(id);
								if (!tab) return null;
								const isActive = id === activeSection;
								const groupRequest =
									initialGroupRequest && initialGroupRequest.section === tab.id ? initialGroupRequest : null;
								// Fill pages (model/skills) size their internal panes with
								// flex:1/min-height:0 against the content column, so the
								// keep-alive wrapper must pass a bounded height down — a
								// plain block wrapper leaves the section root unbounded and
								// the surface clips it with no way to scroll.
								const isFill = id === "model" || id === "skills";
								return (
									<div
										key={id}
										className={isActive ? "gui-settings-page-enter" : undefined}
										data-settings-page-active={isActive ? "true" : undefined}
										hidden={!isActive}
										inert={!isActive || undefined}
										aria-hidden={!isActive || undefined}
										style={
											!isActive
												? { display: "none" }
												: isFill
													? { display: "flex", flexDirection: "column", flex: "1 1 auto", minHeight: 0 }
													: undefined
										}
									>
										<h2 className="gui-settings-page-title" data-settings-page-title={id}>
											{sectionLabel(id)}
										</h2>
										<SlotComponentMount
											item={tab}
											rpc={rpc}
											sessionId={sessionId}
											cwd={cwd ?? undefined}
											onOpenSession={onOpenSession}
											onApplyPrompt={applyPrompt}
											onCreateChat={onCreateChat}
											settingsSection={{
												id: tab.id ?? "",
												close: onBack,
												...(groupRequest
													? {
															group: groupRequest.group,
															groupNonce: groupRequest.nonce,
														}
													: {}),
											}}
										/>
									</div>
								);
							})}
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}

/** Accent preset → swatch color (display tints readable on both schemes;
 *  the tokens own the real values: brand = gold #d9a441). */

export default SettingsView;
