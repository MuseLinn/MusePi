import {
	type AccentPreference,
	getLocaleSnapshot,
	type RpcClient,
	setAccentPreference,
	setLocale,
	type TranslationKey,
	t,
} from "@musepi/client-core";
import { readInterfaceLayout, setInterfaceLayout } from "@musepi/client-core/src/lib/interface-layout";
import { setSessionTabsEnabled } from "@musepi/client-core/src/lib/session-tabs";
import { setThemePreference } from "@musepi/client-core/src/lib/theme";
import { STATS_MODE_EVENT, STATS_MODE_KEY } from "@musepi/client-ui-composer/src/composer/stats-pills";
import { useCallback, useEffect, useMemo, useState } from "react";

/** Persisted search helper model key (`provider/id` format; empty = follow `smol` role). */
export const SEARCH_AGENT_MODEL_KEY = "musepi-gui-search-agent-model";
export const SEARCH_AGENT_MODEL_EVENT = "musepi-search-agent-model-changed";
export const SEARCH_AGENT_AUTO_VALUE = "__auto__";

export interface SearchModelOption {
	value: string;
	label: string;
}

interface AvailableModelRow {
	provider: string;
	id: string;
	name?: string;
	isDefault?: boolean;
}

/** Compact display name for a `provider/id` ref (display-only; identity stays `provider/id`). */
export function formatShortModelLabel(model: string | null | undefined): string {
	const normalized = normalizeProviderModelId(model);
	if (!normalized) return t("settings.searchAgentModelAuto");
	const slash = normalized.indexOf("/");
	return slash >= 0 ? normalized.slice(slash + 1) : normalized;
}

/** Validate strict `provider/id` format (never accept a bare model id). */
export function normalizeProviderModelId(raw: string | null | undefined): string | null {
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	if (!trimmed) return null;
	const slash = trimmed.indexOf("/");
	if (slash <= 0 || slash === trimmed.length - 1) return null;
	// Strip optional `:thinkingLevel` suffix from role values (e.g. `openai/gpt-4o-mini:low`).
	const provider = trimmed.slice(0, slash).trim();
	const modelPart =
		trimmed
			.slice(slash + 1)
			.split(":")[0]
			?.trim() ?? "";
	if (!provider || !modelPart) return null;
	return `${provider}/${modelPart}`;
}

export function readSearchAgentModel(): string | null {
	if (typeof localStorage === "undefined") return null;
	try {
		return normalizeProviderModelId(localStorage.getItem(SEARCH_AGENT_MODEL_KEY));
	} catch {
		return null;
	}
}

export function writeSearchAgentModel(model: string | null): void {
	if (typeof localStorage === "undefined") return;
	const normalized = normalizeProviderModelId(model);
	try {
		if (normalized) localStorage.setItem(SEARCH_AGENT_MODEL_KEY, normalized);
		else localStorage.removeItem(SEARCH_AGENT_MODEL_KEY);
	} catch {
		// Ignore quota / unavailable storage.
	}
	if (typeof window !== "undefined") {
		window.dispatchEvent(new CustomEvent(SEARCH_AGENT_MODEL_EVENT, { detail: { model: normalized } }));
	}
}

/** Resolve the daemon's configured fast/smol role model (`provider/id`). */
export function extractSmolRoleModel(roleModels: unknown): string | null {
	if (!roleModels || typeof roleModels !== "object") return null;
	const map = roleModels as Record<string, unknown>;
	for (const key of ["smol", "fast", "default"] as const) {
		const candidate = normalizeProviderModelId(typeof map[key] === "string" ? map[key] : null);
		if (candidate) return candidate;
	}
	return null;
}

/** Shared hook for the configurable search helper model (`musepi-gui-search-agent-model`). */
export function useSearchAgentModel(rpc: RpcClient | null | undefined): {
	/** Explicit user override (`provider/id`), or null when following `smol`. */
	selectedModel: string | null;
	/** Effective `provider/id` model that will execute agent search/config requests. */
	effectiveModel: string | null;
	/** Active daemon `smol` role default (`provider/id`) if known. */
	smolDefault: string | null;
	/** True when a daemon RPC client is attached. */
	connected: boolean;
	/** Picker options starting with Auto (`__auto__`) followed by registered `provider/id` models. */
	options: SearchModelOption[];
	setSelectedModel(value: string): void;
} {
	const [selectedModel, setSelectedModelState] = useState<string | null>(() => readSearchAgentModel());
	const [smolDefault, setSmolDefault] = useState<string | null>(null);
	const [defaultAvailable, setDefaultAvailable] = useState<string | null>(null);
	const [resolvedBareSmol, setResolvedBareSmol] = useState<string | null>(null);
	const [available, setAvailable] = useState<SearchModelOption[]>([]);

	useEffect(() => {
		const onSync = (): void => setSelectedModelState(readSearchAgentModel());
		window.addEventListener(SEARCH_AGENT_MODEL_EVENT, onSync);
		window.addEventListener("storage", onSync);
		return () => {
			window.removeEventListener(SEARCH_AGENT_MODEL_EVENT, onSync);
			window.removeEventListener("storage", onSync);
		};
	}, []);

	useEffect(() => {
		if (!rpc) {
			setAvailable([]);
			setDefaultAvailable(null);
			setSmolDefault(null);
			setResolvedBareSmol(null);
			return;
		}
		let alive = true;
		void rpc
			.request<AvailableModelRow[]>("models.listAvailable", {})
			.then(rows => {
				if (!alive || !Array.isArray(rows)) return;
				const seen = new Set<string>();
				const list: SearchModelOption[] = [];
				let fallbackDefault: string | null = null;
				for (const row of rows) {
					if (!row || typeof row.provider !== "string" || typeof row.id !== "string") continue;
					const ref = normalizeProviderModelId(`${row.provider}/${row.id}`);
					if (!ref || seen.has(ref)) continue;
					seen.add(ref);
					if (row.isDefault && !fallbackDefault) fallbackDefault = ref;
					list.push({
						value: ref,
						label: row.name ? `${row.name} · ${ref}` : ref,
					});
				}
				setAvailable(list);
				setDefaultAvailable(fallbackDefault);
			})
			.catch(() => {});

		void rpc
			.request<Record<string, unknown>>("settings.get", { keys: ["modelRoles", "resolvedRoleModels"] })
			.then(res => {
				if (!alive || !res) return;
				const resolved = extractSmolRoleModel(res.modelRoles);
				if (resolved) {
					setSmolDefault(resolved);
					return;
				}
				const resolvedMap = res.resolvedRoleModels as
					| Record<string, { id?: string } | null | undefined>
					| undefined;
				const candidateId = resolvedMap?.smol?.id ?? resolvedMap?.default?.id;
				if (typeof candidateId === "string" && candidateId.trim()) {
					const asComposite = normalizeProviderModelId(candidateId);
					if (asComposite) setSmolDefault(asComposite);
					else setResolvedBareSmol(candidateId.trim());
				}
			})
			.catch(() => {});

		return () => {
			alive = false;
		};
	}, [rpc]);

	const matchedResolvedSmol = useMemo(() => {
		if (smolDefault || !resolvedBareSmol) return null;
		const hit = available.find(item => item.value.endsWith(`/${resolvedBareSmol}`));
		return hit?.value ?? null;
	}, [available, resolvedBareSmol, smolDefault]);

	const resolvedSmolDefault = smolDefault ?? matchedResolvedSmol;

	const setSelectedModel = useCallback((value: string): void => {
		const next = value === SEARCH_AGENT_AUTO_VALUE ? null : normalizeProviderModelId(value);
		setSelectedModelState(next);
		writeSearchAgentModel(next);
	}, []);

	const effectiveModel = selectedModel ?? resolvedSmolDefault ?? defaultAvailable ?? available[0]?.value ?? null;

	const options = useMemo<SearchModelOption[]>(() => {
		const autoLabel = resolvedSmolDefault
			? t("settings.searchAgentModelAutoWithId", { model: resolvedSmolDefault })
			: t("settings.searchAgentModelAuto");
		const list: SearchModelOption[] = [{ value: SEARCH_AGENT_AUTO_VALUE, label: autoLabel }, ...available];
		if (selectedModel && !list.some(item => item.value === selectedModel)) {
			list.push({ value: selectedModel, label: selectedModel });
		}
		return list;
	}, [available, resolvedSmolDefault, selectedModel]);

	return {
		selectedModel,
		effectiveModel,
		smolDefault: resolvedSmolDefault,
		connected: Boolean(rpc),
		options,
		setSelectedModel,
	};
}

