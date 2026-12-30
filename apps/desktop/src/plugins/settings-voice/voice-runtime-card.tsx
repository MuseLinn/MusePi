/**
 * Settings → 语音 → 本地运行方式与加速:
 * Real host CPU/GPU/CUDA/DirectML/Sherpa provider diagnostics plus device,
 * CPU thread count, discrete-GPU DirectML adapter selection, and optional
 * external Sherpa CUDA runtime directory. Never fakes GPU acceleration: when
 * a discrete GPU is present but the bundled `sherpa-onnx` binary is CPU-only,
 * it explicitly shows `CPU` and explains why.
 */
import type { RpcClient } from "@musepi/client-core";
import { Segmented, t } from "@musepi/client-core";
import { Disclosure, GuiSelect, Icon, Reveal } from "@musepi/client-ui-primitives";
import type { VoiceRuntimeStatusResponse } from "@musepi/pi-wire";
import { Cpu as CpuIconData, RefreshCw as RefreshCwIconData, Save as SaveIconData } from "lucide";
import { MorphIcon } from "morphicons/react";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { FeedbackActionButton } from "../../components/FeedbackActionButton";

type DeviceMode = "auto" | "cpu" | "gpu";

function normalizeDeviceMode(raw: string | undefined): DeviceMode {
	const value = (raw ?? "default").trim().toLowerCase();
	if (value === "cpu" || value === "wasm") return "cpu";
	if (value === "gpu" || value === "dml" || value === "cuda" || value === "metal" || value === "coreml") return "gpu";
	return "auto";
}

function formatVram(vramMb: number | undefined): string | null {
	if (typeof vramMb !== "number" || !Number.isFinite(vramMb) || vramMb <= 0) return null;
	if (vramMb >= 1024) return `${(vramMb / 1024).toFixed(vramMb % 1024 === 0 ? 0 : 1)} GB`;
	return `${Math.round(vramMb)} MB`;
}

export interface VoiceRuntimeCardProps {
	rpc: RpcClient | null;
}

