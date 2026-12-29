/**
 * Settings → 语音 → 语音识别引擎与云端配置:
 * Replaces the six flat cloud STT schema rows with a progressive-disclosure
 * card: Local vs Cloud segmented switch, provider presets (OpenAI / Groq /
 * SiliconFlow / Custom), editable model PresetCombobox, masked API Key with
 * env-var detection + MorphIcon visibility toggle, and a live "Test Connection"
 * FeedbackActionButton.
 */
import type { RpcClient } from "@musepi/client-core";
import { Segmented } from "@musepi/client-core";
import { GuiSelect, Reveal } from "@musepi/client-ui-primitives";
import { Switch } from "@musepi/client-ui-settings-form";
import { Eye as EyeIconData, EyeOff as EyeOffIconData, Plug as PlugIconData } from "lucide";
import { MorphIcon } from "morphicons/react";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { FeedbackActionButton } from "../../components/FeedbackActionButton";
import { PresetCombobox, type PresetOption } from "../../components/PresetCombobox";

type SttProviderMode = "local" | "cloud";
type CloudPresetId = "openai" | "groq" | "siliconflow" | "gemini" | "custom";

interface CloudProviderPreset {
	id: Exclude<CloudPresetId, "custom">;
	label: string;
	baseUrl: string;
	defaultModel: string;
	models: readonly PresetOption[];
}

const CLOUD_PROVIDER_PRESETS: readonly CloudProviderPreset[] = [
	{
		id: "openai",
		label: "OpenAI",
		baseUrl: "https://api.openai.com/v1",
		defaultModel: "gpt-4o-mini-transcribe",
		models: [
			{ value: "gpt-4o-mini-transcribe", label: "gpt-4o-mini-transcribe", badge: "推荐" },
			{ value: "gpt-4o-transcribe", label: "gpt-4o-transcribe", badge: "高精度" },
			{ value: "whisper-1", label: "whisper-1" },
		],
	},
	{
		id: "groq",
		label: "Groq",
		baseUrl: "https://api.groq.com/openai/v1",
		defaultModel: "whisper-large-v3-turbo",
		models: [
			{ value: "whisper-large-v3-turbo", label: "whisper-large-v3-turbo", badge: "极速" },
			{ value: "whisper-large-v3", label: "whisper-large-v3", badge: "高精度" },
		],
	},
	{
		id: "siliconflow",
		label: "SiliconFlow",
		baseUrl: "https://api.siliconflow.cn/v1",
		defaultModel: "FunAudioLLM/SenseVoiceSmall",
		models: [
			{ value: "FunAudioLLM/SenseVoiceSmall", label: "SenseVoiceSmall", badge: "中文推荐" },
			{ value: "TeleAI/TeleSpeechASR", label: "TeleSpeechASR" },
		],
	},
	{
		id: "gemini",
		label: "Gemini",
		baseUrl: "https://generativelanguage.googleapis.com/v1beta",
		defaultModel: "gemini-transcribe-1",
		models: [
			{ value: "gemini-transcribe-1", label: "gemini-transcribe-1", badge: "93语种 · 免费可用" },
			{ value: "gemini-3.5-transcribe", label: "gemini-3.5-transcribe" },
		],
	},
];

const ALL_PRESET_MODELS = new Set(CLOUD_PROVIDER_PRESETS.flatMap(p => p.models.map(m => m.value)));

function matchPresetByUrl(url: string): CloudPresetId {
	const trimmed = url.trim().replace(/\/+$/, "").toLowerCase();
	if (!trimmed) return "openai";
	for (const preset of CLOUD_PROVIDER_PRESETS) {
		if (trimmed === preset.baseUrl.toLowerCase()) return preset.id;
	}
	return "custom";
}

export interface CloudSttConfigCardProps {
	rpc: RpcClient | null;
	onStateChange?: (state: { provider: SttProviderMode; fallbackLocal: boolean }) => void;
}