/**
 * Rich bilingual settings index (modeled on `ds-bot`'s `settings-palette.js`),
 * covering every MusePi settings page and key controls in both en-US & zh-CN.
 */
export interface BilingualSettingEntry {
	id: string;
	section: string;
	icon: string;
	labelKey: TranslationKey;
	settingKey?: string;
	keywords: string;
}

export const BILINGUAL_SETTINGS_ENTRIES: readonly BilingualSettingEntry[] = [
	{
		id: "overview",
		section: "overview",
		icon: "eye",
		labelKey: "settings.overview",
		keywords: "overview home status summary health daemon 概览 首页 状态 摘要 总览",
	},
	{
		id: "general",
		section: "general",
		icon: "settings-3",
		labelKey: "settings.general2",
		keywords:
			"general basics language timezone update channel caffeinate sleep storage path about feedback version 通用 语言 时区 更新 防休眠 存储 路径 关于 版本 反馈",
	},
	{
		id: "appearance",
		section: "appearance",
		icon: "palette",
		labelKey: "settings.appearance",
		keywords:
			"appearance theme dark light system accent color font size scale density motion radius glass wallpaper bubble layout 外观 主题 深色 暗色 浅色 亮色 强调色 颜色 字体 字号 密度 动效 动画 圆角 玻璃 壁纸 气泡 布局",
	},
	{
		id: "appearance-font",
		section: "appearance",
		icon: "palette",
		labelKey: "settings.appearance",
		settingKey: "ui.fontSize",
		keywords: "font size text scale larger smaller zoom typography 字体 字号 调大 调小 放大 缩小 文字大小",
	},
	{
		id: "notifications",
		section: "notifications",
		icon: "notification-3",
		labelKey: "settings.notificationsSound",
		keywords:
			"notifications sound sfx alert chime mute desktop badge banner 通知 音效 声音 提示音 提醒 静音 角标 横幅",
	},
	{
		id: "pet",
		section: "pet",
		icon: "robot-2",
		labelKey: "settings.agentCompanion",
		keywords: "pet companion avatar mascot desktop buddy animation skin 桌宠 宠物 伙伴 伴侣 形象 皮肤 挂件",
	},
	{
		id: "shortcuts",
		section: "shortcuts",
		icon: "command",
		labelKey: "general.shortcuts",
		keywords: "shortcuts hotkey keybind keyboard bindings command palette 快捷键 热键 按键 绑定 键盘",
	},
	{
		id: "session-memory",
		section: "session-memory",
		icon: "brain",
		labelKey: "settings.sessionMemory",
		keywords:
			"session memory history resume archive recall vector embedding composer paste mention suggestion prompt 会话 记忆 历史 恢复 归档 召回 上下文 粘贴 提及 提示词 建议",
	},
	{
		id: "interaction",
		section: "interaction",
		icon: "shuffle",
		labelKey: "settings.interaction",
		keywords:
			"interaction enter send newline completion scroll cursor caret ime 交互 回车 发送 换行 补全 滚动 光标 输入法",
	},
	{
		id: "voice",
		section: "voice",
		icon: "mic",
		labelKey: "voice settings",
		keywords:
			"voice speech stt tts microphone mic dictation read aloud audio orb full duplex speaker voiceprint sensevoice whisper kokoro melotts 语音 播报 朗读 听写 麦克风 音色 识别 模型 光球 全双工 声纹 语音输入 语音输出",
	},
	{
		id: "context",
		section: "context",
		icon: "stack",
		labelKey: "settings.context",
		keywords: "context window compaction compact token limit summary 上下文 压缩 窗口 令牌 上限 预算",
	},
	{
		id: "modes",
		section: "modes",
		icon: "stack",
		labelKey: "settings.modesTitle",
		keywords: "modes preset persona profile work design agent role 模式 预设 角色 模板",
	},
	{
		id: "project",
		section: "project",
		icon: "folder",
		labelKey: "settings.project",
		keywords: "project workspace folder directory budget override 项目 工作区 目录 文件夹 预算",
	},
	{
		id: "git",
		section: "git",
		icon: "git-branch",
		labelKey: "general.gitSettings",
		keywords:
			"git github account auth oauth login commit push pull repo repository avatar ssh token system 账户与系统 账号 账户 仓库 提交 推送 拉取 登录 认证 头像",
	},
	{
		id: "files",
		section: "files",
		icon: "file-text",
		labelKey: "general.filesLsp",
		keywords: "files lsp language server index search ignore exclude 文件 语言服务 索引 忽略 排除",
	},
	{
		id: "shell",
		section: "shell",
		icon: "terminal-window",
		labelKey: "settings.shell",
		keywords: "shell terminal bash zsh powershell pty env timeout sandbox command 终端 命令行 环境 超时 沙箱",
	},
	{
		id: "tools",
		section: "tools",
		icon: "plug-2",
		labelKey: "settings.tools",
		keywords: "tools approval permission confirm auto sandbox policy 工具 权限 审批 批准 自动确认",
	},
	{
		id: "browser",
		section: "browser",
		icon: "compass-3",
		labelKey: "settings.browser",
		keywords:
			"browser web cua computer use proxy network cookies chrome playwright relay screenshot import 浏览器 网页 电脑操控 代理 网络 截图 中继 扩展",
	},
	{
		id: "media",
		section: "media",
		icon: "image-download",
		labelKey: "settings.imageVideoGeneration",
		keywords: "media image video generation draw render 文生图 图像生成 视频生成 绘图 媒体",
	},
	{
		id: "model",
		section: "model",
		icon: "ai-agent",
		labelKey: "settings.modelSettings",
		keywords:
			"model models provider providers api key openai anthropic claude gemini deepseek role smol orchestrator thinking reasoning endpoint custom default 对话与模型 模型与用量 服务商管理 默认模型 模型 供应商 服务商 密钥 角色 编排 思考 推理 自定义 接口",
	},
	{
		id: "skills",
		section: "skills",
		icon: "sparkling",
		labelKey: "tools.extensionsPlugins",
		keywords: "skills extensions plugins market install bundle 技能 插件 扩展 市场 安装",
	},
	{
		id: "subagents",
		section: "subagents",
		icon: "user",
		labelKey: "settings.tasksSubagents",
		keywords: "subagents swarm task parallel concurrency worker coordinator 子代理 子智能体 编排 任务 并行 并发",
	},
	{
		id: "bots",
		section: "bots",
		icon: "robot",
		labelKey: "settings.botManagement",
		keywords: "bots team roster im wechat feishu dingtalk telegram discord slack 机器人 团队 成员 微信 飞书 钉钉",
	},
	{
		id: "connectors",
		section: "connectors",
		icon: "plug",
		labelKey: "settings.connectors",
		keywords: "connectors mcp remote oauth server market integration 连接器 远端 授权 服务 集成",
	},
	{
		id: "secrets",
		section: "secrets",
		icon: "key",
		labelKey: "settings.secrets",
		keywords:
			"secrets vault encrypted keychain password passphrase token env 保险库 密钥 加密 钥匙串 口令 凭据 环境变量",
	},
	{
		id: "commands",
		section: "commands",
		icon: "terminal-box",
		labelKey: "settings.commands",
		keywords: "commands slash custom quick prompt 命令 斜杠 自定义 快捷命令",
	},
	{
		id: "hooks",
		section: "hooks",
		icon: "node-tree",
		labelKey: "settings.hooks",
		keywords: "hooks lifecycle event trigger script toml 钩子 事件 触发 脚本",
	},
	{
		id: "indexes",
		section: "indexes",
		icon: "book",
		labelKey: "settings.indexLibrary",
		keywords: "indexes codebase library scan workspace 索引 库 代码库 扫描",
	},
	{
		id: "usage",
		section: "usage",
		icon: "star",
		labelKey: "settings.usageStatistics",
		keywords:
			"usage stats token cost billing monthly chart quota system 账户与系统 模型与用量 用量 统计 成本 消耗 配额 图表 账单",
	},
	{
		id: "migration",
		section: "migration",
		icon: "download",
		labelKey: "settings.dataMigration",
		keywords:
			"migration import export backup sessions data advanced 账户与系统 更多高级设置 迁移 导入 导出 备份 会话数据",
	},
] as const;

