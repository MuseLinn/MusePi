import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import {
	Button,
	InspectorCard,
	StackedMeter,
	type StackedMeterSegment,
	StatTile,
	type StatTileDotTone,
} from "@musepi/client-ui-primitives";
import { Sparkles as SparklesIconData } from "lucide";
import { HardDrive } from "lucide-react";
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

interface StorageUsageSnapshot {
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
	if (!Number.isFinite(bytes) || bytes <= 0) return `${0} B`;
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

interface StorageMetricDef {
	key: string;
	label: string;
	bytes: number;
	tone: StatTileDotTone;
	hint?: string;
}

export function SessionStorageSection({ rpc }: { rpc: RpcClient | null }): ReactNode {
	const [usage, setUsage] = useState<StorageUsageSnapshot | null>(null);
	const [loading, setLoading] = useState(false);
	const [statusText, setStatusText] = useState<string>("");
	const [unavailable, setUnavailable] = useState(false);
	const [activeKey, setActiveKey] = useState<string | null>(null);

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

	const metrics: StorageMetricDef[] = usage
		? [
				{
					key: "sessions",
					label: t("general.storageSessions"),
					bytes: usage.sessions.bytes,
					tone: "accent",
					hint:
						usage.sessions.compressedFiles > 0
							? t("general.storageCompressedHint", { count: String(usage.sessions.compressedFiles) })
							: undefined,
				},
				{
					key: "artifacts",
					label: t("general.storageArtifacts"),
					bytes: usage.artifacts.bytes,
					tone: "output",
					hint:
						usage.artifacts.compressedFiles > 0
							? t("general.storageCompressedHint", { count: String(usage.artifacts.compressedFiles) })
							: undefined,
				},
				{
					key: "blobs",
					label: t("general.storageBlobs"),
					bytes: usage.blobs.bytes,
					tone: "input",
				},
				{
					key: "databases",
					label: t("general.storageDatabases"),
					bytes: usage.databases.bytes,
					tone: "cache-read",
				},
				{
					key: "logs",
					label: t("general.storageLogsArchives"),
					bytes: usage.logsAndReports.bytes + usage.archives.bytes,
					tone: "cache-write",
				},
			]
		: [];

	const segments: StackedMeterSegment[] = metrics.map(metric => ({
		key: metric.key,
		label: metric.label,
		value: metric.bytes,
		formattedValue: formatStorageBytes(metric.bytes),
		tone: metric.tone,
	}));

	return (
		<div className="gui-settings-section mt-4">
			<div className="gui-settings-section-title">{t("general.storageSection")}</div>
			<div className="gui-settings-section-desc">{t("general.storageSectionDescription")}</div>
			<InspectorCard
				className="gui-storage-card"
				title={t("general.storageTotal")}
				icon={<HardDrive size={13} aria-hidden="true" />}
				meta={
					<div className="gui-storage-actions">
						<Button size="xs" leadingIcon="refresh" disabled={loading} onClick={() => void loadUsage(true)}>
							{t("general.storageRefresh")}
						</Button>
						<FeedbackActionButton
							size="xs"
							variant="secondary"
							idleLabel={t("general.storageOptimize")}
							loadingLabel={t("general.storageOptimizing")}
							idleIcon={SparklesIconData}
							onAction={handleOptimize}
						/>
					</div>
				}
			>
				<div className="gui-storage-summary">
					<div className="gui-storage-total-value tabular-nums">
						{usage ? formatStorageBytes(usage.totalBytes) : "—"}
					</div>
				</div>
				{segments.length > 0 && (
					<StackedMeter
						size="sm"
						segments={segments}
						activeKey={activeKey}
						onHoverKey={setActiveKey}
						ariaLabel={t("general.storageSection")}
					/>
				)}
				{metrics.length > 0 && (
					<div className="gui-storage-grid">
						{metrics.map(metric => (
							<div key={metric.key} className="gui-storage-metric-wrap">
								<StatTile
									layout="inline"
									compact
									dotTone={metric.tone}
									label={metric.label}
									value={formatStorageBytes(metric.bytes)}
									active={activeKey === metric.key}
									dimmed={activeKey !== null && activeKey !== metric.key}
									title={metric.hint ? `${metric.label} · ${metric.hint}` : metric.label}
									onMouseEnter={() => setActiveKey(metric.key)}
									onMouseLeave={() => setActiveKey(null)}
								/>
								{metric.hint && <span className="gui-storage-metric-hint">{metric.hint}</span>}
							</div>
						))}
					</div>
				)}
				{(statusText || usage?.lastAutoGcAt) && (
					<div className="gui-storage-footer" aria-live="polite">
						<span>{statusText || (usage?.lastAutoGcAt ? formatLastAutoGc(usage.lastAutoGcAt) : "")}</span>
					</div>
				)}
			</InspectorCard>
		</div>
	);
}
