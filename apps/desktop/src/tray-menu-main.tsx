/**
 * Tray menu window entry (tray-menu.html) — the self-drawn tray menu on
 * every platform (tray.cjs routes win32+darwin here; the native Menu is
 * classic Win32 chrome / unthemeable). The root pane is a solid
 * self-drawn surface (ultrathick step everywhere): the see-through
 * transparent-window experiment was reverted because the DWM frame
 * insets nested visibly inside the pane rim on real windows. Native
 * platforms run the opaque window branch (macOS popover vibrancy /
 * Win11 acrylic under the pane); Windows 10 / Linux use the
 * transparent per-pixel fallback with the same solid pane.
 *
 * The main process owns the window + positioning; this renderer only
 * paints. Snapshot state arrives over IPC (same payload the native menu
 * consumed: sessions, approvals, usage+plans); actions round-trip through
 * the same tray onAction switch in main.cjs.
 *
 * The window height follows content (main.cjs clamps the report): the
 * header and footer stay pinned and the middle (approvals + sessions +
 * usage) scrolls internally only once content outgrows the cap.
 */

import { ensureLiquidGlass, useLocale } from "@musepi/client-core";
import { botFace } from "@musepi/client-core/src/lib/bot-face";
import { THEME_BOOT_CACHE_KEY, type ThemeBootCache } from "@musepi/client-core/src/lib/theme";
import {
	fmtQuotaDuration,
	formatQuotaPercent,
	QUOTA_DISPLAY_MODE_CHANGED_EVENT,
	QUOTA_DISPLAY_MODE_KEY,
	type QuotaDisplayMode,
	quotaReportKey,
	type QuotaReportSource,
	quotaUsedFraction,
	readQuotaDisplayMode,
	reportAccountLabel,
	reportDisplayName,
	reportPlanLabel,
	reportSourceOf,
	sortReportsByUrgency,
	type UsageReportView,
} from "@musepi/client-core/src/lib/usage-quota-store";
import { useScrollShadow } from "@musepi/client-core/src/lib/use-scroll-shadow";
import type { OrbState } from "@musepi/client-core/src/vendor/thinking-orbs";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import { AppWindow, MessageSquare, Plus, Power, RotateCw, Settings } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { t } from "./i18n/index.js";
import { mountSpatialLightListener } from "./lib/visual-effects";

// Theme tokens first — the tray window renders without them today, so every
// var(--color-*) (text, borders, the unified scrollbar thumb) falls back to
// unstyled defaults.
import "@musepi/client-core/src/styles/liquid-glass.css";
import "@musepi/client-core/src/styles/tokens.css";
import "./styles/gui-overlay-lite.css";
import "./styles/gui-pet.css";
import "./styles/gui-taskcenter.css";
import "@musepi/client-core/src/styles/overlay-fallback.css";

interface TrayAccount {
	label: string;
	used: number;
	limit?: number;
	fraction: number;
	resetsIn?: number;
}
interface TrayWindow {
	label: string;
	windowLabel?: string;
	accounts: TrayAccount[];
}
interface TrayAccountReport {
	provider: string;
	plan?: string;
	windows: TrayWindow[];
}

/** One recent-Bot row as the daemon projects it (`tray-bots.ts`): the
 *  state word is already resolved — the tray only renders it. */
interface TrayBot {
	id: string;
	name: string;
	title?: string;
	state: "waiting" | "working" | "unread" | "idle";
	sessionId?: string;
	avatar?: string;
	color?: string;
	mascotFaceColor?: "white" | "black";
	material?: "fluffy" | "matte" | "metallic" | "bead";
	defaultMood?: string;
	photoSrc?: string;
	updatedAt?: string;
}

export interface TraySnapshot {
	sessions?: { id: string; title?: string; timestamp?: string; updatedAt?: string; paused?: boolean }[];
	bots?: TrayBot[];
	activeCount?: number;
	approvals?: { id: string; sessionId: string; tool: string; prompt: string }[];
	usage?: {
		totalTokens?: number;
		totalCost?: number;
		topModels?: { name: string; cost: number }[];
		reports?: UsageReportView[];
		plans?: { provider: string; label: string }[];
		accounts?: TrayAccountReport[];
	};
}