export interface BilingualSearchHit {
	id: string;
	section: string;
	icon: string;
	title: string;
	settingKey?: string;
	score: number;
}

/** Tokenize query supporting both space-separated English terms and CJK segments. */
function tokenizeQuery(raw: string): string[] {
	return raw
		.trim()
		.toLowerCase()
		.split(/[\s,，。、；;:+/]+/)
		.filter(Boolean);
}

/** Bilingual ranked search over all settings sections & sub-controls (`ds-bot` parity). */
export function searchBilingualSettings(
	query: string,
	options?: { allowedSections?: ReadonlySet<string>; limit?: number },
): BilingualSearchHit[] {
	const raw = query.trim().toLowerCase();
	if (!raw) return [];
	const tokens = tokenizeQuery(raw);
	const limit = options?.limit ?? 8;
	const seenSections = new Set<string>();
	const scored: BilingualSearchHit[] = [];

	for (const entry of BILINGUAL_SETTINGS_ENTRIES) {
		if (options?.allowedSections && !options.allowedSections.has(entry.section)) continue;
		const title = t(entry.labelKey);
		const titleLower = title.toLowerCase();
		const haystack = `${titleLower} ${entry.section.toLowerCase()} ${entry.keywords.toLowerCase()}`;

		let score = 0;
		if (titleLower === raw || entry.section === raw) score = 100;
		else if (titleLower.startsWith(raw)) score = 80;
		else if (tokens.every(tok => titleLower.includes(tok))) score = 65;
		else if (tokens.every(tok => haystack.includes(tok))) score = 45;
		else {
			// Also match when a CJK phrase contains known section keywords (e.g. "配置 git 账号" or "开启语音播报").
			const keywordTokens = entry.keywords
				.toLowerCase()
				.split(/\s+/)
				.filter(k => k.length >= 2);
			let hits = 0;
			for (const kw of keywordTokens) {
				if (raw.includes(kw)) hits += kw.length >= 3 ? 2 : 1;
			}
			if (hits > 0) score = Math.min(40, 12 + hits * 8);
		}
		if (score <= 0) continue;
		const dedupeKey = `${entry.section}:${entry.settingKey ?? ""}`;
		if (seenSections.has(dedupeKey)) continue;
		seenSections.add(dedupeKey);
		scored.push({
			id: entry.id,
			section: entry.section,
			icon: entry.icon,
			title,
			settingKey: entry.settingKey,
			score,
		});
	}

	return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}

export type LocalSettingsAction =
	| { kind: "theme"; value: "dark" | "light" | "system"; label: string }
	| { kind: "fontSize"; value: 14 | 15 | 17; label: string }
	| { kind: "locale"; value: "en-US" | "zh-CN"; label: string }
	| { kind: "accent"; value: AccentPreference; label: string }
	| { kind: "voiceAutoRead"; value: boolean; label: string }
	| { kind: "sessionTabs"; value: boolean; label: string };

export interface ResolvedSettingsIntent {
	actions: LocalSettingsAction[];
	targetSection: string | null;
	targetSettingKey?: string;
	summaryLabels: string[];
	hasLocalActions: boolean;
	/** Open-ended diagnostic/how-to request better handled by the live AI assistant. */
	preferLiveAgent: boolean;
}

/**
 * Deterministic natural-language settings intent resolver.
 * Supports compound commands (e.g. "把字体调大并切换深色模式") as well as
 * single actions ("开启语音播报", "switch to dark mode") and routing intents
 * ("配置 git 账号").
 */
