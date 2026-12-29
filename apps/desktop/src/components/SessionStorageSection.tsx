import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { Button } from "@musepi/client-ui-primitives";
import { Sparkles as SparklesIconData } from "lucide";
import type { ReactNode } from "react";
import { useCallback, useEffect, useState } from "react";
import { FeedbackActionButton } from "./FeedbackActionButton";

interface StorageCategoryStats {
	bytes: number;
	files: number;
}

interface SessionStorageStats extends StorageCategoryStats {
	compressedFiles: number;
	plainFiles: number;
}

interface ArtifactStorageStats extends StorageCategoryStats {
	spillFiles: number;
	compressedFiles: number;
}

interface DatabaseStorageStats extends StorageCategoryStats {
	walBytes: number;
}

export interface StorageUsageSnapshot {
	agentDir: string;
	scannedAt: number;
	totalBytes: number;
	sessions: SessionStorageStats;
	artifacts: ArtifactStorageStats;
	blobs: StorageCategoryStats;
	databases: DatabaseStorageStats;
	archives: StorageCategoryStats;
	logsAndReports: StorageCategoryStats;
	lastAutoGcAt: number | null;
}

interface StorageGcResultPayload {
	result?: {
		compress?: {
			compressedSessions?: number;
			compressedArtifacts?: number;
			savedBytes?: number;
		};
		spills?: {
			deleted?: number;
			deletedOrphanDirs?: number;
			bytes?: number;
		};
		blobs?: {
			deleted?: number;
			bytes?: number;
		};
		wal?: {
			databases?: Array<{ reclaimedBytes?: number }>;
		};
		reports?: {
			deleted?: number;
			bytes?: number;
		};
		logs?: {
			deleted?: number;
			bytes?: number;
		};
	};
	errors?: string[];
	usage?: StorageUsageSnapshot;
}

function formatStorageBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
	if (bytes < 1024) return `${Math.round(bytes)} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
	if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
	return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

function formatLastAutoGc(timestampMs: number): string {
	const diffMs = Math.max(0, Date.now() - timestampMs);
	const mins = Math.floor(diffMs / 60_000);
	if (mins < 1) return t("general.storageLastAutoGc", { time: new Date(timestampMs).toLocaleTimeString() });
	return t("general.storageLastAutoGc", { time: new Date(timestampMs).toLocaleString() });
}

export function SessionStorageSection({ rpc }: { rpc: RpcClient | null }): ReactNode {
	const [usage, setUsage] = useState<StorageUsageSnapshot | null>(null);
	const [loading, setLoading] = useState(false);
	const [statusText, setStatusText] = useState<string>("");
	const [unavailable, setUnavailable] = useState(false);

	const loadUsage = useCallback(
		async (refresh = false): Promise<void> => {
			if (!rpc) return;
			setLoading(true);
			try {
				const snapshot = await rpc.request<StorageUsageSnapshot>("storage.usage", refresh ? { refresh: true } : {});
				if (snapshot && typeof snapshot.totalBytes === "number") {
					setUsage(snapshot);
					setUnavailable(false);
				}
			} catch {
				setUnavailable(true);
			} finally {
				setLoading(false);
			}
		},
		[rpc],
	);

	useEffect(() => {
		void loadUsage(false);
	}, [loadUsage]);

	const handleOptimize = useCallback(async () => {
		if (!rpc) return { ok: false };
		const response = await rpc.request<StorageGcResultPayload>("storage.gc", {
			apply: true,
			compress: true,
			spills: true,
			blobs: true,
			wal: true,
			reports: true,
			logs: true,
			tmpSessions: true,
			archive: false,
		});
		if (response?.usage && typeof response.usage.totalBytes === "number") {
			setUsage(response.usage);
		} else {
			await loadUsage(true);
		}
		const savedBytes =
			(response?.result?.compress?.savedBytes ?? 0) +
			(response?.result?.spills?.bytes ?? 0) +
			(response?.result?.blobs?.bytes ?? 0) +
			(response?.result?.reports?.bytes ?? 0) +
			(response?.result?.logs?.bytes ?? 0) +
			(response?.result?.wal?.databases ?? []).reduce((sum, db) => sum + (db.reclaimedBytes ?? 0), 0);
		const compressedCount =
			(response?.result?.compress?.compressedSessions ?? 0) + (response?.result?.compress?.compressedArtifacts ?? 0);
		const deletedCount =
			(response?.result?.spills?.deleted ?? 0) +
			(response?.result?.spills?.deletedOrphanDirs ?? 0) +
			(response?.result?.blobs?.deleted ?? 0) +
			(response?.result?.reports?.deleted ?? 0) +
			(response?.result?.logs?.deleted ?? 0);
		if (savedBytes > 0 || compressedCount > 0 || deletedCount > 0) {
			setStatusText(
				t("general.storageOptimizedSummary", {
					saved: formatStorageBytes(savedBytes),
					compressed: String(compressedCount),
					deleted: String(deletedCount),
				}),
			);
		} else {
			setStatusText(t("general.storageAlreadyClean"));
		}
		const hasErrors = (response?.errors?.length ?? 0) > 0;
		return { ok: !hasErrors };
	}, [rpc, loadUsage]);

	if (!rpc || unavailable) return null;

	const metrics: Array<{ label: string; bytes: number; hint?: string }> = usage
		? [
				{
					label: t("general.storageSessions"),
					bytes: usage.sessions.bytes,
					hint:
						usage.sessions.compressedFiles > 0
							? t("general.storageCompressedHint", { count: String(usage.sessions.compressedFiles) })
							: undefined,
				},
				{
					label: t("general.storageArtifacts"),
					bytes: usage.artifacts.bytes,
					hint:
						usage.artifacts.compressedFiles > 0
							? t("general.storageCompressedHint", { count: String(usage.artifacts.compressedFiles) })
							: undefined,
				},
				{
					label: t("general.storageBlobs"),
					bytes: usage.blobs.bytes,
				},
				{
					label: t("general.storageDatabases"),
					bytes: usage.databases.bytes,
				},
				{
					label: t("general.storageLogsArchives"),
					bytes: usage.logsAndReports.bytes + usage.archives.bytes,
				},
			]
		: [];

	return (
		<div className="gui-settings-section mt-4">
			<div className="gui-settings-section-title">{t("general.storageSection")}</div>
			<div className="gui-settings-section-desc">{t("general.storageSectionDescription")}</div>
			<div className="gui-settings-group-card gui-storage-card">
				<div className="gui-storage-summary">
					<div>
						<div className="gui-storage-total-label">{t("general.storageTotal")}</div>
						<div className="gui-storage-total-value tabular-nums">
							{usage ? formatStorageBytes(usage.totalBytes) : "—"}
						</div>
					</div>
					<div className="gui-storage-actions">
						<Button size="sm" leadingIcon="refresh" disabled={loading} onClick={() => void loadUsage(true)}>
							{t("general.storageRefresh")}
						</Button>
						<FeedbackActionButton
							size="sm"
							variant="secondary"
							idleLabel={t("general.storageOptimize")}
							loadingLabel={t("general.storageOptimizing")}
							idleIcon={SparklesIconData}
							onAction={handleOptimize}
						/>
					</div>
				</div>
				{metrics.length > 0 && (
					<div className="gui-storage-grid">
						{metrics.map(metric => (
							<div key={metric.label} className="gui-storage-metric">
								<span className="gui-storage-metric-label">{metric.label}</span>
								<span className="gui-storage-metric-value tabular-nums">
									{formatStorageBytes(metric.bytes)}
								</span>
								{metric.hint && <span className="gui-storage-metric-hint">{metric.hint}</span>}
							</div>
						))}
					</div>
				)}
				<div className="gui-storage-footer" aria-live="polite">
					<span>{statusText || (usage?.lastAutoGcAt ? formatLastAutoGc(usage.lastAutoGcAt) : "")}</span>
				</div>
			</div>
		</div>
	);
}