interface TrayMenuBridge {
	onSnapshot(cb: (s: TraySnapshot) => void): () => void;
	action(type: string, params?: Record<string, unknown>): void;
}

// preload exposes the bridge as window.electronAPI.trayMenu (NOT a top-level
// window.trayMenu — contextBridge namespaces everything under electronAPI).
// Cross-realm boundary: narrow with `in`, then cast to the bridge shape.
function resolveTrayApi(): TrayMenuBridge | undefined {
	const api = (window as unknown as Record<string, unknown>).electronAPI;
	if (api && typeof api === "object" && "trayMenu" in api) return api.trayMenu as TrayMenuBridge;
	return undefined;
}
const trayApi = resolveTrayApi();

/** Compact relative time (same style as the native menu). */
function timeLabel(iso?: string): string {
	if (!iso) return "";
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "";
	const diff = Date.now() - d.getTime();
	if (diff < 60_000) return t("transcript.justNow");
	if (diff < 3_600_000) return t("transcript.minAgoWithCount", { count: String(Math.floor(diff / 60_000)) });
	if (diff < 86_400_000) return t("transcript.hAgoWithCount", { count: String(Math.floor(diff / 3_600_000)) });
	return `${d.getMonth() + 1}/${d.getDate()}`;
}

/** The face ids this build can draw — the same set the bot lane offers. */
const FACE_IDS: readonly string[] = AVATAR_PRESETS.map(preset => preset.id);

/** Tray state → orb expression (the bot lane's rule: unread holds the
 *  just-finished-a-reply `composing` face; waiting parks at `waiting`). */
function botOrbState(state: TrayBot["state"]): OrbState {
	switch (state) {
		case "waiting":
			return "waiting";
		case "working":
			return "working";
		case "unread":
			return "composing";
		default:
			return "listening";
	}
}

/** The DS tray's row grammar, localized: an active bot carries the `•`
 *  marker, waiting/working also name their state; unread is the marker
 *  alone, idle is plain. (`formatBotMenuItem` in the reference tray.) */
function botStateTag(state: TrayBot["state"]): string {
	switch (state) {
		case "waiting":
			return t("general.botTrayWaiting");
		case "working":
			return t("general.botTrayWorking");
		default:
			return "";
	}
}

function formatTokens(n?: number): string {
	if (n === undefined || !Number.isFinite(n)) return "0";
	if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
	if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
	return String(n);
}

// ── Usage model: unified reports first, legacy accounts fallback ────────
// Newer daemons attach the normalized `UsageReportView[]` returned by
// `UsageService.reports()` (builtin OAuth + local CLI quotas). Older
// snapshots without `reports` fall back to the legacy provider-grouped
// `accounts` projection.

/** One limit-window row inside a provider group; `cells` hold the
 *  credentials contributing to this window (worst drives the bar). */
interface UsageWindowRow {
	label: string;
	windowLabel?: string;
	cells: { cred: string; acct: TrayAccount }[];
}
interface UsageCardRow {
	key: string;
	provider: string;
	displayName: string;
	plan?: string;
	source?: QuotaReportSource;
	account?: string;
	stale?: boolean;
	windows: UsageWindowRow[];
}

function sourceBadgeLabel(source: QuotaReportSource, isZh: boolean): string {
	return source === "local-cli" ? (isZh ? "本地 CLI" : "Local CLI") : isZh ? "内置" : "Built-in";
}