export function resolveNaturalSettingsIntent(query: string): ResolvedSettingsIntent {
	const raw = query.trim();
	const q = raw.toLowerCase();
	if (!q) {
		return { actions: [], targetSection: null, summaryLabels: [], hasLocalActions: false, preferLiveAgent: false };
	}

	const actions: LocalSettingsAction[] = [];
	let targetSection: string | null = null;
	let targetSettingKey: string | undefined;

	// 1. Theme (dark / light / system)
	if (/(深色|暗色|夜间|黑夜|dark\s*mode|dark\s*theme|\bdark\b)/.test(q)) {
		actions.push({ kind: "theme", value: "dark", label: t("settings.searchAgentActionDark") });
		targetSection ??= "appearance";
	} else if (/(浅色|亮色|白天|日间|light\s*mode|light\s*theme|\blight\b)/.test(q)) {
		actions.push({ kind: "theme", value: "light", label: t("settings.searchAgentActionLight") });
		targetSection ??= "appearance";
	} else if (/(跟随系统|系统主题|follow\s*system|system\s*theme)/.test(q)) {
		actions.push({ kind: "theme", value: "system", label: t("settings.searchAgentActionSystem") });
		targetSection ??= "appearance";
	}

	// 2. Font size (larger / smaller / default)
	if (
		/(字体调大|字号调大|放大字体|大号字体|大字体|调大字体|字大一点|larger\s*font|bigger\s*font|increase\s*font|font\s*size\s*up)/.test(
			q,
		)
	) {
		actions.push({ kind: "fontSize", value: 17, label: t("settings.searchAgentActionFontLarge") });
		targetSection ??= "appearance";
		targetSettingKey ??= "ui.fontSize";
	} else if (
		/(字体调小|字号调小|缩小字体|小号字体|小字体|调小字体|smaller\s*font|decrease\s*font|font\s*size\s*down)/.test(q)
	) {
		actions.push({ kind: "fontSize", value: 14, label: t("settings.searchAgentActionFontSmall") });
		targetSection ??= "appearance";
		targetSettingKey ??= "ui.fontSize";
	} else if (/(默认字体|默认字号|重置字体|reset\s*font|default\s*font)/.test(q)) {
		actions.push({ kind: "fontSize", value: 15, label: t("settings.searchAgentActionFontDefault") });
		targetSection ??= "appearance";
		targetSettingKey ??= "ui.fontSize";
	}

	// 3. Language switch
	if (/(切换英文|改成英文|英文界面|switch\s*to\s*english|use\s*english)/.test(q)) {
		actions.push({ kind: "locale", value: "en-US", label: t("settings.searchAgentActionLocaleEn") });
		targetSection ??= "general";
	} else if (/(切换中文|改成中文|中文界面|switch\s*to\s*chinese|use\s*chinese)/.test(q)) {
		actions.push({ kind: "locale", value: "zh-CN", label: t("settings.searchAgentActionLocaleZh") });
		targetSection ??= "general";
	}

	// 4. Accent color
	if (/(海洋蓝|ocean\s*accent|accent\s*ocean)/.test(q)) {
		actions.push({
			kind: "accent",
			value: "ocean",
			label: t("settings.searchAgentActionAccent", { accent: t("settings.accentOcean") }),
		});
		targetSection ??= "appearance";
	} else if (/(翡翠绿|jade\s*accent|accent\s*jade)/.test(q)) {
		actions.push({
			kind: "accent",
			value: "jade",
			label: t("settings.searchAgentActionAccent", { accent: t("settings.accentJade") }),
		});
		targetSection ??= "appearance";
	} else if (/(极简黑白|单色强调|mono\s*accent|monochrome)/.test(q)) {
		actions.push({
			kind: "accent",
			value: "mono",
			label: t("settings.searchAgentActionAccent", { accent: t("settings.accentMono") }),
		});
		targetSection ??= "appearance";
	}

	// 5. Voice read-aloud / TTS
	if (
		/(开启语音播报|打开语音播报|开启朗读|打开朗读|开启播报|enable\s*voice|enable\s*tts|auto\s*read\s*on|turn\s*on\s*read\s*aloud)/.test(
			q,
		)
	) {
		actions.push({ kind: "voiceAutoRead", value: true, label: t("settings.searchAgentActionVoiceOn") });
		targetSection = "voice";
		targetSettingKey = "tts.autoRead";
	} else if (/(关闭语音播报|关掉语音播报|关闭朗读|disable\s*voice|disable\s*tts|turn\s*off\s*read\s*aloud)/.test(q)) {
		actions.push({ kind: "voiceAutoRead", value: false, label: t("settings.searchAgentActionVoiceOff") });
		targetSection = "voice";
		targetSettingKey = "tts.autoRead";
	}

	// 6. Session tabs
	if (/(开启多标签|打开标签页|开启会话标签|enable\s*session\s*tabs|turn\s*on\s*tabs)/.test(q)) {
		actions.push({ kind: "sessionTabs", value: true, label: t("settings.searchAgentActionTabsOn") });
	} else if (/(关闭多标签|隐藏标签页|关闭会话标签|disable\s*session\s*tabs|turn\s*off\s*tabs)/.test(q)) {
		actions.push({ kind: "sessionTabs", value: false, label: t("settings.searchAgentActionTabsOff") });
	}

	// 7. Routing fallback from bilingual index when no explicit targetSection yet
	if (!targetSection) {
		const hits = searchBilingualSettings(raw, { limit: 1 });
		if (hits[0]) {
			targetSection = hits[0].section;
			targetSettingKey = hits[0].settingKey;
		}
	}

	const hasLocalActions = actions.length > 0;
	const preferLiveAgent =
		!hasLocalActions &&
		/(为什么|帮我|怎么|如何|检查|排查|分析|诊断|help\s+me|why\s+|how\s+to|how\s+do|debug|diagnose|troubleshoot|explain|\?|？)/i.test(
			raw,
		);

	return {
		actions,
		targetSection,
		targetSettingKey,
		summaryLabels: actions.map(a => a.label),
		hasLocalActions,
		preferLiveAgent,
	};
}

/** Decide whether a query should surface the AI assistant action card. */
export function isNaturalLanguageQuery(query: string): boolean {
	const trimmed = query.trim();
	if (trimmed.length < 2) return false;
	const intent = resolveNaturalSettingsIntent(trimmed);
	if (intent.hasLocalActions) return true;
	// Multi-word sentence or CJK phrase (>= 3 chars) or explicit action verbs.
	if (trimmed.split(/\s+/).length >= 2) return true;
	if (/[\u4e00-\u9fff]{3,}/.test(trimmed)) return true;
	if (
		/(配置|设置|开启|关闭|切换|修改|调大|调小|定位|怎么|如何|set|enable|disable|change|configure|turn|open)/i.test(
			trimmed,
		)
	) {
		return true;
	}
	return false;
}

export interface SearchAgentExecutionResult {
	ok: boolean;
	kind: "applied" | "navigated" | "dispatched" | "offline" | "error";
	message: string;
	appliedSummaries: string[];
	targetSection: string | null;
	modelUsed: string | null;
}

function isTransportDisconnectError(err: unknown): boolean {
	const msg = err instanceof Error ? err.message.toLowerCase() : String(err ?? "").toLowerCase();
	return (
		msg.includes("not connected") ||
		msg.includes("connection closed") ||
		msg.includes("cannot connect") ||
		msg.includes("econnrefused") ||
		msg.includes("websocket") ||
		msg.includes("socket")
	);
}

function applyDesktopFontScale(px: 14 | 15 | 17): void {
	try {
		localStorage.setItem("musepi-gui-font-scale", String(px));
		localStorage.setItem("musepi-gui-chat-font-size", String(px));
	} catch {
		// ignore
	}
	if (typeof document !== "undefined") {
		document.documentElement.style.setProperty("--tr-font-size", `${px}px`);
		document.documentElement.style.setProperty("--gui-font-scale", String(px));
	}
	if (typeof window !== "undefined") {
		window.dispatchEvent(new CustomEvent("musepi-gui-font-scale-changed", { detail: { size: px } }));
	}
}

/**
 * Execute a natural-language settings intent:
 * 1. Applies any matched deterministic local settings immediately (and persists
 *    daemon-backed keys via `settings.set` when `rpc` is connected).
 * 2. Navigates to the relevant settings page if requested.
 * 3. For open-ended requests with no local action (or when `forceLiveAgent`),
 *    hands off to the connected daemon using the configured `provider/id`
 *    search helper model.
 */
