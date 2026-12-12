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
	const quickLinks: Array<{ section: string; label: string; icon: string }> = [
		{ section: "general", label: t("settings.general2"), icon: "settings-3" },
		{ section: "model", label: t("settings.modelSettings"), icon: "ai-agent" },
		{ section: "connectors", label: t("settings.connectors"), icon: "plug" },
		{ section: "session-memory", label: t("settings.sessionMemory"), icon: "brain" },
		{ section: "appearance", label: t("settings.appearance"), icon: "palette" },
		{ section: "shortcuts", label: t("general.shortcuts"), icon: "command" },
	];

	return (
		<div className="flex flex-col gap-4 px-1 py-1">
			<div className="flex flex-col gap-2">
				<div className="gui-group-label px-2">{t("settings.overviewTitle")}</div>
				{attention.length === 0 ? (
					<p className="px-2 text-[12.5px] text-[var(--color-text-faint)]">{t("settings.overviewAllClear")}</p>
				) : (
					attention.map(item => (
						<div key={item.key} className="gui-knowledge-card flex items-center gap-2.5 px-3 py-2.5">
							<Icon name={item.icon as never} className="h-4 w-4 flex-shrink-0" />
							<span className="min-w-0 flex-1">
								<span className="block truncate text-[13px] font-medium">{item.title}</span>
								{item.body && (
									<span className="block truncate text-[12px] text-[var(--color-text-faint)]">
										{item.body}
									</span>
								)}
							</span>
							{item.actionLabel && (
								<button type="button" className="gui-btn gui-btn--sm flex-shrink-0" onClick={item.onAction}>
									{item.actionLabel}
								</button>
							)}
						</div>
					))
				)}
			</div>

			<div className="flex flex-wrap gap-2 px-2">
				{bots !== null && (
					<span className="gui-knowledge-card px-2.5 py-1.5 text-[12.5px]">
						{t("settings.overviewBotsCount", { count: bots })}
					</span>
				)}
				{connectors && (
					<span className="gui-knowledge-card px-2.5 py-1.5 text-[12.5px]">
						{t("settings.overviewConnectorsCount", { count: connectors.connected })}
					</span>
				)}
				{memory && memory.id !== "off" && (
					<span className="gui-knowledge-card px-2.5 py-1.5 text-[12.5px]">
						{t("settings.overviewLessonsCount", { count: lessons })}
					</span>
				)}
			</div>

			<div className="flex flex-col gap-2">
				<div className="gui-group-label px-2">{t("settings.overviewQuickTitle")}</div>
				<div className="grid grid-cols-2 gap-2 px-2 sm:grid-cols-3">
					{quickLinks.map(link => (
						<button
							key={link.section}
							type="button"
							className="gui-knowledge-card flex items-center gap-2 px-3 py-2.5 text-left text-[13px]"
							onClick={() => openSection(link.section)}
						>
							<Icon name={link.icon as never} className="h-4 w-4 flex-shrink-0" />
							<span className="truncate">{link.label}</span>
						</button>
					))}
				</div>
			</div>
		</div>
	);
}