function buildUsageRowsFromReports(reports: readonly UsageReportView[], nowMs: number): UsageCardRow[] {
	const sorted = sortReportsByUrgency(reports);
	const rows: UsageCardRow[] = [];
	for (const [ri, report] of sorted.entries()) {
		const displayName = reportDisplayName(report);
		const plan = reportPlanLabel(report) ?? undefined;
		const account = reportAccountLabel(report) ?? undefined;
		const source = reportSourceOf(report);
		const stale = report.metadata?.stale === true;
		const windows = new Map<string, UsageWindowRow>();
		for (const limit of report.limits ?? []) {
			const fraction = quotaUsedFraction(limit);
			if (fraction === null) continue;
			const windowId = limit.window?.id ?? limit.scope?.windowId ?? "default";
			const windowLabel = limit.window?.label ?? (windowId !== "default" ? windowId : undefined);
			const key = `${limit.label}|${windowId}`;
			const row = windows.get(key) ?? { label: limit.label, windowLabel, cells: [] };
			const resetsIn =
				typeof limit.window?.resetsAt === "number" &&
				Number.isFinite(limit.window.resetsAt) &&
				limit.window.resetsAt > nowMs
					? limit.window.resetsAt - nowMs
					: undefined;
			row.cells.push({
				cred: account ?? limit.scope?.accountId ?? displayName,
				acct: {
					label: account ?? limit.scope?.accountId ?? displayName,
					used: limit.amount?.used ?? Math.round(fraction * 100),
					...(limit.amount?.limit !== undefined ? { limit: limit.amount.limit } : {}),
					fraction,
					...(resetsIn !== undefined ? { resetsIn } : {}),
				},
			});
			windows.set(key, row);
		}
		const windowRows = [...windows.values()].filter(row => row.cells.length > 0);
		if (windowRows.length === 0) continue;
		rows.push({
			key: quotaReportKey(report, ri),
			provider: report.provider,
			displayName,
			...(plan && plan.toLowerCase() !== displayName.toLowerCase() ? { plan } : {}),
			source,
			...(account && account.toLowerCase() !== displayName.toLowerCase() ? { account } : {}),
			...(stale ? { stale: true } : {}),
			windows: windowRows,
		});
	}
	return rows;
}

/** Sum of all credential fractions — legacy fallback ordering. */
function providerPressure(row: UsageCardRow): number {
	return row.windows.reduce(
		(sum, w) => sum + w.cells.reduce((s, c) => s + (Number.isFinite(c.acct.fraction) ? c.acct.fraction : 0), 0),
		0,
	);
}

function buildUsageRows(accounts: TrayAccountReport[]): UsageCardRow[] {
	const byProvider = new Map<string, TrayAccountReport[]>();
	for (const report of accounts) {
		const list = byProvider.get(report.provider) ?? [];
		list.push(report);
		byProvider.set(report.provider, list);
	}
	const rows: UsageCardRow[] = [];
	for (const [provider, reports] of byProvider) {
		// Merge windows across credentials by (label, windowLabel), keeping
		// first-seen order; each credential contributes one entry.
		const windows = new Map<string, UsageWindowRow>();
		for (const report of reports) {
			for (const win of report.windows ?? []) {
				const key = `${win.label}|${win.windowLabel ?? ""}`;
				const row = windows.get(key) ?? { label: win.label, windowLabel: win.windowLabel, cells: [] };
				for (const acct of (win.accounts ?? []).slice(0, 4)) {
					row.cells.push({ cred: acct.label || provider, acct });
				}
				windows.set(key, row);
			}
		}
		const windowRows = [...windows.values()]
			.map(row => ({ ...row, cells: row.cells.slice(0, 4) }))
			.filter(row => row.cells.length > 0);
		if (windowRows.length === 0) continue;
		const plan = reports.map(r => r.plan).find(p => typeof p === "string" && p) ?? undefined;
		rows.push({
			key: `legacy:${provider}`,
			provider,
			displayName: provider,
			...(plan && plan.toLowerCase() !== provider.toLowerCase() ? { plan } : {}),
			windows: windowRows,
		});
	}
	return rows.sort((a, b) => providerPressure(a) - providerPressure(b) || a.provider.localeCompare(b.provider));
}

function barClass(fraction: number): string {
	if (fraction > 0.9) return "gui-tray-menu__limit-bar gui-tray-menu__limit-bar--hot";
	if (fraction > 0.7) return "gui-tray-menu__limit-bar gui-tray-menu__limit-bar--warn";
	return "gui-tray-menu__limit-bar";
}

function barWidth(fraction: number): string {
	return `${Math.min(100, Math.max(2, fraction * 100))}%`;
}

