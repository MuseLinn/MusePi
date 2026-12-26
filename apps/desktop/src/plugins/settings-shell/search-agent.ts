import {
	type AccentPreference,
	getLocaleSnapshot,
	type RpcClient,
	setAccentPreference,
	setLocale,
	type TranslationKey,
	t,
} from "@musepi/client-core";
import { setSessionTabsEnabled } from "@musepi/client-core/src/lib/session-tabs";
import { setThemePreference } from "@musepi/client-core/src/lib/theme";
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