export async function executeSearchAgentIntent({
	query,
	rpc,
	model,
	cwd,
	onNavigate,
	onSelectSession,
	sectionLabel,
	forceLiveAgent = false,
}: {
	query: string;
	rpc?: RpcClient | null;
	model?: string | null;
	cwd?: string | null;
	onNavigate?(section: string, key?: string): void;
	onSelectSession?(sessionId: string): void;
	sectionLabel?(section: string): string;
	forceLiveAgent?: boolean;
}): Promise<SearchAgentExecutionResult> {
	const intent = resolveNaturalSettingsIntent(query);
	const modelUsed = normalizeProviderModelId(model ?? readSearchAgentModel());

	if (intent.hasLocalActions && !forceLiveAgent) {
		for (const action of intent.actions) {
			if (action.kind === "theme") {
				setThemePreference(action.value);
			} else if (action.kind === "fontSize") {
				applyDesktopFontScale(action.value);
			} else if (action.kind === "locale") {
				try {
					localStorage.setItem("omp.collab.locale", action.value);
				} catch {
					// ignore
				}
				setLocale(action.value);
			} else if (action.kind === "accent") {
				setAccentPreference(action.value);
			} else if (action.kind === "sessionTabs") {
				setSessionTabsEnabled(action.value);
			} else if (action.kind === "voiceAutoRead") {
				if (rpc) {
					await rpc.request("settings.set", { key: "tts.autoRead", value: action.value }).catch(() => {});
				}
			}
		}
		if (intent.targetSection && onNavigate) {
			onNavigate(intent.targetSection, intent.targetSettingKey ?? "");
		}
		const summary = intent.summaryLabels.join(" · ");
		return {
			ok: true,
			kind: "applied",
			message: t("settings.searchAgentApplied", { summary }),
			appliedSummaries: intent.summaryLabels,
			targetSection: intent.targetSection,
			modelUsed,
		};
	}

	if (intent.targetSection && onNavigate && !forceLiveAgent && !intent.preferLiveAgent) {
		onNavigate(intent.targetSection, intent.targetSettingKey ?? "");
		const label = sectionLabel?.(intent.targetSection) ?? intent.targetSection;
		return {
			ok: true,
			kind: "navigated",
			message: t("settings.searchAgentOpened", { section: label }),
			appliedSummaries: [],
			targetSection: intent.targetSection,
			modelUsed,
		};
	}

	if (!rpc) {
		return {
			ok: false,
			kind: "offline",
			message: t("settings.searchAgentDisconnected"),
			appliedSummaries: [],
			targetSection: intent.targetSection,
			modelUsed,
		};
	}

	// Live daemon handoff using the configured search helper model (`provider/id`).
	const locale = getLocaleSnapshot();
	const promptText = locale.startsWith("zh")
		? `请帮我定位或应用以下 MusePi 设置需求：${query.trim()}`
		: `Help me locate or apply this MusePi settings request: ${query.trim()}`;
	try {
		const createParams: Record<string, unknown> = {};
		if (modelUsed) createParams.modelPattern = modelUsed;
		if (cwd?.trim()) createParams.cwd = cwd.trim();
		const created = await rpc.request<{ sessionId?: string; id?: string }>("session.create", createParams, {
			timeoutMs: 120_000,
		});
		const sid = created?.sessionId ?? created?.id;
		if (sid) {
			await rpc.request("session.send", { sessionId: sid, text: promptText });
			onSelectSession?.(sid);
		}
		return {
			ok: true,
			kind: "dispatched",
			message: t("settings.searchAgentSent", { model: modelUsed ?? t("settings.searchAgentModelAuto") }),
			appliedSummaries: [],
			targetSection: intent.targetSection,
			modelUsed,
		};
	} catch (err) {
		if (isTransportDisconnectError(err)) {
			return {
				ok: false,
				kind: "offline",
				message: t("settings.searchAgentDisconnected"),
				appliedSummaries: [],
				targetSection: intent.targetSection,
				modelUsed,
			};
		}
		const errMsg =
			err instanceof Error && err.message.trim() ? err.message.trim() : t("settings.searchAgentDisconnected");
		return {
			ok: false,
			kind: "error",
			message: errMsg,
			appliedSummaries: [],
			targetSection: intent.targetSection,
			modelUsed,
		};
	}
}

// ── Agent-First Actionable Settings Catalog & Live LLM Lifecycle (Wave 20A) ──

export type SettingControlKind = "segmented" | "toggle" | "select";
export type ActionableSettingValue = string | boolean | number;

export interface ActionableSettingOption {
	value: ActionableSettingValue;
	label: () => string;
}

export interface ActionableSettingDef {
	key: string;
	section: string;
	settingKey?: string;
	control: SettingControlKind;
	label: () => string;
	description: () => string;
	keywords: string;
	options: readonly ActionableSettingOption[];
	readCurrent(): ActionableSettingValue;
	applyValue(value: ActionableSettingValue, rpc?: RpcClient | null): Promise<void>;
	formatValue(value: ActionableSettingValue): string;
}

