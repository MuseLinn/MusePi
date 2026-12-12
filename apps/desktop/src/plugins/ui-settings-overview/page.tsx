import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { Icon } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { getUpdateState, onUpdateState, type UpdaterState } from "../../lib/electron";
import { UPDATE_ERROR_BODY_KEYS } from "../../lib/update-ux";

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
	status: string;
}

interface AttentionItem {
	key: string;
	icon: string;
	title: string;
	body?: string;
	actionLabel?: string;
	onAction(): void;
}

function openSection(section: string): void {
	window.dispatchEvent(new CustomEvent("musepi-gui-open-settings-section", { detail: section }));
}

function openUpdateDialog(): void {
	window.dispatchEvent(new CustomEvent("musepi-open-update"));
}

/**
 * Settings overview (DS Bot Overview-console parity): the pane's landing
 * page. Attention items are derived live from the surfaces that already
 * report state (updater, memory backend, model availability, connector
 * health); everything else is a one-click hop into the owning section.
 * Read-only — fixes happen on the owning surfaces.
 */
export default function OverviewSettingsPage({ rpc, cwd }: SlotProps): ReactNode {
	const [memory, setMemory] = useState<MemoryStatusResponse | null>(null);
	const [bots, setBots] = useState<number | null>(null);
	const [connectors, setConnectors] = useState<{ total: number; connected: number } | null>(null);
	const [models, setModels] = useState<number | null>(null);
	const [upd, setUpd] = useState<UpdaterState | null>(null);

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
				if (alive) setBots(Array.isArray(res) ? res.length : null);
			})
			.catch(() => {});
		void rpc
			.request<{ servers?: ConnectorRow[] }>("connectors.list", cwd ? { cwd } : {})
			.then(res => {
				if (!alive || !res?.servers) return;
				setConnectors({
					total: res.servers.length,
					connected: res.servers.filter(s => s.status === "connected").length,
				});
			})
			.catch(() => {});
		void rpc
			.request<unknown>("models.listAvailable", {})
			.then(res => {
				if (alive) setModels(Array.isArray(res) ? res.length : null);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [rpc, cwd]);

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
			onAction: () => openSection("session-memory"),
		});
	}
	if (models === 0) {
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

	const lessons = (memory?.status.projectLessons ?? 0) + (memory?.status.globalLessons ?? 0);
	// Status readouts on the usage page's stat-card face. A null read shows
	// the same "—" the usage cards use while loading; the lessons card hides
	// while memory is off because the attention card above already says so.
	const stats: Array<{ icon: string; label: string; value: string; sub?: string }> = [
		{
			icon: "ai-agent",
			label: t("settings.overviewStatModels"),
			value: models === null ? "—" : String(models),
		},
		{
			icon: "robot",
			label: t("settings.overviewStatBots"),
			value: bots === null ? "—" : String(bots),
		},
		{
			icon: "plug",
			label: t("settings.overviewStatConnectors"),
			value: connectors ? String(connectors.connected) : "—",
			sub: connectors ? t("settings.overviewConnectorsTotal", { count: connectors.total }) : undefined,
		},
	];
	if (memory?.id !== "off") {
		stats.push({
			icon: "brain",
			label: t("settings.overviewStatLessons"),
			value: memory ? String(lessons) : "—",
		});
	}
	const quickLinks: Array<{ section: string; label: string; icon: string }> = [
		{ section: "general", label: t("settings.general2"), icon: "settings-3" },
		{ section: "model", label: t("settings.modelSettings"), icon: "ai-agent" },
		{ section: "connectors", label: t("settings.connectors"), icon: "plug" },
		{ section: "session-memory", label: t("settings.sessionMemory"), icon: "brain" },
		{ section: "appearance", label: t("settings.appearance"), icon: "palette" },
		{ section: "shortcuts", label: t("general.shortcuts"), icon: "command" },
	];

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
									<button type="button" className="gui-btn gui-btn--sm" onClick={item.onAction}>
										{item.actionLabel}
									</button>
								)}
							</div>
						))
					)}
				</div>
			</section>

			<section className="gui-settings-section">
				<h3 className="gui-settings-section-title">{t("settings.overviewStatusTitle")}</h3>
				<div className="gui-overview-stats">
					{stats.map(stat => (
						<div key={stat.label} className="gui-stats-card">
							<div className="gui-overview-stat-value" title={stat.value}>
								{stat.value}
							</div>
							<div className="gui-overview-stat-label">
								<Icon name={stat.icon as never} />
								<span className="gui-overview-stat-label-name">{stat.label}</span>
								{stat.sub && <span className="gui-overview-stat-sub">{stat.sub}</span>}
							</div>
						</div>
					))}
				</div>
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
								<Icon name={link.icon as never} />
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
