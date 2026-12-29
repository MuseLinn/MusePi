/**
 * Settings → 语音 → 听写历史: searchable list + detail of finished
 * dictations kept by the daemon (`stt.history*`, retention governed by
 * `stt.historyRetentionDays`). Shows final text first, the raw
 * transcript when the pipeline changed it, and the run facts (model,
 * processing time, audio length, pipeline effects). Audio is never
 * stored, so there is nothing to play back — copy and delete only.
 */

import type { RpcClient } from "@musepi/client-core";
import { SearchField, Segmented, t } from "@musepi/client-core";
import { formatDictationRunMeta } from "@musepi/client-core/src/lib/dictation-postprocess";
import { Button, Reveal } from "@musepi/client-ui-primitives";
import { Switch } from "@musepi/client-ui-settings-form";
import type { SttHistoryEntry, SttHistoryListResponse } from "@musepi/pi-wire";
import { Copy as CopyIconData, Trash2 as TrashIconData } from "lucide";
import { MorphIcon } from "morphicons/react";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { FeedbackActionButton } from "../../components/FeedbackActionButton";

const RETENTION_OPTIONS = [
	{ value: "1", label: "1 day" },
	{ value: "7", label: "7 days" },
	{ value: "30", label: "30 days" },
	{ value: "0", label: "Forever" },
] as const;