function safeReadStorage(key: string): string | null {
	if (typeof localStorage === "undefined") return null;
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

function safeWriteStorage(key: string, value: string): void {
	if (typeof localStorage === "undefined") return;
	try {
		localStorage.setItem(key, value);
	} catch {
		// ignore quota / unavailable storage
	}
}

function readThemePref(): "dark" | "light" | "system" {
	const raw = safeReadStorage("musepi.theme.preference.v1") ?? safeReadStorage("omp-collab-theme");
	return raw === "dark" || raw === "light" || raw === "system" ? raw : "system";
}

function readAccentPref(): AccentPreference {
	const raw = safeReadStorage("musepi.theme.accent.v1") ?? safeReadStorage("omp-collab-accent");
	return raw === "brand" || raw === "mono" || raw === "ocean" || raw === "jade" || raw === "theme" ? raw : "theme";
}

function readDesktopFontScale(): 14 | 15 | 17 {
	const raw = Number(safeReadStorage("musepi-gui-font-scale") ?? 15);
	if (raw <= 14) return 14;
	if (raw >= 17) return 17;
	return 15;
}

function readStatsModePref(): "detailed" | "compact" {
	return safeReadStorage(STATS_MODE_KEY) === "compact" ? "compact" : "detailed";
}

function readVoiceAutoReadPref(): boolean {
	return safeReadStorage("omp.collab.tts.autoRead") === "1";
}

function readNotifyPref(): boolean {
	return safeReadStorage("musepi-gui-notify") !== "0";
}

function readSessionTabsPref(): boolean {
	return safeReadStorage("musepi-gui-session-tabs") === "1";
}

function readStreamingCaretPref(): boolean {
	return safeReadStorage("musepi-gui-chat-caret") !== "0";
}

function formatOptionLabel(options: readonly ActionableSettingOption[], value: ActionableSettingValue): string {
	const match = options.find(opt => opt.value === value);
	return match ? match.label() : String(value);
}

/**
 * Real, executable settings catalog exposed to the search AI assistant.
 * Every entry binds directly to MusePi's canonical persistence keys & events
 * so Proposal Cards always display the true current value and persist edits
 * immediately.
 */
export const ACTIONABLE_SETTINGS_CATALOG: readonly ActionableSettingDef[] = [
	{
		key: "theme",
		section: "appearance",
		settingKey: "musepi.theme.preference.v1",
		control: "segmented",
		label: () => t("settings.searchAgentSettingTheme"),
		description: () => "Color scheme: dark, light, or follow system",
		keywords: "theme dark light system 主题 深色 浅色 跟随系统",
		options: [
			{ value: "dark", label: () => t("settings.searchAgentOptDark") },
			{ value: "light", label: () => t("settings.searchAgentOptLight") },
			{ value: "system", label: () => t("settings.searchAgentOptSystem") },
		],
		readCurrent: readThemePref,
		applyValue: async value => {
			if (value === "dark" || value === "light" || value === "system") setThemePreference(value);
		},
		formatValue(value) {
			return formatOptionLabel(this.options, value);
		},
	},
	{
		key: "fontSize",
		section: "appearance",
		settingKey: "ui.fontSize",
		control: "segmented",
		label: () => t("settings.searchAgentSettingFontSize"),
		description: () => "Interface & chat font size in px (14, 15, 17)",
		keywords: "font size text scale 字号 字体 放大 缩小",
		options: [
			{ value: 14, label: () => "14px" },
			{ value: 15, label: () => "15px" },
			{ value: 17, label: () => "17px" },
		],
		readCurrent: readDesktopFontScale,
		applyValue: async value => {
			const n = Number(value);
			const px: 14 | 15 | 17 = n <= 14 ? 14 : n >= 17 ? 17 : 15;
			applyDesktopFontScale(px);
		},
		formatValue(value) {
			return formatOptionLabel(this.options, value);
		},
	},
	{
		key: "accent",
		section: "appearance",
		settingKey: "musepi.theme.accent.v1",
		control: "select",
		label: () => t("settings.searchAgentSettingAccent"),
		description: () => "UI accent palette (theme, brand, mono, ocean, jade)",
		keywords: "accent color palette 强调色 主题色 海洋蓝 翡翠绿 单色",
		options: [
			{ value: "theme", label: () => t("settings.searchAgentOptThemeAccent") },
			{ value: "brand", label: () => t("settings.searchAgentOptBrandAccent") },
			{ value: "mono", label: () => t("settings.accentMono") },
			{ value: "ocean", label: () => t("settings.accentOcean") },
			{ value: "jade", label: () => t("settings.accentJade") },
		],
		readCurrent: readAccentPref,
		applyValue: async value => {
			if (value === "theme" || value === "brand" || value === "mono" || value === "ocean" || value === "jade") {
				setAccentPreference(value);
			}
		},
		formatValue(value) {
			return formatOptionLabel(this.options, value);
		},
	},
	{
		key: "locale",
		section: "general",
		settingKey: "omp.collab.locale",
		control: "segmented",
		label: () => t("settings.searchAgentSettingLocale"),
		description: () => "Display language (zh-CN or en-US)",
		keywords: "locale language chinese english 语言 中文 英文",
		options: [
			{ value: "zh-CN", label: () => "中文" },
			{ value: "en-US", label: () => "English" },
		],
		readCurrent: () => (getLocaleSnapshot().startsWith("zh") ? "zh-CN" : "en-US"),
		applyValue: async value => {
			const next = value === "en-US" ? "en-US" : "zh-CN";
			safeWriteStorage("omp.collab.locale", next);
			setLocale(next);
		},
		formatValue(value) {
			return formatOptionLabel(this.options, value);
		},
	},
	{
		key: "composerStats",
		section: "appearance",
		settingKey: STATS_MODE_KEY,
		control: "segmented",
		label: () => t("general.performanceUsage"),
		description: () => "Performance & usage capsule density below composer (detailed or compact)",
		keywords: "performance usage capsule stats pills speed cache 性能与用量 性能 用量 胶囊 简洁 详细",
		options: [
			{ value: "detailed", label: () => t("general.statsModeDetailed") },
			{ value: "compact", label: () => t("general.statsModeCompact") },
		],
		readCurrent: readStatsModePref,
		applyValue: async value => {
			const next = value === "compact" ? "compact" : "detailed";
			safeWriteStorage(STATS_MODE_KEY, next);
			if (typeof window !== "undefined") window.dispatchEvent(new Event(STATS_MODE_EVENT));
		},
		formatValue(value) {
			return formatOptionLabel(this.options, value);
		},
	},
	{
		key: "interfaceLayout",
		section: "appearance",
		settingKey: "musepi-gui-interface-layout",
		control: "segmented",
		label: () => t("settings.searchAgentSettingLayout"),
		description: () => "Workspace layout density (knowledge=simple, engineering=full)",
		keywords: "interface layout simple full knowledge engineering 界面布局 简洁 完整",
		options: [
			{ value: "knowledge", label: () => t("settings.searchAgentSettingLayoutKnowledge") },
			{ value: "engineering", label: () => t("settings.searchAgentSettingLayoutEngineering") },
		],
		readCurrent: readInterfaceLayout,
		applyValue: async value => {
			setInterfaceLayout(value === "knowledge" ? "knowledge" : "engineering");
		},
		formatValue(value) {
			return formatOptionLabel(this.options, value);
		},
	},
	{
		key: "voiceAutoRead",
		section: "voice",
		settingKey: "tts.autoRead",
		control: "toggle",
		label: () => t("settings.searchAgentSettingVoiceAutoRead"),
		description: () => "Automatically read assistant replies aloud (TTS)",
		keywords: "voice tts read aloud auto read 语音播报 朗读 自动朗读",
		options: [
			{ value: true, label: () => t("settings.searchAgentOptOn") },
			{ value: false, label: () => t("settings.searchAgentOptOff") },
		],
		readCurrent: readVoiceAutoReadPref,
		applyValue: async (value, rpc) => {
			const enabled = value === true;
			safeWriteStorage("omp.collab.tts.autoRead", enabled ? "1" : "0");
			if (rpc) {
				await rpc.request("settings.set", { key: "tts.autoRead", value: enabled }).catch(() => {});
			}
		},
		formatValue(value) {
			return formatOptionLabel(this.options, value);
		},
	},
	{
		key: "notifications",
		section: "notifications",
		settingKey: "musepi-gui-notify",
		control: "toggle",
		label: () => t("settings.searchAgentSettingNotify"),
		description: () => "Master switch for desktop notifications",
		keywords: "notifications desktop alert 通知 桌面通知 提醒",
		options: [
			{ value: true, label: () => t("settings.searchAgentOptOn") },
			{ value: false, label: () => t("settings.searchAgentOptOff") },
		],
		readCurrent: readNotifyPref,
		applyValue: async value => {
			safeWriteStorage("musepi-gui-notify", value === true ? "1" : "0");
		},
		formatValue(value) {
			return formatOptionLabel(this.options, value);
		},
	},
	{
		key: "sessionTabs",
		section: "appearance",
		settingKey: "musepi-gui-session-tabs",
		control: "toggle",
		label: () => t("settings.sessionTabs"),
		description: () => "Show multi-session tab strip in header",
		keywords: "session tabs strip header 多标签 会话标签 标签页",
		options: [
			{ value: true, label: () => t("settings.searchAgentOptOn") },
			{ value: false, label: () => t("settings.searchAgentOptOff") },
		],
		readCurrent: readSessionTabsPref,
		applyValue: async value => {
			setSessionTabsEnabled(value === true);
		},
		formatValue(value) {
			return formatOptionLabel(this.options, value);
		},
	},
	{
		key: "streamingCaret",
		section: "appearance",
		settingKey: "musepi-gui-chat-caret",
		control: "toggle",
		label: () => t("settings.searchAgentSettingCaret"),
		description: () => "Show animated caret while assistant streams replies",
		keywords: "streaming caret cursor 流式光标 光标",
		options: [
			{ value: true, label: () => t("settings.searchAgentOptOn") },
			{ value: false, label: () => t("settings.searchAgentOptOff") },
		],
		readCurrent: readStreamingCaretPref,
		applyValue: async value => {
			const enabled = value === true;
			safeWriteStorage("musepi-gui-chat-caret", enabled ? "1" : "0");
			if (typeof document !== "undefined") {
				document.documentElement.classList.toggle("gui-chat-no-caret", !enabled);
			}
		},
		formatValue(value) {
			return formatOptionLabel(this.options, value);
		},
	},
] as const;

export function getActionableSetting(key: string): ActionableSettingDef | undefined {
	return ACTIONABLE_SETTINGS_CATALOG.find(item => item.key === key);
}

/** Apply a single catalog proposal immediately (localStorage + DOM + daemon RPC). */
export async function applyCatalogProposal(
	key: string,
	value: ActionableSettingValue,
	rpc?: RpcClient | null,
): Promise<boolean> {
	const def = getActionableSetting(key);
	if (!def) return false;
	await def.applyValue(value, rpc);
	return true;
}

export interface SearchAgentProposalItem {
	key: string;
	value: ActionableSettingValue;
	reason?: string;
}

export type SearchAgentState =
	| { status: "idle" }
	| { status: "thinking"; query: string; model: string | null }
	| {
			status: "proposal";
			query: string;
			model: string;
			reply: string;
			proposals: SearchAgentProposalItem[];
			section?: string;
			applied?: boolean;
	  }
	| {
			status: "answer";
			query: string;
			model: string;
			reply: string;
	  }
	| {
			status: "navigate";
			query: string;
			model: string;
			reply: string;
			section: string;
			settingKey?: string;
	  }
	| {
			status: "offline" | "error";
			query: string;
			model: string | null;
			message: string;
			localFallback?: ResolvedSettingsIntent;
	  };

export type SearchAgentResult = Exclude<SearchAgentState, { status: "idle" | "thinking" }>;

export interface ParsedSearchAgentPayload {
	kind: "proposal" | "answer" | "navigate";
	reply: string;
	proposals: SearchAgentProposalItem[];
	section?: string;
}

function coerceOptionValue(def: ActionableSettingDef, raw: unknown): ActionableSettingValue | null {
	for (const opt of def.options) {
		if (opt.value === raw) return opt.value;
		if (typeof opt.value === "boolean" && typeof raw === "string") {
			const lower = raw.trim().toLowerCase();
			if ((lower === "true" || lower === "on" || lower === "1") && opt.value) return true;
			if ((lower === "false" || lower === "off" || lower === "0") && !opt.value) return false;
		}
		if (typeof opt.value === "number" && (typeof raw === "number" || typeof raw === "string")) {
			const num = Number(raw);
			if (Number.isFinite(num) && num === opt.value) return opt.value;
		}
		if (typeof opt.value === "string" && typeof raw === "string" && raw.trim().toLowerCase() === opt.value.toLowerCase()) {
			return opt.value;
		}
	}
	return null;
}

function extractFirstJsonObject(raw: string): string | null {
	const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
	if (fenced?.[1]) {
		const inner = fenced[1].trim();
		if (inner.startsWith("{")) return inner;
	}
	const start = raw.indexOf("{");
	if (start < 0) return null;
	let depth = 0;
	let inString = false;
	let escape = false;
	for (let i = start; i < raw.length; i++) {
		const ch = raw[i];
		if (inString) {
			if (escape) escape = false;
			else if (ch === "\\") escape = true;
			else if (ch === '"') inString = false;
			continue;
		}
		if (ch === '"') inString = true;
		else if (ch === "{") depth++;
		else if (ch === "}") {
			depth--;
			if (depth === 0) return raw.slice(start, i + 1);
		}
	}
	return null;
}

const VALID_SECTIONS = new Set<string>(BILINGUAL_SETTINGS_ENTRIES.map(e => e.section));

/**
 * Parse a live model reply into a structured `proposal` | `answer` | `navigate`
 * response. Extracts fenced or inline JSON and strictly validates setting keys,
 * values, and section ids against the real catalog. Plain text degrades to `answer`.
 */
export function parseSearchAgentJson(raw: string): ParsedSearchAgentPayload | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;

	const candidate = extractFirstJsonObject(trimmed);
	if (candidate) {
		try {
			const parsed = JSON.parse(candidate) as Record<string, unknown>;
			if (parsed && typeof parsed === "object") {
				const reply = typeof parsed.reply === "string" ? parsed.reply.trim() : "";
				const rawSection = typeof parsed.section === "string" ? parsed.section.trim() : undefined;
				const section = rawSection && VALID_SECTIONS.has(rawSection) ? rawSection : undefined;
				const proposals: SearchAgentProposalItem[] = [];
				if (Array.isArray(parsed.proposals)) {
					for (const row of parsed.proposals) {
						if (!row || typeof row !== "object") continue;
						const r = row as Record<string, unknown>;
						const key = typeof r.key === "string" ? r.key.trim() : "";
						const def = getActionableSetting(key);
						if (!def) continue;
						const value = coerceOptionValue(def, r.value);
						if (value === null) continue;
						if (proposals.some(p => p.key === key)) continue;
						const reason = typeof r.reason === "string" && r.reason.trim() ? r.reason.trim() : undefined;
						proposals.push({ key, value, ...(reason ? { reason } : {}) });
					}
				}
				const kind = parsed.kind;
				if (kind === "proposal" && proposals.length > 0) {
					return { kind: "proposal", reply, proposals, ...(section ? { section } : {}) };
				}
				if (kind === "navigate" && section) {
					return { kind: "navigate", reply, proposals: [], section };
				}
				if (proposals.length > 0) {
					return { kind: "proposal", reply, proposals, ...(section ? { section } : {}) };
				}
				if (kind === "answer" && reply) {
					return { kind: "answer", reply, proposals: [] };
				}
				if (section) {
					return { kind: "navigate", reply, proposals: [], section };
				}
				if (reply) {
					return { kind: "answer", reply, proposals: [] };
				}
			}
		} catch {
			// Fall through to plain-text answer below.
		}
	}

	return { kind: "answer", reply: trimmed, proposals: [] };
}