export function Menu({ snap }: { snap: TraySnapshot }): ReactNode {
	const locale = useLocale();
	const isZh = locale.toLowerCase().startsWith("zh");
	const [displayMode, setDisplayMode] = useState<QuotaDisplayMode>(readQuotaDisplayMode);
	useEffect(() => {
		const syncMode = (): void => setDisplayMode(readQuotaDisplayMode());
		const onStorage = (event: StorageEvent): void => {
			if (!event.key || event.key === QUOTA_DISPLAY_MODE_KEY) syncMode();
		};
		window.addEventListener("storage", onStorage);
		window.addEventListener(QUOTA_DISPLAY_MODE_CHANGED_EVENT, syncMode);
		return () => {
			window.removeEventListener("storage", onStorage);
			window.removeEventListener(QUOTA_DISPLAY_MODE_CHANGED_EVENT, syncMode);
		};
	}, []);
	// Shared scroll-edge feather: the middle area fades where content hides
	// beyond it (same mechanism as every app list), instead of hard-cutting
	// the last row against the footer border.
	const scrollRef = useRef<HTMLDivElement>(null);
	useScrollShadow(scrollRef);
	const rootRef = useRef<HTMLDivElement>(null);
	// Content-sized window height: report the NATURAL content height (head +
	// scroller content + footer) and let the main process resize the fixed
	// 440px window to fit, bottom-anchored. Short content (the common tray
	// glance) no longer leaves a void; long content caps at 440 and the
	// middle scrolls. The scroller height is measured from the children's
	// occupied span, which is window-size independent — a scroll-height
	// read would just echo the stretched client height whenever the
	// content fits, so the window could never shrink.
	useEffect(() => {
		const root = rootRef.current;
		const scroller = scrollRef.current;
		if (!root || !scroller) return;
		let frame = 0;
		const report = (): void => {
			const head = root.querySelector<HTMLElement>(".gui-tray-menu__head");
			const foot = root.querySelector<HTMLElement>(".gui-tray-menu__foot");
			const styles = getComputedStyle(root);
			const padding = parseFloat(styles.paddingTop) + parseFloat(styles.paddingBottom);
			const gaps = parseFloat(styles.rowGap || "0") * 2;
			// Occupied span inside the scroller: first child top to last
			// child bottom, plus their outer margins (safe direction —
			// at most a few px tall, never clipped).
			let contentH = 0;
			const kids = scroller.children;
			if (kids.length > 0) {
				const first = kids[0] as HTMLElement;
				const last = kids[kids.length - 1] as HTMLElement;
				contentH =
					last.offsetTop +
					last.offsetHeight -
					first.offsetTop +
					parseFloat(getComputedStyle(first).marginTop) +
					parseFloat(getComputedStyle(last).marginBottom);
			}
			const natural = Math.ceil(padding + (head?.offsetHeight ?? 0) + contentH + (foot?.offsetHeight ?? 0) + gaps);
			trayApi?.action("set-size", { height: Math.min(440, Math.max(180, natural)) });
		};
		const schedule = (): void => {
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(report);
		};
		const ro = new ResizeObserver(schedule);
		ro.observe(scroller);
		const mo = new MutationObserver(schedule);
		mo.observe(root, { childList: true, subtree: true, characterData: true });
		report();
		return () => {
			cancelAnimationFrame(frame);
			ro.disconnect();
			mo.disconnect();
		};
	}, []);
	const sessions = Array.isArray(snap.sessions) ? snap.sessions : [];
	const bots = Array.isArray(snap.bots) ? snap.bots : [];
	const approvals = Array.isArray(snap.approvals) ? snap.approvals : [];
	const usage = snap.usage && typeof snap.usage === "object" ? snap.usage : null;
	const active = Number.isFinite(snap.activeCount) ? (snap.activeCount ?? 0) : 0;
	const usageRows =
		Array.isArray(usage?.reports) && usage.reports.length > 0
			? buildUsageRowsFromReports(usage.reports, Date.now())
			: usage?.accounts
				? buildUsageRows(usage.accounts)
				: [];

	return (
		<div ref={rootRef} className="gui-tray-menu gui-liquid-glass gui-pane-ultrathick">
			<header className="gui-tray-menu__head">
				<span className="gui-tray-menu__brand">MusePi</span>
				{active > 0 && (
					<span className="gui-tray-menu__live">
						<span className="gui-tray-menu__live-dot" aria-hidden="true" />
						{t("general.sessionsActiveWithCount", { count: String(active) })}
					</span>
				)}
			</header>

			<div ref={scrollRef} className="gui-tray-menu__scroll gui-fade-scroll">
				{approvals.length > 0 && (
					<section className="gui-tray-menu__section gui-tray-menu__section--alert">
						<div className="gui-tray-menu__sec-title">{t("settings.needsYourAttention")}</div>
						{approvals.slice(0, 10).map(a => (
							<div key={a.id} className="gui-tray-menu__approval">
								<div className="gui-tray-menu__approval-text">
									<span className="gui-tray-menu__approval-tool">{a.tool}</span>
									<span className="gui-tray-menu__approval-prompt">{a.prompt}</span>
								</div>
								<div className="gui-tray-menu__approval-actions">
									<button
										type="button"
										className="gui-tray-menu__approve"
										onClick={() =>
											trayApi?.action("respond-approval", {
												id: a.id,
												sessionId: a.sessionId,
												approved: true,
											})
										}
									>
										{t("settings.allowOnce")}
									</button>
									<button
										type="button"
										onClick={() =>
											trayApi?.action("respond-approval", {
												id: a.id,
												sessionId: a.sessionId,
												approved: true,
												remember: true,
												// The policy key for the persisted
												// "always allow" rule (see main.cjs).
												tool: a.tool,
											})
										}
									>
										{t("settings.alwaysAllow")}
									</button>
									<button
										type="button"
										className="gui-tray-menu__deny"
										onClick={() =>
											trayApi?.action("respond-approval", {
												id: a.id,
												sessionId: a.sessionId,
												approved: false,
											})
										}
									>
										{t("tools.deny")}
									</button>
								</div>
							</div>
						))}
					</section>
				)}

				{bots.length > 0 && (
					<section className="gui-tray-menu__section">
						<div className="gui-tray-menu__sec-title">{t("general.recentBots")}</div>
						{bots.slice(0, 8).map(b => {
							const face = botFace(b, FACE_IDS);
							const tag = botStateTag(b.state);
							return (
								<button
									type="button"
									key={b.id}
									className="gui-tray-menu__bot"
									onClick={() => trayApi?.action("focus-bot", { botId: b.id, sessionId: b.sessionId })}
								>
									<span className="gui-tray-menu__bot-face" aria-hidden="true">
										<AgentAvatar
											state={botOrbState(b.state)}
											size={24}
											preset={face.preset}
											seed={face.seed}
											style={face.style}
											tint={b.color}
											ink={face.faceColor}
											material={face.material}
											pinnedMood={b.defaultMood}
											photoSrc={b.photoSrc}
										/>
									</span>
									<span className="gui-tray-menu__bot-text">
										{b.state !== "idle" && (
											<span className="gui-tray-menu__bot-marker" aria-hidden="true">
												•
											</span>
										)}
										<span className="gui-tray-menu__bot-name">{b.name}</span>
										{b.title && <span className="gui-tray-menu__bot-role">· {b.title}</span>}
										{tag && <span className="gui-tray-menu__bot-state">· {tag}</span>}
									</span>
								</button>
							);
						})}
					</section>
				)}

				<section className="gui-tray-menu__section">
					<div className="gui-tray-menu__sec-title">{t("general.recentSessions")}</div>
					{sessions.length === 0 ? (
						<div className="gui-tray-menu__empty">{t("transcript.noSessionsYet")}</div>
					) : (
						sessions.slice(0, 4).map(s => (
							<button
								type="button"
								key={s.id}
								className="gui-tray-menu__session"
								onClick={() => trayApi?.action("focus-session", { sessionId: s.id })}
							>
								{s.paused && <span className="gui-tray-menu__session-dot" aria-hidden="true" />}
								<span className="gui-tray-menu__session-title">
									{s.title || t("transcript.untitledSession")}
								</span>
								<span className="gui-tray-menu__session-meta">{timeLabel(s.updatedAt ?? s.timestamp)}</span>
							</button>
						))
					)}
				</section>

				{usage && (
					<section className="gui-tray-menu__section">
						<div className="gui-tray-menu__sec-title">{t("tools.usage")}</div>
						{usageRows.length > 0 && ((usage.totalTokens ?? 0) > 0 || (usage.totalCost ?? 0) > 0) && (
							<div className="gui-tray-menu__totals">
								<span>Token {formatTokens(usage.totalTokens)}</span>
								<span className="gui-tray-menu__totals-sep">·</span>
								<span>${(Number.isFinite(usage.totalCost) ? usage.totalCost! : 0).toFixed(4)}</span>
							</div>
						)}
						{usageRows.length === 0 ? (
							<div className="gui-tray-menu__empty">{t("general.noUsageData")}</div>
						) : (
							usageRows.map(row => (
								<div key={row.key} className="gui-tray-menu__provider" data-quota-source={row.source}>
									<div className="gui-tray-menu__provider-head">
										<span className="gui-tray-menu__provider-name">{row.displayName}</span>
										<span className="gui-tray-menu__provider-badges">
											{row.plan && <span className="gui-tray-menu__account-plan">{row.plan}</span>}
											{row.source && (
												<span className="gui-tray-menu__source-chip" data-source={row.source}>
													{sourceBadgeLabel(row.source, isZh)}
												</span>
											)}
											{row.stale && (
												<span
													className="gui-tray-menu__stale-chip"
													title={isZh ? "最近刷新失败，显示缓存结果" : "Showing cached data"}
												>
													{isZh ? "缓存" : "Cached"}
												</span>
											)}
										</span>
									</div>
									{row.account && (
										<div className="gui-tray-menu__provider-account" title={row.account}>
											{row.account}
										</div>
									)}
									{row.windows.map((w, wi) => {
										// One bar per window: the worst credential drives it
										// (the binding constraint), every credential stays in
										// the row's title detail. The old per-credential
										// columns + aggregate column turned the tray into a
										// data dump that scrolled under its own scrollbar.
										const worst = w.cells.reduce(
											(best, c) => (c.acct.fraction > best.acct.fraction ? c : best),
											w.cells[0]!,
										);
										const usedFrac = Number.isFinite(worst.acct.fraction) ? worst.acct.fraction : 0;
										const pctText =
											formatQuotaPercent(usedFrac, displayMode)?.text ?? `${Math.round(usedFrac * 100)}%`;
										const detail = w.cells
											.map(
												c =>
													`${c.cred}: ${formatQuotaPercent(c.acct.fraction, displayMode)?.text ?? `${Math.round(c.acct.fraction * 100)}%`}`,
											)
											.join(" · ");
										const windowKey = `${w.label}|${w.windowLabel ?? ""}`;
										const showMetaCred = !row.account || worst.cred !== row.account;
										const metaParts = [
											...(showMetaCred ? [worst.cred] : []),
											...(worst.acct.resetsIn !== undefined && worst.acct.resetsIn > 0
												? [fmtQuotaDuration(worst.acct.resetsIn)]
												: []),
										];
										return (
											<div key={`${windowKey}|${wi}`} className="gui-tray-menu__win" title={detail}>
												<div className="gui-tray-menu__win-head">
													<span className="gui-tray-menu__win-label">
														{w.label}
														{w.windowLabel &&
														w.windowLabel !== w.label &&
														!w.label.toLowerCase().includes(w.windowLabel.toLowerCase())
															? ` (${w.windowLabel})`
															: ""}
													</span>
													<span className="gui-tray-menu__win-pct">
														{displayMode === "remaining" && (
															<span className="gui-tray-menu__win-mode">{isZh ? "剩余" : "left"} </span>
														)}
														{pctText}
													</span>
												</div>
												<div className="gui-tray-menu__limit-track">
													<div className={barClass(usedFrac)} style={{ width: barWidth(usedFrac) }} />
												</div>
												{metaParts.length > 0 && (
													<div className="gui-tray-menu__win-meta">{metaParts.join(" · ")}</div>
												)}
											</div>
										);
									})}
								</div>
							))
						)}
					</section>
				)}
			</div>

			<footer className="gui-tray-menu__foot">
				<div className="gui-tray-menu__foot-row">
					<button
						type="button"
						className="gui-tray-menu__foot-primary"
						onClick={() => trayApi?.action("show-main-window")}
					>
						<AppWindow size={13} aria-hidden="true" />
						<span>{t("shell.showMainWindow")}</span>
					</button>
					<button type="button" onClick={() => trayApi?.action("new-session")}>
						<Plus size={13} aria-hidden="true" />
						<span>{t("settings.newSession")}</span>
					</button>
					<button type="button" onClick={() => trayApi?.action("mini-chat")}>
						<MessageSquare size={13} aria-hidden="true" />
						<span>{t("general.miniChat")}</span>
					</button>
				</div>
				<div className="gui-tray-menu__foot-row">
					<button
						type="button"
						onClick={() => trayApi?.action("reload-main-window")}
						title={t("general.reloadInterface")}
					>
						<RotateCw size={13} aria-hidden="true" />
						<span>{t("general.reloadInterface")}</span>
					</button>
					<button type="button" onClick={() => trayApi?.action("open-settings")} title="Ctrl+,">
						<Settings size={13} aria-hidden="true" />
						<span>{t("settings.settings")}</span>
					</button>
					<button type="button" className="gui-tray-menu__foot-quit" onClick={() => trayApi?.action("quit")}>
						<Power size={13} aria-hidden="true" />
						<span>{t("shell.quit")}</span>
					</button>
				</div>
			</footer>
		</div>
	);
}

