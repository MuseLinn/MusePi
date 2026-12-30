import type { RpcClient } from "@musepi/client-core";
import {
	DARK_THEME_PRESETS,
	LIGHT_THEME_PRESETS,
	t,
	useThemeCatalog,
	useUiThemePreferences,
} from "@musepi/client-core";
import {
	getLocalAgentUpdatesController,
	type LocalAgentUpdatesSnapshot,
	visibleCliUpdateRows,
} from "@musepi/client-core/src/lib/local-agent-updates-store";
import { resolveThemePresetLabel } from "@musepi/client-core/src/lib/theme-preset-labels";
import { UPDATE_ERROR_BODY_KEYS } from "@musepi/client-core/src/lib/update-ux";
import {
	getUsageQuotaController,
	reportDisplayName,
	reportUrgencyFraction,
	type UsageQuotaSnapshot,
} from "@musepi/client-core/src/lib/usage-quota-store";
import { Button, Icon, type IconName } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { getUpdateState, onUpdateState, type UpdaterState } from "../../lib/electron";

/** The members this contribution renders with; declared here so the plugin
 *  depends on what it uses, not on the host's whole slot interface. */
interface SlotProps {
	rpc?: RpcClient | null;
	cwd?: string;
}

interface MemoryStatusResponse {
	id: string;
	status: { backend: string; active: boolean; projectLessons?: number; globalLessons?: number };
}

interface ConnectorRow {
	id?: string;
	name?: string;
	status: string;
}

interface ModelRow {
	providerLabel?: string;
	provider?: string;
}

interface BotRow {
	name?: string;
}

interface AttentionItem {
	key: string;
	icon: string;
	title: string;
	body?: string;
	actionLabel?: string;
	onAction(): void;
}

/** Last-7-days usage slice (`stats.dashboard` range 7d, read without a sync:
 *  this is a glance card, the usage page owns the synced numbers). */
interface UsageWeek {
	overall: {
		totalInputTokens: number;
		totalOutputTokens: number;
		totalCacheReadTokens: number;
		totalCacheWriteTokens: number;
	};
	timeSeries: Array<{ timestamp: number; tokens: number }>;
}

function openSection(section: string): void {
	window.dispatchEvent(new CustomEvent("musepi-gui-open-settings-section", { detail: section }));
}

function openUpdateDialog(): void {
	window.dispatchEvent(new CustomEvent("musepi-open-update"));
}

/** Compact K/M/B token counts — the usage page's formatter (1 decimal).
 *  The central fmtTokens rounds differently (2 decimals); the glance cards
 *  follow dsbot's one-decimal read, so the shape is kept locally. */