/** Build the compact structured prompt sent to the live helper model. */
export function buildSearchAgentPrompt(query: string, locale = getLocaleSnapshot()): string {
	const catalogLines = ACTIONABLE_SETTINGS_CATALOG.map(item => {
		const opts = item.options.map(o => JSON.stringify(o.value)).join(" | ");
		const cur = JSON.stringify(item.readCurrent());
		return `- ${item.key} (${item.label()}): options=[${opts}], current=${cur}`;
	}).join("\n");
	const sections = [...VALID_SECTIONS].join(", ");
	const langHint = locale.startsWith("zh") ? "简体中文" : "English";
	return [
		"You are MusePi's inline settings & command assistant. Do NOT call tools.",
		`Respond ONLY with a single JSON object (no prose outside JSON), replying in ${langHint}:`,
		'{"kind":"proposal"|"answer"|"navigate","reply":"short helpful text","proposals":[{"key":"<key>","value":<option>,"reason":"short reason"}],"section":"<optional section id>"}',
		"Rules:",
		"- Use kind='proposal' when the user wants to change one or more catalog settings below. Include only valid keys & exact option values.",
		"- Use kind='navigate' when the user wants to open a settings page not directly toggled below.",
		"- Use kind='answer' for questions (e.g. what this bar can do, explanations).",
		"Actionable settings:",
		catalogLines,
		`Sections: ${sections}`,
		`User request: ${query.trim()}`,
	].join("\n");
}

function extractAssistantText(content: unknown): string {
	if (typeof content === "string") {
		const trimmed = content.trim();
		if (trimmed.startsWith("[")) {
			try {
				const parsed = JSON.parse(trimmed) as unknown;
				if (Array.isArray(parsed)) return extractAssistantText(parsed);
			} catch {
				// Return raw string below.
			}
		}
		return trimmed;
	}
	if (Array.isArray(content)) {
		const chunks: string[] = [];
		for (const part of content) {
			if (typeof part === "string") chunks.push(part);
			else if (part && typeof part === "object") {
				const p = part as { type?: unknown; text?: unknown };
				if ((p.type === "text" || p.type === undefined) && typeof p.text === "string") {
					chunks.push(p.text);
				}
			}
		}
		return chunks.join("").trim();
	}
	return "";
}

function resolveLocalFallback(query: string): ResolvedSettingsIntent | undefined {
	const intent = resolveNaturalSettingsIntent(query);
	if (intent.hasLocalActions || intent.targetSection) return intent;
	return undefined;
}