const VALID_TRAY_ACCENTS = new Set(["theme", "brand", "mono", "ocean", "jade", "custom"]);
const DYNAMIC_THEME_PREFIXES = ["plugin:", "user:", "pair:"] as const;
const appliedTrayThemeVars = new Set<string>();

function readTrayStorageItem(storage: Pick<Storage, "getItem">, key: string, legacyKey?: string): string | null {
	try {
		return storage.getItem(key) ?? (legacyKey ? storage.getItem(legacyKey) : null);
	} catch {
		return null;
	}
}

function readTrayBootCache(storage: Pick<Storage, "getItem">): ThemeBootCache | null {
	try {
		const raw = storage.getItem(THEME_BOOT_CACHE_KEY);
		if (!raw) return null;
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object") return null;
		const rec = parsed as Record<string, unknown>;
		if (rec.scheme !== "light" && rec.scheme !== "dark") return null;
		if (typeof rec.uiTheme !== "string" || !rec.uiTheme.trim()) return null;
		const vars: Record<string, string> = {};
		if (rec.vars && typeof rec.vars === "object" && !Array.isArray(rec.vars)) {
			for (const [k, v] of Object.entries(rec.vars as Record<string, unknown>)) {
				if (k.startsWith("--") && typeof v === "string" && v.trim()) vars[k] = v.trim();
			}
		}
		return {
			scheme: rec.scheme,
			uiTheme: rec.uiTheme.trim(),
			uiThemeId: typeof rec.uiThemeId === "string" && rec.uiThemeId.trim() ? rec.uiThemeId.trim() : undefined,
			accent:
				typeof rec.accent === "string" && VALID_TRAY_ACCENTS.has(rec.accent)
					? (rec.accent as ThemeBootCache["accent"])
					: "theme",
			contrast: rec.contrast === "strong" ? "strong" : undefined,
			vars,
		};
	} catch {
		return null;
	}
}