export function VoiceRuntimeCard({ rpc }: VoiceRuntimeCardProps): ReactNode {
	const [status, setStatus] = useState<VoiceRuntimeStatusResponse | null>(null);
	const [deviceMode, setDeviceMode] = useState<DeviceMode>("auto");
	const [cpuThreads, setCpuThreads] = useState<number>(0);
	const [dmlDeviceId, setDmlDeviceId] = useState<number>(-1);
	const [sherpaDirDraft, setSherpaDirDraft] = useState<string>("");
	const [savedSherpaDir, setSavedSherpaDir] = useState<string>("");
	const [probeError, setProbeError] = useState<string | null>(null);

	const loadStatus = useCallback(
		async (forceRefresh = false): Promise<VoiceRuntimeStatusResponse | null> => {
			if (!rpc) return null;
			try {
				const res = await rpc.request<VoiceRuntimeStatusResponse>("voice.runtimeStatus", { forceRefresh });
				setStatus(res);
				setProbeError(null);
				if (res?.settings) {
					setDeviceMode(normalizeDeviceMode(res.settings.device));
					setCpuThreads(res.settings.cpuThreads ?? 0);
					setDmlDeviceId(res.settings.dmlDeviceId ?? -1);
					setSherpaDirDraft(res.settings.sherpaRuntimeDir ?? "");
					setSavedSherpaDir(res.settings.sherpaRuntimeDir ?? "");
				}
				return res;
			} catch (err) {
				setProbeError(err instanceof Error ? err.message : String(err));
				return null;
			}
		},
		[rpc],
	);

	useEffect(() => {
		void loadStatus(false);
	}, [loadStatus]);

	const commitAndRestart = useCallback(
		async (updates: Array<{ key: string; value: unknown }>): Promise<void> => {
			if (!rpc) return;
			for (const entry of updates) {
				await rpc.request("settings.set", entry);
			}
			await rpc.request("voice.runtimeRestart", {}).catch(() => {});
			await loadStatus(true);
		},
		[rpc, loadStatus],
	);

	const handleDeviceChange = useCallback(
		(next: string): void => {
			const mode = next as DeviceMode;
			setDeviceMode(mode);
			const settingValue =
				mode === "cpu" ? "cpu" : mode === "gpu" ? (status?.platform === "win32" ? "dml" : "gpu") : "default";
			void commitAndRestart([{ key: "providers.tinyModelDevice", value: settingValue }]);
		},
		[commitAndRestart, status?.platform],
	);

	const handleThreadsChange = useCallback(
		(next: string): void => {
			const parsed = Number.parseInt(next, 10);
			const value = Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
			setCpuThreads(value);
			void commitAndRestart([{ key: "voice.cpuThreads", value }]);
		},
		[commitAndRestart],
	);

	const handleDmlDeviceChange = useCallback(
		(next: string): void => {
			const parsed = Number.parseInt(next, 10);
			const value = Number.isFinite(parsed) ? parsed : -1;
			setDmlDeviceId(value);
			void commitAndRestart([{ key: "voice.dmlDeviceId", value }]);
		},
		[commitAndRestart],
	);

	const handleSaveSherpaDir = useCallback(async () => {
		if (!rpc) return { ok: false, message: t("tools.voiceRuntimeDisconnected") };
		const trimmed = sherpaDirDraft.trim();
		await commitAndRestart([{ key: "voice.sherpaRuntimeDir", value: trimmed }]);
		const refreshed = await loadStatus(true);
		if (!trimmed) return { ok: true, message: t("tools.voiceRuntimeCleared") };
		if (refreshed?.sherpa.runtimeSource === "external") {
			return { ok: true, message: t("tools.voiceRuntimeExternalOk") };
		}
		return { ok: false, message: t("tools.voiceRuntimeExternalMissing") };
	}, [rpc, sherpaDirDraft, commitAndRestart, loadStatus]);

	const logicalCores = status?.cpu.logicalCores ?? 8;
	const threadOptions = useMemo(() => {
		const candidates = [2, 4, 6, 8, 12].filter(n => n <= Math.max(2, logicalCores));
		const opts = [{ value: "0", label: t("tools.voiceRuntimeThreadsAuto") }];
		for (const n of candidates) {
			opts.push({ value: String(n), label: t("tools.voiceRuntimeThreadsN").replace("{count}", String(n)) });
		}
		return opts;
	}, [logicalCores]);

	const gpuOptions = useMemo(() => {
		const opts = [{ value: "-1", label: t("tools.voiceRuntimeDmlAuto") }];
		for (const gpu of status?.gpus ?? []) {
			if (typeof gpu.dmlDeviceId !== "number") continue;
			const vram = formatVram(gpu.vramMb);
			const suffix = vram ? ` · ${vram}` : "";
			const kind = gpu.discrete ? t("tools.voiceRuntimeGpuDiscrete") : t("tools.voiceRuntimeGpuIntegrated");
			opts.push({ value: String(gpu.dmlDeviceId), label: `${gpu.name}${suffix} (${kind})` });
		}
		return opts;
	}, [status?.gpus]);

	const showDmlPicker = Boolean(status?.platform === "win32" && (status.gpus.length ?? 0) > 1 && deviceMode !== "cpu");
	const sherpaFallbackCopy = useMemo(() => {
		const reason = status?.sherpa.fallbackReason;
		if (reason === "bundled_cpu_only_cuda_ready") return t("tools.voiceRuntimeFallbackCudaReady");
		if (reason === "bundled_cpu_only_no_cuda") return t("tools.voiceRuntimeFallbackNoCuda");
		if (reason === "bundled_cpu_only") return t("tools.voiceRuntimeFallbackCpuOnly");
		return null;
	}, [status?.sherpa.fallbackReason]);

	const selectedGpuName = useMemo(() => {
		const targetId = status?.onnx.selectedDmlDeviceId;
		if (typeof targetId !== "number") return null;
		return status?.gpus.find(g => g.dmlDeviceId === targetId)?.name ?? `#${targetId}`;
	}, [status?.gpus, status?.onnx.selectedDmlDeviceId]);

	const sherpaBadgeText = status
		? status.sherpa.activeProvider === "cpu"
			? `${t("tools.voiceRuntimeBadgeCpu")} · ${status.sherpa.numThreads} ${t("tools.voiceRuntimeThreadsUnit")}`
			: `${status.sherpa.activeProvider.toUpperCase()} ${t("tools.voiceRuntimeBadgeGpu")}`
		: "…";

	const onnxBadgeText = status
		? status.onnx.activeProvider === "dml"
			? `${t("tools.voiceRuntimeBadgeDirectMl")}${selectedGpuName ? ` · ${selectedGpuName}` : ""}`
			: status.onnx.activeProvider === "cpu"
				? t("tools.voiceRuntimeBadgeCpu")
				: status.onnx.activeProvider.toUpperCase()
		: "…";

	return (
		<div className="gui-settings-section gui-voice-runtime-section" data-voice-runtime-card="">
			<div className="gui-voice-runtime-head">
				<div className="min-w-0 flex-1">
					<div className="gui-settings-section-title">{t("tools.voiceRuntimeTitle")}</div>
					<div className="gui-settings-section-desc">{t("tools.voiceRuntimeDesc")}</div>
				</div>
				<FeedbackActionButton
					idleLabel={t("tools.voiceRuntimeRefresh")}
					loadingLabel={t("tools.voiceRuntimeRefreshing")}
					successLabel={t("tools.voiceRuntimeRefreshed")}
					errorLabel={t("tools.voiceRuntimeRefreshFailed")}
					idleIcon={RefreshCwIconData}
					size="sm"
					disabled={!rpc}
					onAction={async () => {
						const res = await loadStatus(true);
						return res ? { ok: true } : { ok: false, message: t("tools.voiceRuntimeRefreshFailed") };
					}}
				/>
			</div>

			<div className="gui-settings-group-card gui-voice-runtime-card">
				{probeError ? (
					<div className="gui-settings-row">
						<div className="gui-settings-row-desc gui-voice-runtime-warn">{probeError}</div>
					</div>
				) : null}

				{status ? (
					<div className="gui-voice-runtime-summary">
						<div className="gui-voice-runtime-hw-chips">
							<span className="gui-voice-runtime-chip">
								<MorphIcon icon={CpuIconData} size={13} spring="snappy" reducedMotion="user" />
								<span>
									{status.cpu.model} · {status.cpu.logicalCores} {t("tools.voiceRuntimeThreadsUnit")}
								</span>
							</span>
							{status.gpus.map(gpu => {
								const vram = formatVram(gpu.vramMb);
								return (
									<span
										key={`${gpu.name}:${gpu.dmlDeviceId ?? 0}`}
										className={`gui-voice-runtime-chip${gpu.discrete ? " gui-voice-runtime-chip--gpu" : ""}`}
									>
										<span
											className={`gui-voice-runtime-dot${gpu.discrete ? " gui-voice-runtime-dot--accent" : ""}`}
											aria-hidden="true"
										/>
										<span>
											{gpu.name}
											{vram ? ` · ${vram}` : ""}
										</span>
									</span>
								);
							})}
						</div>

						<div className="gui-voice-runtime-backends">
							<div className="gui-voice-runtime-backend-row">
								<span className="gui-voice-runtime-backend-name">{t("tools.voiceRuntimeSherpaLabel")}</span>
								<span
									className={`gui-voice-runtime-badge${status.sherpa.activeProvider !== "cpu" ? " gui-voice-runtime-badge--gpu" : ""}`}
									data-sherpa-provider={status.sherpa.activeProvider}
								>
									{sherpaBadgeText}
								</span>
							</div>
							{sherpaFallbackCopy ? (
								<div className="gui-voice-runtime-note" data-sherpa-fallback="">
									{sherpaFallbackCopy}
								</div>
							) : null}
							<div className="gui-voice-runtime-backend-row">
								<span className="gui-voice-runtime-backend-name">{t("tools.voiceRuntimeOnnxLabel")}</span>
								<span
									className={`gui-voice-runtime-badge${status.onnx.activeProvider !== "cpu" ? " gui-voice-runtime-badge--gpu" : ""}`}
									data-onnx-provider={status.onnx.activeProvider}
								>
									{onnxBadgeText}
								</span>
							</div>
						</div>
					</div>
				) : null}

				<div className="gui-settings-row">
					<div className="min-w-0 flex-1">
						<div className="gui-settings-row-label">{t("tools.voiceRuntimeDeviceLabel")}</div>
						<div className="gui-settings-row-desc">{t("tools.voiceRuntimeDeviceDesc")}</div>
					</div>
					<Segmented
						value={deviceMode}
						onChange={handleDeviceChange}
						ariaLabel={t("tools.voiceRuntimeDeviceLabel")}
						options={[
							{ value: "auto", label: t("tools.voiceRuntimeDeviceAuto") },
							{ value: "cpu", label: t("tools.voiceRuntimeDeviceCpu") },
							{ value: "gpu", label: t("tools.voiceRuntimeDeviceGpu") },
						]}
					/>
				</div>

				<div className="gui-settings-row">
					<div className="min-w-0 flex-1">
						<div className="gui-settings-row-label">{t("tools.voiceRuntimeThreadsLabel")}</div>
						<div className="gui-settings-row-desc">{t("tools.voiceRuntimeThreadsDesc")}</div>
					</div>
					<div className="gui-voice-runtime-select">
						<GuiSelect
							value={String(cpuThreads)}
							onChange={handleThreadsChange}
							ariaLabel={t("tools.voiceRuntimeThreadsLabel")}
							options={threadOptions}
						/>
					</div>
				</div>

				<Reveal open={showDmlPicker}>
					<div className="gui-settings-row">
						<div className="min-w-0 flex-1">
							<div className="gui-settings-row-label">{t("tools.voiceRuntimeDmlLabel")}</div>
							<div className="gui-settings-row-desc">{t("tools.voiceRuntimeDmlDesc")}</div>
						</div>
						<div className="gui-voice-runtime-select gui-voice-runtime-select--wide">
							<GuiSelect
								value={String(dmlDeviceId)}
								onChange={handleDmlDeviceChange}
								ariaLabel={t("tools.voiceRuntimeDmlLabel")}
								options={gpuOptions}
							/>
						</div>
					</div>
				</Reveal>

				<Disclosure
					defaultOpen={savedSherpaDir.length > 0}
					className="gui-voice-advanced gui-voice-runtime-disclosure"
					summaryClassName="gui-voice-advanced__summary"
					summary={
						<>
							<span className="gui-voice-advanced__title">{t("tools.voiceRuntimeCudaDisclosure")}</span>
							<span className="gui-voice-advanced__meta">
								{status?.sherpa.runtimeSource === "external"
									? t("tools.voiceRuntimeExternalActive")
									: t("tools.voiceRuntimeBundledActive")}
							</span>
							<Icon name="arrow-right-s" className="h-3.5 w-3.5 gui-voice-advanced__chevron" />
						</>
					}
				>
					<div className="gui-voice-runtime-cuda-body">
						<div className="gui-settings-row-desc">{t("tools.voiceRuntimeCudaHint")}</div>
						<div className="gui-voice-runtime-cuda-row">
							<input
								type="text"
								className="gui-input gui-voice-runtime-cuda-input"
								value={sherpaDirDraft}
								onChange={e => setSherpaDirDraft(e.target.value)}
								placeholder={t("tools.voiceRuntimeCudaPlaceholder")}
								aria-label={t("tools.voiceRuntimeCudaDisclosure")}
							/>
							<FeedbackActionButton
								idleLabel={t("tools.voiceRuntimeCudaSave")}
								loadingLabel={t("tools.voiceRuntimeRefreshing")}
								successLabel={t("tools.voiceRuntimeCudaSaved")}
								errorLabel={t("tools.voiceRuntimeExternalMissing")}
								idleIcon={SaveIconData}
								size="sm"
								disabled={!rpc}
								onAction={handleSaveSherpaDir}
							/>
						</div>
					</div>
				</Disclosure>
			</div>
		</div>
	);
}