const LIVE_AGENT_TIMEOUT_MS = 25_000;
const LIVE_AGENT_POLL_MS = 1_500;

/**
 * Invoke the real live LLM via the connected daemon using an ephemeral session.
 * Never disguises a local regex hit as an AI response: transport disconnects
 * return `status: "offline"`, timeouts/errors return `status: "error"`, with an
 * optional `localFallback` surfaced only as an explicitly badged fallback button.
 */
export async function runLiveSearchAgent({
	query,
	rpc,
	model,
	cwd,
	signal,
	timeoutMs = LIVE_AGENT_TIMEOUT_MS,
	pollMs = LIVE_AGENT_POLL_MS,
}: {
	query: string;
	rpc: RpcClient | null | undefined;
	model?: string | null;
	cwd?: string | null;
	signal?: AbortSignal;
	timeoutMs?: number;
	pollMs?: number;
}): Promise<SearchAgentResult | null> {
	const trimmed = query.trim();
	const modelUsed = normalizeProviderModelId(model ?? readSearchAgentModel());
	const fallback = resolveLocalFallback(trimmed);

	if (!rpc) {
		return {
			status: "offline",
			query: trimmed,
			model: modelUsed,
			message: t("settings.searchAgentDisconnected"),
			...(fallback ? { localFallback: fallback } : {}),
		};
	}

	if (signal?.aborted) return null;

	const prompt = buildSearchAgentPrompt(trimmed);
	const modelLabel = modelUsed ?? t("settings.searchAgentModelAuto");
	let sessionId: string | null = null;
	let finished = false;
	let removeListener: (() => void) | null = null;

	const cleanupSession = async (): Promise<void> => {
		removeListener?.();
		removeListener = null;
		if (!sessionId) return;
		const sid = sessionId;
		sessionId = null;
		if (!finished) {
			await rpc.request("session.abort", { sessionId: sid }).catch(() => {});
		}
		await rpc.request("session.close", { sessionId: sid }).catch(() => {});
		await rpc.request("session.delete", { sessionId: sid }).catch(() => {});
	};

	try {
		const createParams: Record<string, unknown> = {};
		if (modelUsed) createParams.modelPattern = modelUsed;
		if (cwd?.trim()) createParams.cwd = cwd.trim();
		const created = await rpc.request<{ sessionId?: string; id?: string }>("session.create", createParams, {
			timeoutMs: Math.min(timeoutMs, 20_000),
		});
		if (signal?.aborted) {
			sessionId = created?.sessionId ?? created?.id ?? null;
			return null;
		}
		sessionId = created?.sessionId ?? created?.id ?? null;
		if (!sessionId) {
			return {
				status: "error",
				query: trimmed,
				model: modelUsed,
				message: t("settings.searchAgentUnresponsive"),
				...(fallback ? { localFallback: fallback } : {}),
			};
		}
		const sid = sessionId;

		const replyText = await new Promise<string>((resolve, reject) => {
			let settled = false;
			let lastStreamText = "";
			let pollTimer: ReturnType<typeof setTimeout> | null = null;

			const done = (fn: () => void): void => {
				if (settled) return;
				settled = true;
				clearTimeout(timeoutHandle);
				if (pollTimer) clearTimeout(pollTimer);
				signal?.removeEventListener("abort", onAbort);
				removeListener?.();
				removeListener = null;
				fn();
			};

			const onAbort = (): void => {
				done(() => reject(new DOMException("Aborted", "AbortError")));
			};

			const timeoutHandle = setTimeout(() => {
				done(() => reject(new Error(t("settings.searchAgentUnresponsive"))));
			}, timeoutMs);

			signal?.addEventListener("abort", onAbort, { once: true });

			if (typeof rpc.addEventListener === "function") {
				removeListener = rpc.addEventListener(event => {
					if (event.sessionId && event.sessionId !== sid) return;
					if (event.kind !== "event") return;
					const payload = event.payload as
						| {
								type?: string;
								message?: { role?: string; content?: unknown };
								messages?: Array<{ role?: string; content?: unknown }>;
						  }
						| undefined;
					if (!payload) return;
					if (payload.type === "message_update" && payload.message?.role === "assistant") {
						const text = extractAssistantText(payload.message.content);
						if (text) lastStreamText = text;
					} else if (payload.type === "message_end" && payload.message?.role === "assistant") {
						const text = extractAssistantText(payload.message.content) || lastStreamText;
						if (text) {
							finished = true;
							done(() => resolve(text));
						}
					} else if (payload.type === "agent_end") {
						const tailAssistant = [...(payload.messages ?? [])]
							.reverse()
							.find(m => m?.role === "assistant");
						const text = extractAssistantText(tailAssistant?.content) || lastStreamText;
						finished = true;
						if (text) done(() => resolve(text));
						else done(() => reject(new Error(t("settings.searchAgentUnresponsive"))));
					}
				});
			}

			const schedulePoll = (): void => {
				if (settled) return;
				pollTimer = setTimeout(() => {
					if (settled) return;
					void rpc
						.request<Array<{ role?: string; content?: unknown }>>("history.messages", {
							sessionId: sid,
							limit: 10,
							tail: true,
						})
						.then(rows => {
							if (settled || !Array.isArray(rows)) return;
							const assistant = [...rows].reverse().find(r => r?.role === "assistant");
							const text = extractAssistantText(assistant?.content);
							if (text) {
								finished = true;
								done(() => resolve(text));
								return;
							}
							schedulePoll();
						})
						.catch(() => {
							if (!settled) schedulePoll();
						});
				}, pollMs);
			};

			void (async () => {
				await rpc.request("session.subscribe", { sessionId: sid }).catch(() => {});
				if (settled) return;
				await rpc.request("session.send", { sessionId: sid, text: prompt });
				schedulePoll();
			})().catch(err => {
				done(() => reject(err));
			});
		});

		const parsed = parseSearchAgentJson(replyText);
		if (!parsed) {
			return {
				status: "error",
				query: trimmed,
				model: modelUsed,
				message: t("settings.searchAgentUnresponsive"),
				...(fallback ? { localFallback: fallback } : {}),
			};
		}
		if (parsed.kind === "proposal") {
			return {
				status: "proposal",
				query: trimmed,
				model: modelLabel,
				reply: parsed.reply,
				proposals: parsed.proposals,
				...(parsed.section ? { section: parsed.section } : {}),
			};
		}
		if (parsed.kind === "navigate" && parsed.section) {
			return {
				status: "navigate",
				query: trimmed,
				model: modelLabel,
				reply: parsed.reply,
				section: parsed.section,
			};
		}
		return {
			status: "answer",
			query: trimmed,
			model: modelLabel,
			reply: parsed.reply,
		};
	} catch (err) {
		if (signal?.aborted || (err instanceof DOMException && err.name === "AbortError")) {
			return null;
		}
		if (isTransportDisconnectError(err)) {
			return {
				status: "offline",
				query: trimmed,
				model: modelUsed,
				message: t("settings.searchAgentDisconnected"),
				...(fallback ? { localFallback: fallback } : {}),
			};
		}
		const msg = err instanceof Error && err.message.trim() ? err.message.trim() : t("settings.searchAgentUnresponsive");
		return {
			status: "error",
			query: trimmed,
			model: modelUsed,
			message: msg,
			...(fallback ? { localFallback: fallback } : {}),
		};
	} finally {
		await cleanupSession();
	}
}