/** Sync scheme, UI theme, accent, contrast, and cached inline CSS vars from
 *  shared localStorage onto the tray document root so the frosted tray matches
 *  the active main-window theme immediately on open and across updates. */
export function syncTrayThemeFromStorage(
	root: HTMLElement = document.documentElement,
	storage: Pick<Storage, "getItem"> | null = typeof localStorage === "undefined" ? null : localStorage,
): void {
	const pref = storage ? readTrayStorageItem(storage, "musepi.theme.preference.v1", "omp-collab-theme") : null;
	const sysDark = typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)")?.matches;
	const scheme = pref === "light" || pref === "dark" ? pref : sysDark ? "dark" : "light";
	root.dataset.theme = scheme;
	root.dataset.colorScheme = scheme;
	root.style.colorScheme = scheme;

	for (const name of appliedTrayThemeVars) {
		root.style.removeProperty(name);
	}
	appliedTrayThemeVars.clear();

	if (!storage) return;

	const storedAccent = readTrayStorageItem(storage, "musepi.theme.accent.v1", "omp-collab-accent");
	const storedContrast = readTrayStorageItem(storage, "musepi.theme.strong-contrast.v1");
	const cache = readTrayBootCache(storage);

	if (cache && cache.scheme === scheme) {
		root.dataset.uiTheme = cache.uiTheme;
		if (cache.uiThemeId) root.dataset.uiThemeId = cache.uiThemeId;
		else delete root.dataset.uiThemeId;
		const resolvedAccent = storedAccent && VALID_TRAY_ACCENTS.has(storedAccent) ? storedAccent : cache.accent;
		root.dataset.accent = resolvedAccent;
		if (storedContrast === "1" || (storedContrast === null && cache.contrast === "strong")) {
			root.dataset.contrast = "strong";
		} else {
			delete root.dataset.contrast;
		}
		for (const [name, value] of Object.entries(cache.vars)) {
			root.style.setProperty(name, value);
			appliedTrayThemeVars.add(name);
		}
		return;
	}

	const unifiedMode = readTrayStorageItem(
		storage,
		"musepi.theme.ui-unified-mode.v1",
		"omp-collab-ui-theme-unified-mode",
	);
	const rawUiTheme =
		unifiedMode === "1"
			? readTrayStorageItem(storage, "musepi.theme.ui-unified.v1", "omp-collab-ui-theme-unified")
			: scheme === "light"
				? readTrayStorageItem(storage, "musepi.theme.ui-light.v1", "omp-collab-ui-theme-light")
				: readTrayStorageItem(storage, "musepi.theme.ui-dark.v1", "omp-collab-ui-theme-dark");
	const trimmedUiTheme = rawUiTheme?.trim() || "default";
	const isDynamic = DYNAMIC_THEME_PREFIXES.some(prefix => trimmedUiTheme.startsWith(prefix));
	root.dataset.uiTheme = isDynamic ? "default" : trimmedUiTheme;
	delete root.dataset.uiThemeId;
	root.dataset.accent = storedAccent && VALID_TRAY_ACCENTS.has(storedAccent) ? storedAccent : "theme";
	if (storedContrast === "1") root.dataset.contrast = "strong";
	else delete root.dataset.contrast;
}

function TrayMenuApp(): ReactNode {
	const [snap, setSnap] = useState<TraySnapshot>({});
	useEffect(() => {
		syncTrayThemeFromStorage();
		const onStorage = (): void => syncTrayThemeFromStorage();
		window.addEventListener("storage", onStorage);
		const off = trayApi?.onSnapshot(s => {
			syncTrayThemeFromStorage();
			setSnap(s);
		});
		return () => {
			window.removeEventListener("storage", onStorage);
			off?.();
		};
	}, []);
	return <Menu snap={snap} />;
}

// Arm the liquid-glass warp layers for the root pane (the tray window is
// a full-window surface; without enhancement it keeps tint+rim only).
// Self-mount only in the real tray window (marked root); probe scenarios
// import `Menu` directly without this entry side effect.
if (document.querySelector("[data-tray-menu-root]")) {
	syncTrayThemeFromStorage();
	if (typeof window.matchMedia === "function") {
		const mq = window.matchMedia("(prefers-color-scheme: dark)");
		mq.addEventListener?.("change", () => syncTrayThemeFromStorage());
	}
	ensureLiquidGlass();
	mountSpatialLightListener();
	createRoot(document.getElementById("root")!).render(<TrayMenuApp />);
}