export function CloudSttConfigCard({ rpc, onStateChange }: CloudSttConfigCardProps): ReactNode {
	const [provider, setProvider] = useState<SttProviderMode>("local");
	const [baseUrl, setBaseUrl] = useState("");
	const [apiKey, setApiKey] = useState("");
	const [showKey, setShowKey] = useState(false);
	const [model, setModel] = useState("gpt-4o-mini-transcribe");
	const [prompt, setPrompt] = useState("");
	const [fallbackLocal, setFallbackLocal] = useState(true);
	const [envKeySource, setEnvKeySource] = useState<string | null>(null);
	const [testNote, setTestNote] = useState<{ ok: boolean; text: string } | null>(null);

	const activePresetId = useMemo(() => matchPresetByUrl(baseUrl), [baseUrl]);
	const isGemini = activePresetId === "gemini";
	const activePreset = useMemo(
		() => CLOUD_PROVIDER_PRESETS.find(p => p.id === activePresetId) ?? null,
		[activePresetId],
	);

	const commit = useCallback(
		(key: string, value: unknown): void => {
			if (!rpc) return;
			void rpc.request("settings.set", { key, value }).catch(() => {});
		},
		[rpc],
	);

	const refreshCloudStatus = useCallback(
		(urlForCheck?: string, modelForCheck?: string): void => {
			if (!rpc) return;
			void rpc
				.request<{ envKeySource?: string | null }>("stt.cloudStatus", {
					baseUrl: urlForCheck ?? baseUrl,
					model: modelForCheck ?? model,
				})
				.then(res => setEnvKeySource(res?.envKeySource ?? null))
				.catch(() => setEnvKeySource(null));
		},
		[rpc, baseUrl, model],
	);

	useEffect(() => {
		if (!rpc) return;
		void rpc
			.request<Record<string, unknown> | null>("settings.get", {
				keys: [
					"stt.provider",
					"stt.cloudBaseUrl",
					"stt.cloudApiKey",
					"stt.cloudModel",
					"stt.cloudPrompt",
					"stt.cloudFallbackLocal",
				],
			})
			.then(values => {
				const nextProvider: SttProviderMode = values?.["stt.provider"] === "cloud" ? "cloud" : "local";
				const nextUrl = typeof values?.["stt.cloudBaseUrl"] === "string" ? values["stt.cloudBaseUrl"] : "";
				const nextKey = typeof values?.["stt.cloudApiKey"] === "string" ? values["stt.cloudApiKey"] : "";
				const nextModel =
					typeof values?.["stt.cloudModel"] === "string" && values["stt.cloudModel"].trim()
						? values["stt.cloudModel"]
						: "gpt-4o-mini-transcribe";
				const nextPrompt = typeof values?.["stt.cloudPrompt"] === "string" ? values["stt.cloudPrompt"] : "";
				const nextFallback = values?.["stt.cloudFallbackLocal"] !== false;

				setProvider(nextProvider);
				setBaseUrl(nextUrl);
				setApiKey(nextKey);
				setModel(nextModel);
				setPrompt(nextPrompt);
				setFallbackLocal(nextFallback);
				onStateChange?.({ provider: nextProvider, fallbackLocal: nextFallback });
				if (nextProvider === "cloud") refreshCloudStatus(nextUrl, nextModel);
			})
			.catch(() => {});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [rpc]);

	const selectProviderMode = (next: SttProviderMode): void => {
		setProvider(next);
		setTestNote(null);
		commit("stt.provider", next);
		onStateChange?.({ provider: next, fallbackLocal });
		if (next === "cloud") refreshCloudStatus(baseUrl, model);
	};

	const selectCloudPreset = (id: CloudPresetId): void => {
		setTestNote(null);
		if (id === "custom") {
			if (!baseUrl.trim() || matchPresetByUrl(baseUrl) !== "custom") {
				setBaseUrl("https://");
			}
			return;
		}
		const preset = CLOUD_PROVIDER_PRESETS.find(p => p.id === id);
		if (!preset) return;
		setBaseUrl(preset.baseUrl);
		commit("stt.cloudBaseUrl", preset.baseUrl);
		let nextModel = model;
		if (!model.trim() || ALL_PRESET_MODELS.has(model.trim())) {
			nextModel = preset.defaultModel;
			setModel(nextModel);
			commit("stt.cloudModel", nextModel);
		}
		refreshCloudStatus(preset.baseUrl, nextModel);
	};

	const handleTestConnection = useCallback(async () => {
		if (!rpc) return { ok: false, message: "未连接到守护进程" };
		setTestNote(null);
		const res = await rpc.request<{
			ok: boolean;
			latencyMs: number;
			message?: string;
		}>("stt.cloudTest", {
			baseUrl,
			apiKey,
			model,
		});
		if (res.ok) {
			const msg = `已连通 · ${res.latencyMs}ms`;
			setTestNote({ ok: true, text: msg });
			return { ok: true, message: msg };
		}
		const errMsg = res.message || "连接失败";
		setTestNote({ ok: false, text: errMsg });
		return { ok: false, message: errMsg };
	}, [rpc, baseUrl, apiKey, model]);

	const modelPresets = activePreset ? activePreset.models : CLOUD_PROVIDER_PRESETS[0]!.models;

	return (
		<div className="gui-settings-section">
			<div className="gui-settings-section-title">语音识别引擎</div>
			<div className="gui-settings-section-desc">
				选择离线本地识别（零费用、隐私不出本机），或接入 Gemini Transcribe 1 / OpenAI 兼容的云端语音识别
				API（中英混说与专有名词精度更高）。
			</div>
			<div className="gui-settings-group-card">
				<div className="gui-settings-row">
					<div className="min-w-0 flex-1">
						<div className="gui-settings-row-label">识别方式</div>
						<div className="gui-settings-row-desc">
							{provider === "cloud"
								? "当前使用云端 API 转录，支持在下方选择主流服务商或自定义网关。"
								: "当前使用本机模型离线转录，无需配置 API Key。"}
						</div>
					</div>
					<Segmented
						value={provider}
						onChange={selectProviderMode}
						options={[
							{ value: "local", label: "本地模型" },
							{ value: "cloud", label: "云端 API" },
						]}
					/>
				</div>

				<Reveal open={provider === "cloud"}>
					<div className="gui-cloud-stt-panel">
						<div className="gui-settings-row">
							<div className="min-w-0 flex-1">
								<div className="gui-settings-row-label">服务商预设</div>
								<div className="gui-settings-row-desc">
									一键填充接口地址与推荐模型，或切换到自定义兼容网关。
								</div>
							</div>
							<GuiSelect
								className="gui-settings-select !w-auto max-w-[240px]"
								value={activePresetId}
								onChange={val => selectCloudPreset(val as CloudPresetId)}
								options={[
									{ value: "openai", label: "OpenAI" },
									{ value: "groq", label: "Groq" },
									{ value: "siliconflow", label: "SiliconFlow" },
									{ value: "gemini", label: "Gemini（免费可用）" },
									{ value: "custom", label: "自定义网关" },
								]}
							/>
						</div>

						<div className="gui-settings-row gui-settings-row--stack">
							<div className="min-w-0 flex-1">
								<div className="gui-settings-row-label">识别模型</div>
								<div className="gui-settings-row-desc">
									可直接点选推荐模型，也可在下方输入框填写任意兼容模型 ID。
								</div>
							</div>
							<PresetCombobox
								value={model}
								presets={modelPresets}
								placeholder={activePreset?.defaultModel ?? "gpt-4o-mini-transcribe"}
								ariaLabel="云端识别模型"
								onChange={setModel}
								onCommit={val =>
									commit(
										"stt.cloudModel",
										val.trim() || activePreset?.defaultModel || "gpt-4o-mini-transcribe",
									)
								}
							/>
						</div>

						<div className="gui-settings-row gui-settings-row--stack">
							<div className="min-w-0 flex-1">
								<div className="gui-settings-row-label">接口地址（Base URL）</div>
								<div className="gui-settings-row-desc">
									{isGemini
										? "自动拼接 /v1beta/interactions；默认使用 Google Gemini 官方地址。"
										: "自动拼接 /audio/transcriptions；留空默认 OpenAI 官方地址。"}
								</div>
							</div>
							<input
								type="url"
								className="gui-input"
								value={baseUrl}
								placeholder={
									isGemini ? "https://generativelanguage.googleapis.com/v1beta" : "https://api.openai.com/v1"
								}
								aria-label="云端接口地址"
								onChange={e => setBaseUrl(e.target.value)}
								onBlur={e => {
									const v = e.target.value.trim();
									commit("stt.cloudBaseUrl", v);
									refreshCloudStatus(v);
								}}
							/>
						</div>

						<div className="gui-settings-row gui-settings-row--stack">
							<div className="flex w-full items-start justify-between gap-3">
								<div className="min-w-0 flex-1">
									<div className="gui-settings-row-label">API Key</div>
									<div className="gui-settings-row-desc">
										{envKeySource && !apiKey.trim()
											? envKeySource === "Providers (Gemini)"
												? "已自动复用「模型与供应商」中的 Gemini 凭据，留空即可直接使用。"
												: `已自动检测到环境变量 ${envKeySource}，留空即可直接使用。`
											: isGemini
												? "留空时自动复用「模型与供应商」中的 Gemini 凭据，或读取环境变量 GEMINI_API_KEY / GOOGLE_API_KEY。"
												: "留空时自动尝试读取 OPENAI_API_KEY / GROQ_API_KEY / SILICONFLOW_API_KEY / GEMINI_API_KEY。"}
									</div>
								</div>
								<FeedbackActionButton
									idleLabel="测试连接"
									loadingLabel="测试中…"
									successLabel="已连通"
									errorLabel="连接失败"
									idleIcon={PlugIconData}
									disabled={!rpc}
									onAction={handleTestConnection}
								/>
							</div>
							<div className="gui-secret-input-wrap">
								<input
									type={showKey ? "text" : "password"}
									className="gui-input gui-secret-input"
									value={apiKey}
									autoComplete="off"
									spellCheck={false}
									placeholder={
										envKeySource
											? envKeySource === "Providers (Gemini)"
												? "已复用提供商凭据（Gemini）"
												: `使用环境变量 ${envKeySource}`
											: isGemini
												? "AIza..."
												: "sk-..."
									}
									aria-label="云端 API Key"
									onChange={e => setApiKey(e.target.value)}
									onBlur={e => commit("stt.cloudApiKey", e.target.value.trim())}
								/>
								<button
									type="button"
									className="gui-secret-toggle"
									aria-label={showKey ? "隐藏 API Key" : "显示 API Key"}
									title={showKey ? "隐藏 API Key" : "显示 API Key"}
									onClick={() => setShowKey(v => !v)}
								>
									<MorphIcon
										icon={showKey ? EyeOffIconData : EyeIconData}
										size={14}
										spring="snappy"
										reducedMotion="user"
									/>
								</button>
							</div>
							{testNote && (
								<div className={`gui-cloud-stt-status${testNote.ok ? " is-ok" : " is-err"}`} role="status">
									{testNote.text}
								</div>
							)}
						</div>

						<div className="gui-settings-row gui-settings-row--stack">
							<div className="min-w-0 flex-1">
								<div className="gui-settings-row-label">领域词表提示（可选）</div>
								<div className="gui-settings-row-desc">
									{isGemini
										? "填写常见术语或英文缩写，将映射为 Gemini custom_vocabulary（最多 1,000 条），并自动合并「听写处理步骤 → 常用词替换」目标词。"
										: "填写常见术语或英文缩写，会自动与“听写处理步骤 → 常用词替换”中的目标词合并发送。"}
								</div>
							</div>
							<input
								type="text"
								className="gui-input"
								value={prompt}
								placeholder={
									isGemini
										? "例如：MusePi, Gemini, TypeScript, Electron"
										: "例如：MusePi, SenseVoice, TypeScript, Electron"
								}
								aria-label="领域词表提示"
								onChange={e => setPrompt(e.target.value)}
								onBlur={e => commit("stt.cloudPrompt", e.target.value.trim())}
							/>
						</div>

						<div className="gui-settings-row">
							<div className="min-w-0 flex-1">
								<div className="gui-settings-row-label">云端异常时自动回退到本地模型</div>
								<div className="gui-settings-row-desc">
									网络波动、超时或配额不足时，自动改用下方选定的本地模型完成本次听写。
								</div>
							</div>
							<Switch
								checked={fallbackLocal}
								ariaLabel="云端异常时自动回退到本地模型"
								onChange={() => {
									const next = !fallbackLocal;
									setFallbackLocal(next);
									commit("stt.cloudFallbackLocal", next);
									onStateChange?.({ provider, fallbackLocal: next });
								}}
							/>
						</div>
					</div>
				</Reveal>
			</div>
		</div>
	);
}