function relativeTime(ts: number): string {
	const seconds = Math.max(0, Math.floor((Date.now() - ts) / 1000));
	if (seconds < 60) return t("just now");
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h`;
	return `${Math.floor(hours / 24)}d`;
}

function Fact({ label, value }: { label: string; value: string }): ReactNode {
	return (
		<div className="gui-dictation-history-fact">
			<span className="gui-dictation-history-fact-label">{label}</span>
			<span className="gui-dictation-history-fact-value">{value}</span>
		</div>
	);
}

export function DictationHistorySettings({ rpc }: { rpc: RpcClient | null }): ReactNode {
	const [enabled, setEnabled] = useState(true);
	const [retentionDays, setRetentionDays] = useState(7);
	const [entries, setEntries] = useState<SttHistoryEntry[]>([]);
	const [loaded, setLoaded] = useState(false);
	const [query, setQuery] = useState("");
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [confirmClear, setConfirmClear] = useState(false);

	const load = useCallback((): void => {
		if (!rpc) return;
		void rpc
			.request<Record<string, unknown> | null>("settings.get", {
				keys: ["stt.historyEnabled", "stt.historyRetentionDays"],
			})
			.then(values => {
				setEnabled(values?.["stt.historyEnabled"] !== false);
				const days = Number(values?.["stt.historyRetentionDays"] ?? 7);
				setRetentionDays(Number.isFinite(days) ? days : 7);
			})
			.catch(() => {});
		void rpc
			.request<SttHistoryListResponse>("stt.historyList", { limit: 300 })
			.then(res => {
				const list = res?.entries ?? [];
				setEntries(list);
				setSelectedId(prev => (prev && list.some(entry => entry.id === prev) ? prev : (list[0]?.id ?? null)));
			})
			.catch(err => setError(err instanceof Error ? err.message : String(err)))
			.finally(() => setLoaded(true));
	}, [rpc]);

	useEffect(() => {
		load();
	}, [load]);

	const commit = useCallback(
		(key: string, value: unknown): void => {
			if (!rpc) return;
			setError(null);
			void rpc.request("settings.set", { key, value }).catch(err => {
				setError(err instanceof Error ? err.message : String(err));
			});
		},
		[rpc],
	);

	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		if (!q) return entries;
		return entries.filter(entry => `${entry.rawText}\n${entry.finalText}`.toLowerCase().includes(q));
	}, [entries, query]);

	const selected = entries.find(entry => entry.id === selectedId) ?? filtered[0] ?? null;

	const removeSelected = (): void => {
		if (!rpc || !selected) return;
		void rpc
			.request("stt.historyDelete", { id: selected.id })
			.then(() => load())
			.catch(err => setError(err instanceof Error ? err.message : String(err)));
	};

	const clearAll = (): void => {
		if (!rpc) return;
		if (!confirmClear) {
			setConfirmClear(true);
			return;
		}
		setConfirmClear(false);
		void rpc
			.request("stt.historyClear", {})
			.then(() => load())
			.catch(err => setError(err instanceof Error ? err.message : String(err)));
	};

	return (
		<div className="gui-settings-section">
			<div className="gui-settings-group-card gui-dictation-history-card">
				<div className="gui-settings-row gui-dictation-history-head">
					<div className="min-w-0 flex-1">
						<div className="gui-settings-row-label">{t("Dictation history")}</div>
						{!enabled && (
							<div className="gui-settings-row-desc">
								{t("History is off — finished dictations are not kept.")}
							</div>
						)}
					</div>
					{enabled && (
						<Segmented
							ariaLabel={t("History retention (days)")}
							className="shrink-0"
							value={String(retentionDays)}
							options={RETENTION_OPTIONS.map(option => ({ value: option.value, label: t(option.label) }))}
							onChange={next => {
								const days = Number(next);
								setRetentionDays(days);
								commit("stt.historyRetentionDays", days);
							}}
						/>
					)}
					<Switch
						checked={enabled}
						ariaLabel={t("Dictation history")}
						onChange={next => {
							setEnabled(next);
							commit("stt.historyEnabled", next);
							if (next) load();
						}}
					/>
				</div>
				<Reveal open={enabled}>
					<div className="gui-dictation-history-body">
						<div className="gui-dictation-history-list">
							<SearchField
								size="compact"
								value={query}
								onChange={setQuery}
								placeholder={t("Search history")}
								ariaLabel={t("Search history")}
								className="gui-dictation-history-search"
							/>
							{filtered.length === 0 ? (
								loaded ? (
									<div className="gui-dictation-history-empty">
										{entries.length === 0 ? t("No dictations yet") : t("No matches")}
									</div>
								) : null
							) : (
								filtered.map(entry => (
									<button
										key={entry.id}
										type="button"
										className={`gui-dictation-history-item${entry.id === selected?.id ? " gui-dictation-history-item--on" : ""}`}
										onClick={() => setSelectedId(entry.id)}
										title={new Date(entry.ts).toLocaleString()}
									>
										<span className="gui-dictation-history-item-title">{entry.finalText}</span>
										<span className="gui-dictation-history-item-meta">
											{relativeTime(entry.ts)}
											{entry.modelKey ? ` · ${entry.modelKey}` : ""}
										</span>
									</button>
								))
							)}
							{entries.length > 0 && (
								<Button
									variant={confirmClear ? "danger" : "secondary"}
									size="sm"
									className="gui-dictation-history-clear"
									leadingIcon={
										<MorphIcon icon={TrashIconData} size={13} spring="snappy" reducedMotion="user" />
									}
									onClick={clearAll}
								>
									{confirmClear ? t("Clear all history?") : t("Clear history")}
								</Button>
							)}
						</div>
						<div className="gui-dictation-history-detail">
							{selected ? (
								<>
									<p className="gui-dictation-history-final">{selected.finalText}</p>
									{selected.rawText && selected.rawText !== selected.finalText && (
										<>
											<div className="gui-dictation-history-raw-label">{t("Raw text")}</div>
											<p className="gui-dictation-history-raw">{selected.rawText}</p>
										</>
									)}
									<Fact label={t("Speech model")} value={selected.modelKey || "—"} />
									<Fact
										label={t("Processing time")}
										value={selected.processingMs ? `${selected.processingMs} ms` : "—"}
									/>
									<Fact
										label={t("Audio length")}
										value={selected.audioSeconds ? `${Math.round(selected.audioSeconds)}s` : "—"}
									/>
									{formatDictationRunMeta(selected, key => t(key as never)) && (
										<Fact
											label={t("Pipeline")}
											value={formatDictationRunMeta(selected, key => t(key as never))}
										/>
									)}
									<Fact label={t("Source")} value={selected.source || "—"} />
									<div className="gui-dictation-history-actions">
										<FeedbackActionButton
											idleLabel={t("Copy")}
											loadingLabel={t("Copy")}
											successLabel={t("Copied")}
											errorLabel={t("settings.globalDictationFailed")}
											idleIcon={CopyIconData}
											resetMs={1800}
											onAction={async () => {
												if (!navigator.clipboard) return { ok: false };
												await navigator.clipboard.writeText(selected.finalText);
												return { ok: true };
											}}
										/>
										<Button
											variant="danger"
											size="sm"
											leadingIcon={
												<MorphIcon icon={TrashIconData} size={14} spring="snappy" reducedMotion="user" />
											}
											onClick={removeSelected}
										>
											{t("Delete")}
										</Button>
									</div>
								</>
							) : loaded ? (
								<div className="gui-dictation-history-empty">
									{entries.length === 0 ? t("No dictations yet") : t("No matches")}
								</div>
							) : null}
						</div>
					</div>
				</Reveal>
			</div>
			{error && (
				<div className="gui-settings-row-desc gui-settings-row-desc--warn" role="alert">
					{error}
				</div>
			)}
		</div>
	);
}