function fmtCompact(n: number): string {
	if (!Number.isFinite(n)) return "—";
	const abs = Math.abs(n);
	if (abs >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
	if (abs >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
	if (abs >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
	return String(Math.round(n));
}

const MAX_CHIPS = 3;
const NOOP_SUBSCRIBE = (): (() => void) => () => {};
const EMPTY_CLI_UPDATES: LocalAgentUpdatesSnapshot = {
	rows: [],
	loaded: false,
	checking: false,
	error: null,
	dismissed: {},
	hidden: {},
};
const EMPTY_QUOTA_SNAPSHOT: UsageQuotaSnapshot = {
	data: null,
	routeQuotas: {},
	routeLoading: {},
	loading: false,
	refreshing: false,
	error: null,
	fromPersistence: false,
};
const RELOGIN_WARN_MS = 48 * 60 * 60_000;

/** Distinct provider labels in first-seen order (model-row order is the
 *  registry's grouping order, which is also the picker's). */
function chipsOf(values: string[]): string[] {
	const seen: string[] = [];
	for (const v of values) {
		if (v && !seen.includes(v)) seen.push(v);
	}
	const head = seen.slice(0, MAX_CHIPS);
	if (seen.length > MAX_CHIPS) head.push(`+${seen.length - MAX_CHIPS}`);
	return head;
}

/**
 * Settings overview (DS Bot Overview-console parity): the pane's landing
 * page. Attention items are derived live from the surfaces that already
 * report state (updater, memory backend, model availability, connector
 * health); below them, rich glance cards (dsbot's model/connect/usage/
 * appearance cards) carry the facts behind each number — provider and bot
 * names, the lesson split, seven-day token bars — and navigate whole to
 * their owning section. Read-only — fixes happen on the owning surfaces.
 */
export default function OverviewSettingsPage({ rpc, cwd }: SlotProps): ReactNode {
	const [memory, setMemory] = useState<MemoryStatusResponse | null>(null);
	const [botNames, setBotNames] = useState<string[] | null>(null);
	const [connectors, setConnectors] = useState<{ total: number; connected: number; names: string[] } | null>(null);
	const [modelRows, setModelRows] = useState<ModelRow[] | null>(null);
	const [week, setWeek] = useState<UsageWeek | null>(null);
	const [upd, setUpd] = useState<UpdaterState | null>(null);
	const cliUpdatesCtrl = rpc ? getLocalAgentUpdatesController(rpc) : null;
	const subscribeCliUpdates = useCallback(
		(listener: () => void) => (cliUpdatesCtrl ? cliUpdatesCtrl.subscribe(listener) : NOOP_SUBSCRIBE()),
		[cliUpdatesCtrl],
	);
	const getCliUpdatesSnap = useCallback(
		() => (cliUpdatesCtrl ? cliUpdatesCtrl.getSnapshot() : EMPTY_CLI_UPDATES),
		[cliUpdatesCtrl],
	);
	const cliUpdates = useSyncExternalStore(subscribeCliUpdates, getCliUpdatesSnap, getCliUpdatesSnap);
	const quotaCtrl = rpc ? getUsageQuotaController(rpc) : null;
	const subscribeQuota = useCallback(
		(listener: () => void) => (quotaCtrl ? quotaCtrl.subscribe(listener) : NOOP_SUBSCRIBE()),
		[quotaCtrl],
	);
	const getQuotaSnap = useCallback(() => (quotaCtrl ? quotaCtrl.getSnapshot() : EMPTY_QUOTA_SNAPSHOT), [quotaCtrl]);
	const quotaSnap = useSyncExternalStore(subscribeQuota, getQuotaSnap, getQuotaSnap);
	// Re-render on any theme pick change; the applied id/scheme read off the
	// document attributes the theme engine published for the new pick.
	const { lightThemeId, darkThemeId, unifiedMode, unifiedThemeId } = useUiThemePreferences();
	const themeCatalog = useThemeCatalog();

	useEffect(() => {
		let alive = true;
		void getUpdateState().then(s => {
			if (alive) setUpd(s);
		});
		const unsub = onUpdateState(s => setUpd(s));
		return () => {
			alive = false;
			unsub();
		};
	}, []);

	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		void rpc
			.request<MemoryStatusResponse>("memory.status", {})
			.then(res => {
				if (alive) setMemory(res);
			})
			.catch(() => {});
		void rpc
			.request<unknown>("bot.list", {})
			.then(res => {
				if (alive) {
					setBotNames(Array.isArray(res) ? (res as BotRow[]).map(b => b.name ?? "") : null);
				}
			})
			.catch(() => {});
		void rpc
			.request<{ servers?: ConnectorRow[] }>("connectors.list", cwd ? { cwd } : {})
			.then(res => {
				if (!alive || !res?.servers) return;
				const connectedRows = res.servers.filter(s => s.status === "connected");
				setConnectors({
					total: res.servers.length,
					connected: connectedRows.length,
					names: connectedRows.map(s => s.name ?? s.id ?? ""),
				});
			})
			.catch(() => {});
		void rpc
			.request<unknown>("models.listAvailable", {})
			.then(res => {
				if (alive) setModelRows(Array.isArray(res) ? (res as ModelRow[]) : null);
			})
			.catch(() => {});
		void rpc
			.request<UsageWeek>("stats.dashboard", { range: "7d" })
			.then(res => {
				if (alive) setWeek(res?.overall ? res : null);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [rpc, cwd]);

	useEffect(() => {
		if (!cliUpdatesCtrl) return;
		void cliUpdatesCtrl.load({ fresh: false });
	}, [cliUpdatesCtrl]);

	useEffect(() => {
		if (!quotaCtrl) return;
		void quotaCtrl.load({});
	}, [quotaCtrl]);

	const attention: AttentionItem[] = [];
	if (upd?.status === "downloaded") {
		attention.push({
			key: "update-ready",
			icon: "download",
			title: t("settings.overviewUpdateReady"),
			body: upd.version ? `v${upd.version}` : undefined,
			actionLabel: t("settings.restartNow"),
			onAction: openUpdateDialog,
		});
	} else if (upd?.status === "available") {
		attention.push({
			key: "update-available",
			icon: "download",
			title: t("settings.overviewUpdateAvailable", { version: upd.version ?? "" }),
			actionLabel: t("settings.downloadUpdate"),
			onAction: openUpdateDialog,
		});
	} else if (upd?.status === "error" && upd.error) {
		attention.push({
			key: "update-error",
			icon: "warning",
			title: t("settings.overviewUpdateFailed"),
			body: t(UPDATE_ERROR_BODY_KEYS[upd.error.kind]),
			actionLabel: t("settings.retry"),
			onAction: openUpdateDialog,
		});
	}
	if (memory && (memory.id === "off" || memory.status.active === false)) {
		attention.push({
			key: "memory-off",
			icon: "brain",
			title: t("settings.overviewMemoryOff"),
			actionLabel: t("settings.sessionMemory"),
			onAction: () => openSection("session-memory:memory"),
		});
	}
	if (modelRows !== null && modelRows.length === 0) {
		attention.push({
			key: "no-models",
			icon: "ai-agent",
			title: t("settings.overviewNoModels"),
			actionLabel: t("settings.modelSettings"),
			onAction: () => openSection("model"),
		});
	}
	if (connectors && connectors.total > 0 && connectors.connected === 0) {
		attention.push({
			key: "connectors-down",
			icon: "plug",
			title: t("settings.overviewConnectorsDown"),
			actionLabel: t("settings.connectors"),
			onAction: () => openSection("connectors"),
		});
	}
	const pendingCliUpdates = visibleCliUpdateRows(cliUpdates).filter(r => r.state === "available");
	if (pendingCliUpdates.length > 0) {
		attention.push({
			key: "cli-updates",
			icon: "download",
			title: t("update.cliOverviewTitle", { count: pendingCliUpdates.length }),
			body: pendingCliUpdates.map(r => `${r.name} v${r.latest}`).join(" · "),
			actionLabel: t("update.cliOverviewAction"),
			onAction: () => openSection("model"),
		});
	}
	const quotaData = quotaSnap.data;
	if (quotaData) {
		const exhausted = quotaData.reports.filter(r => reportUrgencyFraction(r) >= 0.99);
		if (exhausted.length > 0) {
			attention.push({
				key: "quota-exhausted",
				icon: "warning",
				title: t("update.quotaExhaustedTitle"),
				body: exhausted.map(r => reportDisplayName(r)).join(" · "),
				actionLabel: t("update.quotaOverviewAction"),
				onAction: () => openSection("usage"),
			});
		}
		if (quotaData.disabledCredentials.length > 0) {
			attention.push({
				key: "quota-disabled",
				icon: "warning",
				title: t("update.quotaDisabledTitle"),
				body: quotaData.disabledCredentials
					.map(d => d.provider)
					.filter(Boolean)
					.join(" · "),
				actionLabel: t("update.quotaOverviewAction"),
				onAction: () => openSection("usage"),
			});
		}
		const expiring = quotaData.reloginDeadlines.filter(d => d.remainingMs <= RELOGIN_WARN_MS);
		if (expiring.length > 0) {
			attention.push({
				key: "quota-expiring",
				icon: "warning",
				title: t("update.quotaExpiringTitle"),
				body: expiring
					.map(d => d.provider)
					.filter(Boolean)
					.join(" · "),
				actionLabel: t("update.quotaOverviewAction"),
				onAction: () => openSection("usage"),
			});
		}
	}

	const lessons = (memory?.status.projectLessons ?? 0) + (memory?.status.globalLessons ?? 0);

	// Last-7-days bars on the calendar window (zero-filled), the daily-token
	// read the usage page maps the same way.
	const weekBars = useMemo(() => {
		if (!week) return null;
		const DAY_MS = 86_400_000;
		const today = new Date();
		today.setHours(0, 0, 0, 0);
		const byDay = new Map<string, number>();
		for (const p of week.timeSeries ?? []) {
			const k = new Date(p.timestamp).toDateString();
			byDay.set(k, (byDay.get(k) ?? 0) + (p.tokens ?? 0));
		}
		const days = Array.from({ length: 7 }, (_, i) => {
			const d = new Date(today.getTime() - (6 - i) * DAY_MS);
			return byDay.get(d.toDateString()) ?? 0;
		});
		const max = Math.max(1, ...days);
		return { days, max, today: days[6] ?? 0 };
	}, [week]);
	const weekTotal = week
		? week.overall.totalInputTokens +
			week.overall.totalOutputTokens +
			week.overall.totalCacheReadTokens +
			week.overall.totalCacheWriteTokens
		: null;

	// Appearance readout: the current pick's display label + scheme. The
	// scheme itself is the applied attribute (the pick that drives it comes
	// from the hook above, which also re-renders on any pick change).
	const scheme = typeof document !== "undefined" ? document.documentElement.dataset.theme : undefined;
	const themeId = unifiedMode ? unifiedThemeId : scheme === "dark" ? darkThemeId : lightThemeId;
	const catalogItem = [
		...themeCatalog.unifiedPresets,
		...themeCatalog.lightPresets,
		...themeCatalog.darkPresets,
		...LIGHT_THEME_PRESETS,
		...DARK_THEME_PRESETS,
	].find(p => p.id === themeId);
	const themeLabel = resolveThemePresetLabel(themeId, t, catalogItem?.label);

	interface GlanceCard {
		key: string;
		icon: string;
		label: string;
		value: string;
		unit?: string;
		chips?: string[];
		visual?: ReactNode;
		/** Owning settings section; absent = readout only (no bot section). */
		section?: string;
	}
	const cards: GlanceCard[] = [
		{
			key: "models",
			icon: "ai-agent",
			label: t("settings.overviewStatModels"),
			value: modelRows === null ? "—" : String(modelRows.length),
			unit: modelRows === null ? undefined : t("settings.overviewCardModelsUnit"),
			chips: modelRows ? chipsOf(modelRows.map(r => r.providerLabel ?? r.provider ?? "")) : [],
			section: "model",
		},
		{
			key: "connectors",
			icon: "plug",
			label: t("settings.overviewStatConnectors"),
			value: connectors ? String(connectors.connected) : "—",
			unit: connectors ? t("settings.overviewCardConnectedUnit") : undefined,
			chips: connectors
				? connectors.connected > 0
					? chipsOf(connectors.names)
					: connectors.total > 0
						? [t("settings.overviewConnectorsTotal", { count: connectors.total })]
						: []
				: [],
			section: "connectors",
		},
		{
			key: "usage",
			icon: "bar-chart-box",
			label: t("settings.last7Days"),
			value: weekTotal === null ? "—" : fmtCompact(weekTotal),
			unit: weekTotal === null ? undefined : t("settings.overviewCardUsageUnit"),
			chips: weekBars ? [t("settings.overviewCardTodayTokens", { value: fmtCompact(weekBars.today) })] : [],
			visual: weekBars ? (
				<span className="gui-overview-bars" aria-hidden="true">
					{weekBars.days.map((v, i) => (
						<span
							key={i}
							className={`gui-overview-bar${v <= 0 ? " gui-overview-bar--zero" : ""}`}
							style={{ height: v > 0 ? `${Math.max(12, (v / weekBars.max) * 100)}%` : undefined }}
						/>
					))}
				</span>
			) : undefined,
			section: "usage",
		},
		{
			key: "bots",
			icon: "robot",
			label: t("settings.overviewStatBots"),
			value: botNames === null ? "—" : String(botNames.length),
			chips: botNames ? chipsOf(botNames) : [],
			// The bots roster now has a real settings page (bot-lane plugin,
			// section id `bots`): make the card a button with the arrow affordance.
			section: "bots",
		},
	];
	if (memory?.id !== "off") {
		cards.push({
			key: "lessons",
			icon: "brain",
			label: t("settings.overviewStatLessons"),
			value: memory ? String(lessons) : "—",
			chips: memory
				? [
						t("settings.overviewCardLessonsProject", { count: memory.status.projectLessons ?? 0 }),
						t("settings.overviewCardLessonsGlobal", { count: memory.status.globalLessons ?? 0 }),
						memory.status.backend,
					]
				: [],
			section: "session-memory:memory",
		});
	}
	cards.push({
		key: "appearance",
		icon: "palette",
		label: t("settings.appearance"),
		value: themeLabel,
		unit: scheme === "dark" ? t("settings.dark") : scheme === "light" ? t("settings.light") : undefined,
		visual: (
			<span className="gui-overview-theme-dots" aria-hidden="true">
				<span
					className={`gui-overview-theme-dot gui-overview-theme-dot--light${scheme === "light" ? " gui-overview-theme-dot--on" : ""}`}
				/>
				<span
					className={`gui-overview-theme-dot gui-overview-theme-dot--dark${scheme === "dark" ? " gui-overview-theme-dot--on" : ""}`}
				/>
			</span>
		),
		section: "appearance",
	});

	const quickLinks: Array<{ section: string; label: string; icon: string }> = [
		{ section: "general", label: t("settings.general2"), icon: "settings-3" },
		{ section: "model", label: t("settings.modelSettings"), icon: "ai-agent" },
		{ section: "connectors", label: t("settings.connectors"), icon: "plug" },
		{ section: "session-memory", label: t("settings.sessionMemory"), icon: "brain" },
		{ section: "appearance", label: t("settings.appearance"), icon: "palette" },
		{ section: "shortcuts", label: t("general.shortcuts"), icon: "command" },
		{ section: "pet", label: t("settings.agentCompanion"), icon: "sparkling" },
	];

	const renderCard = (card: GlanceCard): ReactNode => {
		const inner = (
			<>
				<span className="gui-overview-card-head">
					<span className="gui-overview-card-tile">
						<Icon name={card.icon as never} />
					</span>
					<span className="gui-overview-card-label">{card.label}</span>
					{card.section && <Icon name="arrow-right-s" className="gui-overview-card-go" />}
				</span>
				<span className="gui-overview-card-value-row">
					<span className="gui-overview-card-value">
						<span className="gui-overview-card-number" title={card.value}>
							{card.value}
						</span>
						{card.unit && <span className="gui-overview-card-unit">{card.unit}</span>}
					</span>
					{card.visual}
				</span>
				{card.chips && card.chips.length > 0 && (
					<span className="gui-overview-chips">
						{card.chips.map(chip => (
							<span key={chip} className="gui-overview-chip" title={chip}>
								{chip}
							</span>
						))}
					</span>
				)}
			</>
		);
		return card.section ? (
			<button
				key={card.key}
				type="button"
				className="gui-overview-card"
				onClick={() => openSection(card.section as string)}
			>
				{inner}
			</button>
		) : (
			<div key={card.key} className="gui-overview-card">
				{inner}
			</div>
		);
	};

	return (
		<div className="gui-overview">
			<section className="gui-settings-section">
				<h3 className="gui-settings-section-title">{t("settings.overviewTitle")}</h3>
				<div className="gui-overview-list">
					{attention.length === 0 ? (
						<div className="gui-overview-attention">
							<span className="gui-overview-tile gui-overview-tile--clear">
								<Icon name="shield-check" />
							</span>
							<span className="gui-overview-attention-text">
								<span className="gui-overview-attention-title">{t("settings.overviewAllClearTitle")}</span>
								<span className="gui-overview-attention-body">{t("settings.overviewAllClear")}</span>
							</span>
						</div>
					) : (
						attention.map(item => (
							<div key={item.key} className="gui-overview-attention">
								<span className="gui-overview-tile">
									<Icon name={item.icon as never} />
								</span>
								<span className="gui-overview-attention-text">
									<span className="gui-overview-attention-title">{item.title}</span>
									{item.body && <span className="gui-overview-attention-body">{item.body}</span>}
								</span>
								{item.actionLabel && (
									<Button size="sm" onClick={item.onAction}>
										{item.actionLabel}
									</Button>
								)}
							</div>
						))
					)}
				</div>
			</section>

			<section className="gui-settings-section">
				<h3 className="gui-settings-section-title">{t("settings.overviewStatusTitle")}</h3>
				<div className="gui-overview-cards">{cards.map(renderCard)}</div>
			</section>

			<section className="gui-settings-section">
				<h3 className="gui-settings-section-title">{t("settings.overviewQuickTitle")}</h3>
				<div className="gui-overview-links">
					{quickLinks.map(link => (
						<button
							key={link.section}
							type="button"
							className="gui-overview-link"
							onClick={() => openSection(link.section)}
						>
							<span className="gui-overview-tile gui-overview-tile--nav">
								<Icon name={link.icon as IconName} />
							</span>
							<span className="gui-overview-link-label">{link.label}</span>
							<Icon name="arrow-right-s" className="gui-overview-link-go" />
						</button>
					))}
				</div>
			</section>
		</div>
	);
}
