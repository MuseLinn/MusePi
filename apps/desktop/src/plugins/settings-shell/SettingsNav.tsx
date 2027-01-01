import { getLocaleSnapshot, type RpcClient, SearchField, t, tLoose } from "@musepi/client-core";
import { Segmented } from "@musepi/client-core/src/components/shell/Segmented";
import { SETTINGS_TOUR_EVENT } from "@musepi/client-core/src/lib/onboarding";
import { matchSettingRows, type SettingSearchRow } from "@musepi/client-core/src/lib/settings-search";
import { useScrollShadow } from "@musepi/client-core/src/lib/use-scroll-shadow";
import { useSlidingThumb } from "@musepi/client-core/src/lib/use-sliding-thumb";
import { GuiSelect, Icon, type IconName, iconSpriteData } from "@musepi/client-ui-primitives";
import { MenuPopup, Reveal } from "@musepi/client-ui-primitives/client";
import { ArrowUp, Check, ChevronRight, Loader2, Sparkles, X } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { SECTION_ALIAS, type SectionId, type SectionRequest } from "../../lib/settings-nav";
import {
	type ActionableSettingValue,
	applyCatalogProposal,
	BILINGUAL_SETTINGS_ENTRIES,
	executeSearchAgentIntent,
	formatShortModelLabel,
	getActionableSetting,
	runLiveSearchAgent,
	SEARCH_AGENT_AUTO_VALUE,
	type SearchAgentState,
	searchBilingualSettings,
	useSearchAgentModel,
} from "./search-agent";

/**
 * Shared DS-Bot-style interactive AI response card used by both `SettingsNav`
 * and `CommandPalette`. Displays strict provenance (`AI 建议` / `AI 回复` /
 * `AI 建议前往` vs honest `未连接守护进程` / `AI 未响应` + optional clearly
 * badged `本地匹配` fallback).
 */
export function SearchAgentCard({
	state,
	rpc,
	sectionLabel,
	onCancel,
	onRetry,
	onDismiss,
	onNavigate,
	onContinueChat,
	onApplyLocalFallback,
	onApplied,
}: {
	state: SearchAgentState;
	rpc?: RpcClient | null;
	sectionLabel(section: string): string;
	onCancel(): void;
	onRetry(): void;
	onDismiss(): void;
	onNavigate?(section: string, key?: string): void;
	onContinueChat?(query: string): void;
	onApplyLocalFallback?(): void;
	onApplied?(section?: string): void;
}): ReactNode {
	const [draftValues, setDraftValues] = useState<Record<string, ActionableSettingValue>>({});
	const [applying, setApplying] = useState(false);

	useEffect(() => {
		if (state.status !== "proposal") {
			setDraftValues({});
			return;
		}
		const initial: Record<string, ActionableSettingValue> = {};
		for (const item of state.proposals) initial[item.key] = item.value;
		setDraftValues(initial);
	}, [state]);

	if (state.status === "idle") return null;

	if (state.status === "thinking") {
		const model = state.model ? formatShortModelLabel(state.model) : t("settings.searchAgentModelAuto");
		return (
			<div className="gui-search-agent-card" role="status" data-search-agent-state="thinking">
				<div className="flex items-center gap-2">
					<Loader2
						className="gui-search-agent-spin h-3.5 w-3.5 flex-none text-[var(--color-accent)]"
						aria-hidden="true"
					/>
					<span className="min-w-0 flex-1 truncate text-[11.5px] text-[var(--color-text-muted)]">
						{t("settings.searchAgentThinking", { model })}
					</span>
					<button type="button" className="gui-search-agent-btn" data-search-agent-cancel="" onClick={onCancel}>
						{t("settings.searchAgentCancel")}
					</button>
				</div>
			</div>
		);
	}

	if (state.status === "proposal") {
		const modelShort = formatShortModelLabel(state.model);
		const applied = state.applied === true;
		const handleApply = async (): Promise<void> => {
			if (applying || applied) return;
			setApplying(true);
			try {
				for (const item of state.proposals) {
					const val = draftValues[item.key] ?? item.value;
					await applyCatalogProposal(item.key, val, rpc);
				}
				onApplied?.(state.section);
			} finally {
				setApplying(false);
			}
		};
		return (
			<div className="gui-search-agent-card" role="region" data-search-agent-state="proposal">
				<div className="flex items-center justify-between gap-2">
					<span className="gui-search-agent-badge truncate">
						<Sparkles className="h-3 w-3 flex-none" aria-hidden="true" />
						<span className="truncate">{t("settings.searchAgentBadgeProposal", { model: modelShort })}</span>
					</span>
					<button
						type="button"
						className="rounded-[var(--radius-sm)] p-0.5 text-[var(--color-text-faint)] hover:text-[var(--color-text)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--ring)]"
						aria-label={t("settings.searchAgentDismiss")}
						onClick={onDismiss}
					>
						<X className="h-3 w-3" aria-hidden="true" />
					</button>
				</div>
				{state.reply && <div className="text-[11.5px] leading-[1.45] text-[var(--color-text)]">{state.reply}</div>}
				<div className="flex flex-col gap-1.5">
					{state.proposals.map(item => {
						const def = getActionableSetting(item.key);
						if (!def) return null;
						const currentRaw = def.readCurrent();
						const currentLabel = def.formatValue(currentRaw);
						const val = draftValues[item.key] ?? item.value;
						return (
							<div key={item.key} className="gui-search-agent-item" data-search-agent-proposal-key={item.key}>
								<div className="flex items-baseline justify-between gap-2">
									<span className="truncate text-[11.5px] font-semibold text-[var(--color-text)]">
										{def.label()}
									</span>
									<span className="flex-none text-[10.5px] text-[var(--color-text-muted)]">
										{t("settings.searchAgentCurrentValue", { value: currentLabel })}
									</span>
								</div>
								{item.reason && (
									<div className="text-[10.5px] leading-[1.35] text-[var(--color-text-muted)]">
										{item.reason}
									</div>
								)}
								{def.control === "select" ? (
									<GuiSelect
										className="text-[11px]"
										ariaLabel={def.label()}
										value={String(val)}
										options={def.options.map(opt => ({ value: String(opt.value), label: opt.label() }))}
										onChange={next => {
											const matched = def.options.find(opt => String(opt.value) === next);
											setDraftValues(prev => ({ ...prev, [item.key]: matched ? matched.value : next }));
										}}
									/>
								) : (
									<Segmented
										className="gui-seg--compact"
										ariaLabel={def.label()}
										value={String(val)}
										options={def.options.map(opt => ({ value: String(opt.value), label: opt.label() }))}
										onChange={next => {
											const matched = def.options.find(opt => String(opt.value) === next);
											setDraftValues(prev => ({ ...prev, [item.key]: matched ? matched.value : next }));
										}}
									/>
								)}
							</div>
						);
					})}
				</div>
				<div className="flex flex-wrap items-center gap-1.5 pt-0.5">
					<button
						type="button"
						disabled={applying || applied}
						className="gui-search-agent-btn gui-search-agent-btn--primary"
						data-search-agent-apply=""
						onClick={() => void handleApply()}
					>
						{applied ? (
							<>
								<Check className="h-3 w-3" aria-hidden="true" />
								<span>{t("settings.searchAgentApplied", { summary: "" }).replace(/[:：]\s*$/, "")}</span>
							</>
						) : applying ? (
							<>
								<Loader2 className="gui-search-agent-spin h-3 w-3" aria-hidden="true" />
								<span>{t("settings.searchAgentApplying")}</span>
							</>
						) : (
							<span>{t("settings.searchAgentApply")}</span>
						)}
					</button>
					<button type="button" className="gui-search-agent-btn" onClick={onDismiss}>
						{t("settings.searchAgentDismiss")}
					</button>
				</div>
			</div>
		);
	}

	if (state.status === "answer") {
		const modelShort = formatShortModelLabel(state.model);
		return (
			<div className="gui-search-agent-card" role="region" data-search-agent-state="answer">
				<div className="flex items-center justify-between gap-2">
					<span className="gui-search-agent-badge truncate">
						<Sparkles className="h-3 w-3 flex-none" aria-hidden="true" />
						<span className="truncate">{t("settings.searchAgentBadgeAnswer", { model: modelShort })}</span>
					</span>
					<button
						type="button"
						className="rounded-[var(--radius-sm)] p-0.5 text-[var(--color-text-faint)] hover:text-[var(--color-text)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--ring)]"
						aria-label={t("settings.searchAgentDismiss")}
						onClick={onDismiss}
					>
						<X className="h-3 w-3" aria-hidden="true" />
					</button>
				</div>
				<div className="whitespace-pre-wrap text-[11.5px] leading-[1.45] text-[var(--color-text)]">
					{state.reply}
				</div>
				<div className="flex flex-wrap items-center gap-1.5 pt-0.5">
					{onContinueChat && (
						<button
							type="button"
							className="gui-search-agent-btn gui-search-agent-btn--primary"
							data-search-agent-continue=""
							onClick={() => onContinueChat(state.query)}
						>
							{t("settings.searchAgentContinueChat")}
						</button>
					)}
					<button type="button" className="gui-search-agent-btn" onClick={onDismiss}>
						{t("settings.searchAgentDismiss")}
					</button>
				</div>
			</div>
		);
	}

	if (state.status === "navigate") {
		const label = sectionLabel(state.section);
		return (
			<div className="gui-search-agent-card" role="region" data-search-agent-state="navigate">
				<div className="flex items-center justify-between gap-2">
					<span className="gui-search-agent-badge truncate">
						<Sparkles className="h-3 w-3 flex-none" aria-hidden="true" />
						<span className="truncate">{t("settings.searchAgentBadgeNavigate", { section: label })}</span>
					</span>
					<button
						type="button"
						className="rounded-[var(--radius-sm)] p-0.5 text-[var(--color-text-faint)] hover:text-[var(--color-text)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--ring)]"
						aria-label={t("settings.searchAgentDismiss")}
						onClick={onDismiss}
					>
						<X className="h-3 w-3" aria-hidden="true" />
					</button>
				</div>
				{state.reply && <div className="text-[11.5px] leading-[1.45] text-[var(--color-text)]">{state.reply}</div>}
				<div className="flex flex-wrap items-center gap-1.5 pt-0.5">
					{onNavigate && (
						<button
							type="button"
							className="gui-search-agent-btn gui-search-agent-btn--primary"
							data-search-agent-open=""
							onClick={() => onNavigate(state.section, state.settingKey)}
						>
							{t("settings.searchAgentOpen")}
						</button>
					)}
					<button type="button" className="gui-search-agent-btn" onClick={onDismiss}>
						{t("settings.searchAgentDismiss")}
					</button>
				</div>
			</div>
		);
	}

	// Honest `offline` or `error` state — never disguised as AI!
	const title =
		state.status === "offline" ? t("settings.searchAgentOfflineTitle") : t("settings.searchAgentUnresponsive");
	const hasFallback = Boolean(
		onApplyLocalFallback &&
		state.localFallback &&
		(state.localFallback.hasLocalActions || state.localFallback.targetSection),
	);
	return (
		<div className="gui-search-agent-card" role="alert" data-search-agent-state={state.status}>
			<div className="flex items-center justify-between gap-2">
				<span className="gui-search-agent-badge gui-search-agent-badge--warn truncate">{title}</span>
				<button
					type="button"
					className="rounded-[var(--radius-sm)] p-0.5 text-[var(--color-text-faint)] hover:text-[var(--color-text)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--ring)]"
					aria-label={t("settings.searchAgentDismiss")}
					onClick={onDismiss}
				>
					<X className="h-3 w-3" aria-hidden="true" />
				</button>
			</div>
			<div className="text-[11px] leading-[1.4] text-[var(--color-text-muted)]">{state.message}</div>
			<div className="flex flex-wrap items-center gap-1.5 pt-0.5">
				<button type="button" className="gui-search-agent-btn gui-search-agent-btn--primary" onClick={onRetry}>
					{t("settings.searchAgentRetry")}
				</button>
				{hasFallback && (
					<button
						type="button"
						className="gui-search-agent-btn"
						data-search-agent-local-fallback=""
						onClick={onApplyLocalFallback}
					>
						<span>{t("settings.searchAgentBadgeLocal")}</span>
					</button>
				)}
				<button type="button" className="gui-search-agent-btn" onClick={onDismiss}>
					{t("settings.searchAgentDismiss")}
				</button>
			</div>
		</div>
	);
}

/**
 * The settings navigation column as a controlled component (2026-09-24 slot
 * replacement refactor). Extracted verbatim from SettingsView when the
 * settings shell stopped overlaying the chat column and started occupying
 * the app sidebar's slot: app.tsx renders a `.gui-settings-nav-slot` filler
 * in the sidebar position and SettingsView portals this column into it, so
 * the nav shares the sidebar's geometry instead of floating as a second
 * column beside the session list. State (activeSection + query) stays in
 * SettingsView — the content branches and the search-highlight effect read
 * it — so this component is presentation-only, which also keeps it
 * mountable in bun tests (its import chain avoids the settings-sections /
 * @lobehub graph that cannot initialize under bun's module loader).
 *
 * The section id contract lives in lib/settings-nav.ts.
 */

export interface SectionDef {
	id: SectionId | string;
	/** Must be a real sprite key — IconName is derived from the sprite, so
	 *  a typo'd name is a compile error, not a silent blank tab icon. */
	icon: IconName;
	label: string;
	/** Implemented sections are clickable; placeholders stay disabled. */
	enabled: boolean;
	/** Low-frequency/power-user item grouped under the collapsible "More advanced"
	 *  disclosure when browsing without an active search query. */
	advanced?: boolean;
	/** Owner-provided search terms (settings.section keywords); additive to
	 *  SECTION_SEARCH_TERMS. */
	keywords?: readonly string[];
	/** Owner-provided nav position (settings.section `order`). */
	order?: number;
}

/**
 * Settings search terms per section (id → keywords found in that section's
 * actual settings rows: labels, descriptions, option names). The nav filter
 * matches a section when the query hits its label OR any of these keywords —
 * so searching "头像" finds the 通用 section even though its nav label is
 * just "通用". Bilingual on purpose (users search in either language).
 */
const SECTION_SEARCH_TERMS: Record<string, string[]> = {
	overview: ["概览", "总览", "首页", "状态", "摘要", "overview", "home", "status", "summary", "health"],
	general: [
		"通用",
		"头像",
		"avatar",
		"点阵",
		"dot",
		"brand",
		"enter",
		"回车",
		"防休眠",
		"休眠",
		"合盖",
		"开盖",
		"caffeinate",
		"存储",
		"storage",
		"路径",
		"path",
		"守护",
		"daemon",
		"版本",
		"version",
		"引擎",
		"engine",
		"语言",
		"language",
		"时区",
		"timezone",
		"更新",
		"update",
		"更新通道",
		"channel",
		"stable",
		"beta",
		"稳定版",
		"测试版",
		"检查",
		"check",
		// The retired 关于 page's rows now live on 通用.
		"关于",
		"about",
		"仓库",
		"repository",
		"反馈",
		"feedback",
		"issue",
		"输入",
		"input",
		"markdown",
		"输入框",
		"composer",
	],
	bots: ["bot", "机器人", "团队", "成员", "roster", "team", "默认模型", "default model"],
	appearance: [
		"主题",
		"theme",
		"强调",
		"accent",
		"字体",
		"font",
		"字号",
		"density",
		"密度",
		"暗色",
		"dark",
		"浅色",
		"light",
		"颜色",
		"color",
		"动画",
		"animation",
		"动效",
		"motion",
		"圆角",
		"radius",
	],
	notifications: ["通知", "notification", "声音", "sound", "提示", "提醒", "alert", "横幅", "banner"],
	pet: [
		"桌宠",
		"pet",
		"宠物",
		"伙伴",
		"companion",
		"动画",
		"animation",
		"尾巴",
		"tail",
		"皮肤",
		"skin",
		"交互",
		"interact",
	],
	"session-memory": [
		"会话",
		"session",
		"恢复",
		"resume",
		"归档",
		"archive",
		"历史",
		"history",
		"标题",
		"title",
		"输入框",
		"composer",
		"input",
		"粘贴",
		"paste",
		"图片",
		"image",
		"提及",
		"mention",
		"@",
		"消息",
		"message",
		"浏览",
		"browse",
		"记忆",
		"memory",
		"上下文",
		"context",
		"project",
		"摘要",
		"summary",
		"向量",
		"vector",
		"嵌入",
		"embed",
		"提示词",
		"suggestion",
		"预设",
		"preset",
		"快捷",
		"chip",
		"starter",
		"建议",
		"prompt",
	],
	git: [
		"git",
		"仓库",
		"repository",
		"提交",
		"commit",
		"认证",
		"auth",
		"登录",
		"sign",
		"gh",
		"github",
		"拉取",
		"push",
		"推送",
	],
	shortcuts: ["快捷键", "shortcut", "按键", "key", "组合", "绑定", "bind", "⌘", "command"],
	model: [
		"模型",
		"model",
		"供应商",
		"provider",
		"角色",
		"role",
		"思考",
		"thinking",
		"外部",
		"external",
		"视觉",
		"vision",
		"侧信道",
		"side",
		"channel",
		"api",
		"key",
	],
	interaction: [
		"交互",
		"enter",
		"回车",
		"补全",
		"completion",
		"滚动",
		"scroll",
		"粘贴",
		"paste",
		"光标",
		"cursor",
		"ime",
		"输入",
		"input",
		"自动",
		"auto",
		"建议",
		"suggest",
	],
	context: ["上下文", "context", "压缩", "compact", "窗口", "window", "token", "令牌", "限制", "limit"],
	project: [
		"项目",
		"project",
		"工作区",
		"workspace",
		"目录",
		"folders",
		"预算",
		"budget",
		"token",
		"覆写",
		"override",
	],
	shell: [
		"终端",
		"terminal",
		"shell",
		"pty",
		"命令",
		"command",
		"bash",
		"zsh",
		"环境",
		"env",
		"最大",
		"max",
		"输出",
		"output",
	],
	tools: ["工具", "tool", "权限", "permission", "批准", "approval", "审批", "自动", "auto", "确认", "confirm"],
	media: [
		"图像生成",
		"image",
		"视频生成",
		"video",
		"文生图",
		"generate_image",
		"agnes_video_gen",
		"供应商",
		"provider",
		"api key",
		"密钥",
	],
	files: [
		"文件",
		"file",
		"lsp",
		"语言服务",
		"language",
		"索引",
		"index",
		"搜索",
		"search",
		"忽略",
		"ignore",
		"排除",
		"exclude",
	],
	plugins: ["插件", "plugin", "扩展", "extension", "加载", "load", "启用", "enable"],
	skills: [
		"技能",
		"skill",
		"扩展",
		"extension",
		"内置",
		"builtin",
		"市场",
		"market",
		"搜索",
		"search",
		"安装",
		"install",
		"目录",
		"dir",
	],
	subagents: ["子代理", "subagent", "任务", "task", "并行", "parallel", "并发", "concurrency", "数量", "count"],
	mcp: ["mcp", "服务", "server", "工具", "tool", "端点", "endpoint", "url"],
	connectors: ["连接器", "connector", "市场", "market", "oauth", "授权", "远端", "remote", "mcp"],
	secrets: [
		"保险库",
		"vault",
		"密钥",
		"secret",
		"secrets",
		"key",
		"api key",
		"token",
		"password",
		"密码",
		"login",
		"登录",
		"凭证",
		"环境变量",
		"env",
		"加密",
		"encrypted",
	],
	commands: ["命令", "command", "slash", "斜杠", "自定义", "custom", "快捷", "quick"],
	hooks: ["钩子", "hook", "事件", "event", "触发", "trigger", "toml", "脚本", "script"],
	browser: [
		"浏览器",
		"browser",
		"网页",
		"web",
		"受管",
		"managed",
		"代理",
		"proxy",
		"截图",
		"screenshot",
		"扩展",
		"extension",
		"relay",
		"中继",
		"chrome",
		"密码",
		"password",
		"cookie",
		"导入",
		"import",
		"下载",
		"download",
	],
	modes: ["预设", "模式", "mode", "preset", "profile", "角色", "role", "work", "design"],
	indexes: ["索引", "index", "库", "代码库", "搜索", "search", "扫描", "scan", "cwd", "工作区"],
	usage: ["统计", "usage", "用量", "成本", "cost", "token", "模型", "model", "月度", "monthly", "配额", "quota"],
	migration: ["迁移", "migration", "导入", "import", "导出", "export", "备份", "backup", "数据", "data"],
	voice: [
		"语音",
		"voice",
		"播报",
		"朗读",
		"tts",
		"stt",
		"听写",
		"dictation",
		"麦克风",
		"mic",
		"microphone",
		"音色",
		"光球",
		"orb",
		"全双工",
		"full duplex",
		"声纹",
		"sensevoice",
		"qwen3",
		"qwen3-asr",
		"whisper",
		"kokoro",
		"melotts",
	],
};

/** Nav ids whose page body ships as a plugin contribution only. The host keeps
 *  no fallback renderer, so the row is gated on a contribution claiming it —
 *  but only once the contribution list is KNOWN: before the registry answers,
 *  every page would look unclaimed and the whole nav would blink empty. */
const PLUGIN_OWNED_SECTIONS: ReadonlySet<string> = new Set([
	"overview",
	"browser",
	"git",
	"interaction",
	"session-memory",
	"voice",
	"secrets",
	"hooks",
	"commands",
	"shortcuts",
	"notifications",
	"usage",
	"general",
	"appearance",
	"files",
	"model",
	"context",
	"project",
	"shell",
	"tools",
	"indexes",
	"pet",
	"migration",
	"external-api",
	"subagents",
	"bots",
	"modes",
	"skills",
	"media",
]);

/** Stable 4-group cross-platform-aligned nav ids:
 *  - `basic`: 基础与外观 (Basics & Appearance)
 *  - `conversation`: 对话与模型 (Chat & Models)
 *  - `workspace`: 工作区与能力 (Workspace & Capabilities — also hosts new `ext:` pages)
 *  - `system`: 账户与系统 (Account & System)
 *  Titles stay render-time `t()` so a locale switch cannot freeze the first language. */
export type SettingsNavGroupId = "basic" | "conversation" | "workspace" | "system";

export interface SettingsNavGroup {
	id: SettingsNavGroupId;
	title: string;
	items: SectionDef[];
}

/** Consolidated 4-group navigation aligned with Mobile & HarmonyOS settings.
 *  Every built-in page stays in its owning group; low-frequency power-user items
 *  carry `advanced: true` so the sidebar can fold them into a collapsible
 *  "More advanced" disclosure while keeping all routes, deep links, and search
 *  results 100% intact. Evaluated at render so labels follow locale switches. */
export function navGroups(
	extTabs: ReadonlyArray<{
		id?: string;
		label?: string;
		icon?: string;
		order?: number;
		keywords?: readonly string[];
		code?: string;
		url?: string;
		error?: string;
	}>,
	/** Whether `extTabs` is the complete answer. Callers that always have the
	 *  full list (static rosters) omit it; a live registry passes false while
	 *  the first read is still in flight. */
	options: { contributionsKnown?: boolean } = {},
): SettingsNavGroup[] {
	const groups: SettingsNavGroup[] = [
		{
			id: "basic",
			title: t("settings.navGroupBasic"),
			items: [
				{ id: "overview", icon: "eye", label: t("settings.overview"), enabled: true },
				{ id: "general", icon: "settings-3", label: t("settings.general2"), enabled: true },
				{ id: "appearance", icon: "palette", label: t("settings.appearance"), enabled: true },
				{ id: "notifications", icon: "notification-3", label: t("settings.notificationsSound"), enabled: true },
				{ id: "pet", icon: "robot-2", label: t("settings.agentCompanion"), enabled: true },
				{ id: "shortcuts", icon: "command", label: t("general.shortcuts"), enabled: true },
			],
		},
		{
			id: "conversation",
			title: t("settings.navGroupConversation"),
			items: [
				{ id: "model", icon: "ai-agent", label: t("settings.modelSettings"), enabled: true },
				{ id: "session-memory", icon: "brain", label: t("settings.sessionMemory"), enabled: true },
				{ id: "interaction", icon: "shuffle", label: t("settings.interaction"), enabled: true },
				{ id: "voice", icon: "mic", label: t("voice settings"), enabled: true },
				{ id: "modes", icon: "stack", label: t("settings.modesTitle"), enabled: true },
				{ id: "context", icon: "stack", label: t("settings.context"), enabled: true, advanced: true },
			],
		},
		{
			id: "workspace",
			title: t("settings.navGroupWorkspace"),
			items: [
				{ id: "project", icon: "folder", label: t("settings.project"), enabled: true },
				{ id: "files", icon: "file-text", label: t("general.filesLsp"), enabled: true },
				{ id: "shell", icon: "terminal-window", label: t("settings.shell"), enabled: true },
				{ id: "tools", icon: "plug-2", label: t("settings.tools"), enabled: true },
				{ id: "browser", icon: "compass-3", label: t("settings.browser"), enabled: true },
				{ id: "skills", icon: "sparkling", label: t("tools.extensionsPlugins"), enabled: true },
				{ id: "external-api", icon: "plug", label: t("settings.externalApi"), enabled: true },
				{ id: "subagents", icon: "user", label: t("settings.tasksSubagents"), enabled: true, advanced: true },
				{ id: "bots", icon: "robot", label: t("settings.botManagement"), enabled: true, advanced: true },
				{
					id: "media",
					icon: "image-download",
					label: t("settings.imageVideoGeneration"),
					enabled: true,
					advanced: true,
				},
				{ id: "commands", icon: "terminal-box", label: t("settings.commands"), enabled: true, advanced: true },
				{ id: "hooks", icon: "node-tree", label: t("settings.hooks"), enabled: true, advanced: true },
			],
		},
		{
			id: "system",
			title: t("settings.navGroupSystem"),
			items: [
				{ id: "git", icon: "git-branch", label: t("general.gitSettings"), enabled: true },
				{ id: "secrets", icon: "key", label: t("settings.secrets"), enabled: true },
				{ id: "usage", icon: "star", label: t("settings.usageStatistics"), enabled: true },
				{ id: "indexes", icon: "book", label: t("settings.indexLibrary"), enabled: true, advanced: true },
				{ id: "migration", icon: "download", label: t("settings.dataMigration"), enabled: true, advanced: true },
			],
		},
	];
	// 内核级 slot(P1):`settings.section` 的每个条目挂为左侧导航项 ——
	// 扩展声明一个设置页即出现在导航，条目自带 id/label/icon/order/keywords。
	// 配置项级贡献走 registerSetting 的 ui.tab(插入现有 tab)或
	// settings.item 卡片(扩展中心),不设"扩展设置"聚合 tab。
	// Pages whose content is entirely plugin-owned: the host keeps no renderer
	// for them, so a missing contribution would open a blank page. Their row
	// exists only while a contribution claims it (a compile failure retracts
	// it, like a missing plugin). This filter runs LAST, after identity
	// resolution below: builtinIds/overrides must see the template rows even
	// when they end up hidden, or an alias tab (memory → session-memory)
	// would miss its page and append a duplicate ext row.
	// A page whose id names an existing page TAKES IT OVER: the built-in row
	// (and its id, keywords and deep links) stays, and the extension does not
	// add a second row. Only genuinely new pages get an `ext:` row.
	const builtinIds = new Set(groups.flatMap(group => group.items.map(item => item.id)));
	const iconOf = (name: string | undefined): IconName | undefined =>
		name && name in iconSpriteData ? (name as IconName) : undefined;
	const overrides = new Map<
		string,
		{ label?: string; icon?: IconName; order?: number; keywords?: readonly string[] }
	>();
	for (const c of extTabs) {
		const sectionId = c.id;
		if (!sectionId) continue;
		// A slot may name a capability alias (sessions / memory → session-memory);
		// resolve it before deciding whether it takes over a built-in page.
		const pageId = (SECTION_ALIAS as Record<string, string | undefined>)[sectionId] ?? sectionId;
		// An alias names a sub-page of a composite page (sessions/memory inside
		// 会话与记忆): the composite owns its label and position, so only a slot
		// whose id IS the page id may rewrite the nav identity.
		const direct = pageId === sectionId;
		if (builtinIds.has(pageId)) {
			if (!direct) continue;
			overrides.set(pageId, {
				...(c.label ? { label: c.label } : {}),
				...(iconOf(c.icon) ? { icon: iconOf(c.icon) } : {}),
				...(c.order !== undefined ? { order: c.order } : {}),
				...(c.keywords && c.keywords.length > 0 ? { keywords: c.keywords } : {}),
			});
			continue;
		}
		const workspaceGroup = groups.find(group => group.id === "workspace");
		workspaceGroup?.items.push({
			id: `ext:${sectionId}`,
			icon: iconOf(c.icon) ?? "plug",
			label: c.label ?? sectionId,
			enabled: true,
			...(c.order !== undefined ? { order: c.order } : {}),
			...(c.keywords && c.keywords.length > 0 ? { keywords: c.keywords } : {}),
		});
	}
	// Owner options project onto the built-in row (label/icon/keywords); an
	// explicit order positions the row inside its group, rows without one keep
	// their built-in position (1000 + index).
	if (overrides.size > 0) {
		for (const group of groups) {
			group.items = group.items.map((item, index) => {
				const override = overrides.get(item.id);
				return {
					...item,
					...(override?.label ? { label: override.label } : {}),
					...(override?.icon ? { icon: override.icon } : {}),
					...(override?.keywords ? { keywords: override.keywords } : {}),
					order: override?.order ?? index,
				};
			});
			group.items.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
		}
	}
	if (options.contributionsKnown !== false) {
		// Alias entries (sessions / memory) claim their composite page
		// (session-memory), same resolution as the takeover logic above.
		const claimed = new Set(
			extTabs
				.filter(c => c.id && !c.error)
				.map(c => (SECTION_ALIAS as Record<string, string | undefined>)[c.id as string] ?? (c.id as string)),
		);
		for (const group of groups) {
			group.items = group.items.filter(item => !PLUGIN_OWNED_SECTIONS.has(item.id) || claimed.has(item.id));
		}
	}
	return groups;
}

/** Pre-indexed bilingual keyword tokens grouped by settings section. */
const BILINGUAL_KEYWORDS_BY_SECTION = (() => {
	const index = new Map<string, string[]>();
	for (const entry of BILINGUAL_SETTINGS_ENTRIES) {
		const tokens = entry.keywords.toLowerCase().split(/\s+/).filter(Boolean);
		if (tokens.length === 0) continue;
		const existing = index.get(entry.section);
		if (existing) existing.push(...tokens);
		else index.set(entry.section, tokens);
	}
	return index;
})();

/** Live filter over the nav groups: a group survives when the query hits an
 *  item's label or one of its keyword entries (see SECTION_SEARCH_TERMS).
 *  Shared by the inline search box and the collapsed-mode floating panel so
 *  both surfaces rank sections identically. */
function filterNavGroups(groups: SettingsNavGroup[], query: string): SettingsNavGroup[] {
	const q = query.trim().toLowerCase();
	if (!q) return groups;
	const bilingualHits = new Set(searchBilingualSettings(q, { limit: 12 }).map(hit => hit.section));
	return groups
		.map(group => ({
			...group,
			items: group.items.filter(item => {
				if (item.label.toLowerCase().includes(q)) return true;
				// Extension rows carry `ext:<id>`; search the underlying section id so
				// a replaced page keeps the built-in keywords.
				const termsKey = item.id.startsWith("ext:") ? (item.id.slice(4).split(".").pop() ?? item.id) : item.id;
				if (bilingualHits.has(termsKey)) return true;
				const bilingualKeywords = BILINGUAL_KEYWORDS_BY_SECTION.get(termsKey) ?? [];
				const terms = [...(SECTION_SEARCH_TERMS[termsKey] ?? []), ...(item.keywords ?? []), ...bilingualKeywords];
				return terms.some(k => k.includes(q) || q.includes(k));
			}),
		}))
		.filter(group => group.items.length > 0);
}

/** Mirrors the ≤900px icon-rail media query in gui-settings.css so the
 *  component can swap the inline search box for a floating panel without
 *  relying on CSS-only state (:focus-within was fragile — a click on the
 *  icon button did not reliably focus the hidden input). */
function useCollapsedNav(): boolean {
	const [mq] = useState(() =>
		typeof window !== "undefined" && typeof window.matchMedia === "function"
			? window.matchMedia("(max-width: 900px)")
			: null,
	);
	const [collapsed, setCollapsed] = useState(() => mq?.matches ?? false);
	useEffect(() => {
		if (!mq) return;
		const onChange = () => setCollapsed(mq.matches);
		mq.addEventListener("change", onChange);
		return () => mq.removeEventListener("change", onChange);
	}, [mq]);
	return collapsed;
}

/**
 * The nav column body: back-to-workspace header, the section search box,
 * the grouped rows (filtered live by `query`) and the bottom user-area
 * entries (onboarding + what's-new). Rendering is presentation-only; the
 * section id contract is lib/settings-nav.ts's.
 */
export function SettingsNav({
	extTabs,
	activeSection,
	onSelect,
	onBack,
	query,
	onQueryChange,
	settingsRows,
	onSelectRow,
	onOpenSession,
	cwd = null,
	contributionsKnown = true,
	rpc = null,
}: {
	extTabs: ReadonlyArray<{
		slot: string;
		label?: string;
		icon?: string;
		order?: number;
		keywords?: readonly string[];
	}>;
	/** The section SettingsView currently renders — drives the highlight. */
	activeSection: SectionId | string;
	onSelect(id: SectionRequest): void;
	onBack(): void;
	/** Search box value; filters rows by label + section keywords. */
	query: string;
	onQueryChange(query: string): void;
	/** Cross-page schema index: lets the search find a setting by its label
	 *  and jump to the page that renders it. */
	settingsRows?: readonly SettingSearchRow[];
	onSelectRow?(section: string, key: string): void;
	/** Opens a newly dispatched AI settings session in the main chat surface. */
	onOpenSession?(sessionId: string): void;
	/** Active workspace directory forwarded to live AI `session.create`. */
	cwd?: string | null;
	/** False while the contribution list is still loading: plugin-owned pages
	 *  keep their rows until the answer is known. */
	contributionsKnown?: boolean;
	/** Optional daemon RPC for live agent-driven settings config & model catalog. */
	rpc?: RpcClient | null;
}): ReactNode {
	const groups = navGroups(extTabs, { contributionsKnown });
	const sectionLabels = new Map(groups.flatMap(group => group.items.map(item => [item.id, item.label] as const)));
	const pageLabel = (section: string): string => sectionLabels.get(section) ?? section;
	const settingMatches = matchSettingRows(settingsRows ?? [], query);
	const collapsedNav = useCollapsedNav();
	const [searchOpen, setSearchOpen] = useState(false);
	const [aiPanelOpen, setAiPanelOpen] = useState(false);
	const [modelMenuOpen, setModelMenuOpen] = useState(false);
	const [advancedOpen, setAdvancedOpen] = useState(false);
	const [agentState, setAgentState] = useState<SearchAgentState>({ status: "idle" });
	const [agentStatus, setAgentStatus] = useState<{ ok: boolean; message: string } | null>(null);
	const abortRef = useRef<AbortController | null>(null);
	const searchModel = useSearchAgentModel(rpc);
	const queryTrimmed = query.trim();
	const isZh = getLocaleSnapshot().startsWith("zh");
	const advancedItems = useMemo(
		() => groups.flatMap(group => group.items.filter(item => item.advanced === true)),
		[groups],
	);
	const activeIsAdvanced = useMemo(
		() => advancedItems.some(item => item.id === activeSection),
		[advancedItems, activeSection],
	);
	const isAdvancedExpanded = advancedOpen || activeIsAdvanced;
	const primaryGroups = useMemo(
		() =>
			groups
				.map(group => ({
					...group,
					items: group.items.filter(item => !item.advanced),
				}))
				.filter(group => group.items.length > 0),
		[groups],
	);
	const isSearching = !collapsedNav && queryTrimmed.length > 0;
	const displayedGroups = isSearching ? filterNavGroups(groups, query) : primaryGroups;
	const activeModelValue = searchModel.selectedModel ?? SEARCH_AGENT_AUTO_VALUE;
	const shortModelLabel = formatShortModelLabel(searchModel.effectiveModel);
	const modelButtonTitle = `${t("settings.searchAgentModelLabel")}: ${searchModel.effectiveModel ?? shortModelLabel}`;
	const cancelAgent = useCallback((): void => {
		abortRef.current?.abort();
		abortRef.current = null;
		setAgentState({ status: "idle" });
	}, []);
	useEffect(() => {
		abortRef.current?.abort();
		abortRef.current = null;
		setAgentState({ status: "idle" });
		setAgentStatus(null);
	}, [queryTrimmed]);
	useEffect(() => () => abortRef.current?.abort(), []);
	const runAgentFromNav = useCallback(async (): Promise<void> => {
		if (!queryTrimmed) return;
		abortRef.current?.abort();
		const controller = new AbortController();
		abortRef.current = controller;
		setAgentStatus(null);
		setAgentState({ status: "thinking", query: queryTrimmed, model: searchModel.effectiveModel });
		const res = await runLiveSearchAgent({
			query: queryTrimmed,
			rpc,
			model: searchModel.effectiveModel,
			cwd,
			signal: controller.signal,
		});
		if (abortRef.current !== controller) return;
		abortRef.current = null;
		if (!res) {
			setAgentState({ status: "idle" });
			return;
		}
		setAgentState(res);
	}, [cwd, queryTrimmed, rpc, searchModel.effectiveModel]);
	const applyLocalFallbackFromNav = useCallback(async (): Promise<void> => {
		if (!queryTrimmed) return;
		const res = await executeSearchAgentIntent({
			query: queryTrimmed,
			rpc,
			model: searchModel.effectiveModel,
			cwd,
			onNavigate: (section, key) => {
				if (key && onSelectRow) onSelectRow(section, key);
				else onSelect(section as SectionRequest);
			},
			onSelectSession: onOpenSession,
			sectionLabel: pageLabel,
		});
		setAgentState({ status: "idle" });
		setAgentStatus({ ok: res.ok, message: res.message });
	}, [cwd, onOpenSession, onSelect, onSelectRow, pageLabel, queryTrimmed, rpc, searchModel.effectiveModel]);
	const continueInChatFromNav = useCallback(
		async (q: string): Promise<void> => {
			const res = await executeSearchAgentIntent({
				query: q,
				rpc,
				model: searchModel.effectiveModel,
				cwd,
				onSelectSession: onOpenSession,
				sectionLabel: pageLabel,
				forceLiveAgent: true,
			});
			if (res.ok) setAgentState({ status: "idle" });
			setAgentStatus({ ok: res.ok, message: res.message });
		},
		[cwd, onOpenSession, pageLabel, rpc, searchModel.effectiveModel],
	);
	const quickAiPrompts = isZh
		? ["切换深色模式", "字体调大", "打开快捷键"]
		: [t("settings.navAiQuickDark"), t("settings.navAiQuickFont"), "Open shortcuts"];
	const quickAiExplain = isZh
		? "本地秒改常用设置，开放问题自动交由 AI 助手"
		: "Instant local changes, or live AI for open questions";
	const modelBtnRef = useRef<HTMLButtonElement | null>(null);
	const searchFabRef = useRef<HTMLButtonElement | null>(null);
	const wasCollapsed = useRef(collapsedNav);
	const navRef = useRef<HTMLDivElement | null>(null);
	const scrollContentRef = useRef<HTMLDivElement | null>(null);
	useScrollShadow(navRef);
	// One traveling wash for the whole nav (shared with the model rail and
	// the PR board rail): hidden cleanly while filtering so row reshuffles
	// never leave the champagne pill overlapping a section header.
	const thumb = useSlidingThumb(isSearching ? null : activeSection);
	const setScrollRoot = useCallback(
		(el: HTMLDivElement | null): void => {
			navRef.current = el;
			thumb.setRoot(el);
		},
		[thumb.setRoot],
	);
	useLayoutEffect(() => {
		if (!isSearching) thumb.place();
	}, [activeSection, isSearching, aiPanelOpen, isAdvancedExpanded, displayedGroups.length, thumb.place]);
	useEffect(() => {
		if (isSearching || typeof ResizeObserver === "undefined") return;
		const root = navRef.current;
		const content = scrollContentRef.current;
		if (!root && !content) return;
		const observer = new ResizeObserver(() => {
			thumb.place();
		});
		if (root) observer.observe(root);
		if (content) observer.observe(content);
		return () => observer.disconnect();
	}, [isSearching, thumb.place]);
	const closeSearch = useCallback(() => {
		setSearchOpen(false);
		onQueryChange("");
		searchFabRef.current?.focus();
	}, [onQueryChange]);
	useEffect(() => {
		if (wasCollapsed.current === collapsedNav) return;
		wasCollapsed.current = collapsedNav;
		setModelMenuOpen(false);
		closeSearch();
	}, [collapsedNav, closeSearch]);
	useEffect(() => {
		if (!searchOpen) return;
		const close = (): void => closeSearch();
		window.addEventListener("resize", close);
		return () => window.removeEventListener("resize", close);
	}, [searchOpen, closeSearch]);
	const renderCompactAiBar = (inPopup = false): ReactNode => {
		if (!queryTrimmed && agentState.status === "idle" && !agentStatus) return null;
		return (
			<div
				className="flex flex-none flex-col gap-1 border-t border-[color-mix(in_oklab,var(--border)_74%,transparent)] px-2 py-1.5"
				data-settings-agent-card=""
			>
				{agentState.status !== "idle" && (
					<SearchAgentCard
						state={agentState}
						rpc={rpc}
						sectionLabel={pageLabel}
						onCancel={cancelAgent}
						onRetry={() => void runAgentFromNav()}
						onDismiss={cancelAgent}
						onNavigate={(section, key) => {
							if (key && onSelectRow) onSelectRow(section, key);
							else onSelect(section as SectionRequest);
							setAgentState({ status: "idle" });
						}}
						onContinueChat={q => void continueInChatFromNav(q)}
						onApplyLocalFallback={() => void applyLocalFallbackFromNav()}
						onApplied={() =>
							setAgentState(prev => (prev.status === "proposal" ? { ...prev, applied: true } : prev))
						}
					/>
				)}
				{!inPopup && (
					<div className="flex items-center justify-between gap-1.5 px-0.5">
						<button
							type="button"
							className="flex min-w-0 flex-1 items-center gap-1 text-left text-[10.5px] text-[var(--color-text-muted)] hover:text-[var(--color-text)] focus-visible:outline-none focus-visible:text-[var(--color-text)]"
							data-settings-agent-run=""
							disabled={agentState.status === "thinking"}
							onClick={() => void runAgentFromNav()}
						>
							<Sparkles className="h-3 w-3 flex-none text-[var(--color-accent)]" aria-hidden="true" />
							<span className="truncate">{t("settings.searchAgentRowAsk")}</span>
							<span className="truncate text-[var(--color-text-faint)]">· {shortModelLabel}</span>
							<kbd className="ml-auto flex-none font-mono text-[10px] opacity-70" aria-hidden="true">
								↵
							</kbd>
						</button>
						<button
							ref={modelBtnRef}
							type="button"
							className="gui-settings-ai-model-btn"
							data-settings-agent-model-trigger=""
							aria-expanded={modelMenuOpen}
							aria-haspopup="listbox"
							aria-label={t("settings.searchAgentModelLabel")}
							title={modelButtonTitle}
							onClick={() => setModelMenuOpen(open => !open)}
						>
							<Icon name="settings-3" className="h-3 w-3" />
						</button>
					</div>
				)}
				{agentStatus && (
					<div
						role="status"
						data-settings-agent-status=""
						className={`truncate text-[10.5px] font-medium ${
							agentStatus.ok ? "text-[var(--color-ok,var(--ok))]" : "text-[var(--color-text-muted)]"
						}`}
					>
						{agentStatus.message}
					</div>
				)}
			</div>
		);
	};
	const renderNavItem = (item: SectionDef): ReactNode => (
		<button
			key={item.id}
			type="button"
			title={item.enabled ? item.label : `${item.label} · ${t("settings.comingSoon")}`}
			className={`gui-settings-nav${activeSection === item.id ? " gui-settings-nav--active" : ""}${!item.enabled ? " gui-settings-nav--disabled" : ""}`}
			data-thumb-active={activeSection === item.id && !isSearching ? "" : undefined}
			data-settings-nav-id={item.id}
			onClick={() => {
				if (item.enabled) onSelect(item.id as SectionRequest);
			}}
		>
			<Icon name={item.icon} className="h-4 w-4 flex-none" />
			<span className="gui-settings-nav-label">{item.label}</span>
		</button>
	);
	return (
		<nav
			className="gui-settings-nav-col flex h-full w-full flex-shrink-0 flex-col overflow-hidden"
			data-gui-window-drag="off"
		>
			<div className="gui-settings-nav-head">
				<button type="button" className="gui-settings-back" onClick={onBack}>
					<Icon name="arrow-left-s" className="h-4 w-4" />
					<span className="gui-settings-back-label">{t("settings.backWorkspace")}</span>
				</button>
				<button
					type="button"
					className="gui-settings-tour-btn"
					title={t("settings.settingsTour")}
					aria-label={t("settings.settingsTour")}
					onClick={() => window.dispatchEvent(new CustomEvent(SETTINGS_TOUR_EVENT))}
				>
					<Icon name="question" className="h-4 w-4" />
				</button>
			</div>
			{collapsedNav ? (
				<div className="gui-settings-search-slot">
					<button
						ref={searchFabRef}
						type="button"
						className="gui-settings-search-fab"
						title={t("settings.searchSettings")}
						aria-label={t("settings.searchSettings")}
						aria-expanded={searchOpen}
						aria-controls="gui-settings-search-pop"
						onClick={() => (searchOpen ? closeSearch() : setSearchOpen(true))}
					>
						<Icon name="search" className="h-4 w-4" />
					</button>
					<MenuPopup
						open={searchOpen}
						className="gui-settings-search-popup"
						anchor={searchFabRef.current}
						onOpenChange={open => (open ? setSearchOpen(true) : closeSearch())}
					>
						<div
							id="gui-settings-search-pop"
							className="gui-settings-search-pop"
							role="dialog"
							aria-label={t("settings.searchSettings")}
						>
							<div className="gui-settings-search-pop-input">
								{/* eslint-disable-next-line jsx-a11y/no-autofocus -- explicit search-button activation continues into the field. */}
								<SearchField
									size="compact"
									value={query}
									onChange={onQueryChange}
									placeholder={t("settings.searchSettings")}
									autoFocus
									onKeyDown={e => {
										if (e.key === "Escape") {
											e.preventDefault();
											e.stopPropagation();
											if (agentState.status === "thinking") cancelAgent();
											else closeSearch();
										} else if (e.key === "Enter" && !e.nativeEvent.isComposing && queryTrimmed) {
											e.preventDefault();
											void runAgentFromNav();
										}
									}}
									trailing={
										query && (
											<span className="gui-settings-search-trailing">
												<button
													type="button"
													className="rounded-md p-0.5 text-[var(--color-text-faint)] hover:text-[var(--color-text)]"
													onClick={() => onQueryChange("")}
													title={t("settings.clear")}
													aria-label={t("settings.clear")}
												>
													<Icon name="close" className="h-3 w-3" />
												</button>
												<button
													type="button"
													className="gui-search-agent-send"
													data-settings-agent-send=""
													disabled={agentState.status === "thinking"}
													title={`${t("settings.searchAgentSend")} · ${shortModelLabel}`}
													aria-label={t("settings.searchAgentSend")}
													onClick={() => void runAgentFromNav()}
												>
													<ArrowUp className="h-3 w-3" aria-hidden="true" />
												</button>
											</span>
										)
									}
								/>
							</div>
							<div className="gui-settings-search-pop-results">
								{settingMatches.length > 0 && (
									<div className="mb-0.5">
										<div className="gui-settings-search-pop-group">{t("settings.matchingSettings")}</div>
										{settingMatches.map(row => (
											<button
												key={row.key}
												type="button"
												className="gui-settings-search-pop-item gui-settings-nav--setting"
												title={`${pageLabel(row.section)}${row.group ? ` · ${tLoose(row.group)}` : ""}`}
												onClick={() => {
													onSelectRow?.(row.section, row.key);
													closeSearch();
												}}
											>
												<Icon name="settings-3" className="h-4 w-4 flex-none" />
												<span className="min-w-0 flex-1 truncate text-left">{tLoose(row.label)}</span>
											</button>
										))}
									</div>
								)}
								{filterNavGroups(groups, query).map(group => (
									<div key={group.id} className="mb-0.5">
										<div className="gui-settings-search-pop-group">{group.title}</div>
										{group.items.map(item => (
											<button
												key={item.id}
												type="button"
												className="gui-settings-search-pop-item"
												onClick={() => {
													onSelect(item.id as SectionRequest);
													closeSearch();
												}}
											>
												<Icon name={item.icon} className="h-4 w-4 flex-none" />
												<span className="min-w-0 flex-1 truncate text-left">{item.label}</span>
											</button>
										))}
									</div>
								))}
								{queryTrimmed && renderCompactAiBar(true)}
								{queryTrimmed && settingMatches.length === 0 && filterNavGroups(groups, query).length === 0 && (
									<div className="gui-settings-search-pop-empty">{t("general.noResults")}</div>
								)}
							</div>
						</div>
					</MenuPopup>
				</div>
			) : (
				<>
					<div className="gui-settings-search-row">
						<SearchField
							className="gui-settings-search"
							size="compact"
							value={query}
							onChange={onQueryChange}
							placeholder={t("settings.searchSettings")}
							onKeyDown={e => {
								if (e.key === "Escape" && agentState.status === "thinking") {
									e.preventDefault();
									e.stopPropagation();
									cancelAgent();
								} else if (
									e.key === "Enter" &&
									!e.defaultPrevented &&
									!e.nativeEvent.isComposing &&
									queryTrimmed
								) {
									e.preventDefault();
									void runAgentFromNav();
								}
							}}
							trailing={
								<span className="gui-settings-search-trailing">
									{query && (
										<button
											type="button"
											className="gui-settings-search-clear"
											onClick={() => onQueryChange("")}
											title={t("settings.clear")}
											aria-label={t("settings.clear")}
										>
											<Icon name="close" className="h-3 w-3" />
										</button>
									)}
									{queryTrimmed ? (
										<button
											type="button"
											className="gui-search-agent-send"
											data-settings-agent-send=""
											disabled={agentState.status === "thinking"}
											title={`${t("settings.searchAgentSend")} · ${shortModelLabel}`}
											aria-label={t("settings.searchAgentSend")}
											onClick={() => void runAgentFromNav()}
										>
											<ArrowUp className="h-3 w-3" aria-hidden="true" />
										</button>
									) : (
										<button
											type="button"
											className={`gui-settings-ai-trigger${aiPanelOpen ? " gui-settings-ai-trigger--active" : ""}`}
											data-settings-ai-trigger=""
											aria-pressed={aiPanelOpen}
											title={t("settings.navAiTrigger")}
											aria-label={t("settings.navAiTrigger")}
											onClick={() => setAiPanelOpen(open => !open)}
										>
											<Sparkles className="h-3 w-3" aria-hidden="true" />
										</button>
									)}
								</span>
							}
						/>
					</div>
					{aiPanelOpen && !queryTrimmed && (
						<div
							className="mx-2.5 mb-2 flex flex-col gap-1.5 rounded-[var(--radius-lg)] border border-[color-mix(in_oklab,var(--color-accent)_26%,var(--border))] bg-[color-mix(in_oklab,var(--color-accent)_6%,var(--color-surface-raised))] px-2 py-1.5"
							data-settings-ai-hint=""
						>
							<div className="flex items-center gap-1 text-[10.5px] text-[var(--color-text-muted)]">
								<span className="min-w-0 flex-1 truncate">{quickAiExplain}</span>
								<button
									ref={modelBtnRef}
									type="button"
									className="gui-settings-ai-model-btn"
									data-settings-agent-model-trigger=""
									aria-expanded={modelMenuOpen}
									aria-haspopup="listbox"
									aria-label={t("settings.searchAgentModelLabel")}
									title={modelButtonTitle}
									onClick={() => setModelMenuOpen(open => !open)}
								>
									<Icon name="settings-3" className="h-3 w-3" />
								</button>
							</div>
							<div className="gui-settings-ai-chips" data-settings-ai-chips="">
								{quickAiPrompts.map(prompt => (
									<button
										key={prompt}
										type="button"
										className="gui-settings-ai-chip"
										onClick={() => onQueryChange(prompt)}
									>
										{prompt}
									</button>
								))}
							</div>
						</div>
					)}
				</>
			)}
			{/* A STABLE callback ref, not an inline one: React re-runs an inline
			 *  ref (null, then node) on every render, and `setRoot` resets the
			 *  hook's "placed" latch so the next placement suppresses the
			 *  transition — the thumb snapped instead of sliding when the
			 *  section switch re-rendered this nav (#W456). Holding the
			 *  callback on the stable `thumb.setRoot` keeps the glide (the
			 *  primary rail and model rail already attach it this way). */}
			<div
				ref={setScrollRoot}
				className={`gui-settings-nav-scroll${isSearching ? " gui-settings-nav-scroll--searching" : ""}`}
				data-top-scroll="false"
				data-bottom-scroll="false"
				onScroll={thumb.onScroll}
			>
				<span className="gui-slide-thumb" ref={thumb.thumbRef} aria-hidden="true" />
				<div ref={scrollContentRef}>
					{!collapsedNav && settingMatches.length > 0 && (
						<div className="gui-settings-nav-matches">
							<div className="gui-settings-nav-group">{t("settings.matchingSettings")}</div>
							<div className="gui-settings-nav-card">
								{settingMatches.map(row => (
									<button
										key={row.key}
										type="button"
										className="gui-settings-nav gui-settings-nav--setting"
										title={`${pageLabel(row.section)}${row.group ? ` · ${tLoose(row.group)}` : ""}`}
										onClick={() => {
											onSelectRow?.(row.section, row.key);
											onQueryChange("");
										}}
									>
										<Icon name="settings-3" className="h-4 w-4 flex-none" />
										<span className="gui-settings-nav-label truncate">{tLoose(row.label)}</span>
									</button>
								))}
							</div>
						</div>
					)}
					{displayedGroups.map(group => (
						<div key={group.id} className="gui-settings-nav-section" data-settings-nav-group={group.id}>
							<div className="gui-settings-nav-group">{group.title}</div>
							<div className="gui-settings-nav-card">{group.items.map(renderNavItem)}</div>
						</div>
					))}
					{!isSearching && advancedItems.length > 0 && (
						<div className="gui-settings-nav-section gui-settings-nav-disclosure" data-settings-advanced-group="">
							<button
								type="button"
								className="gui-settings-nav-disclosure-btn"
								title={t("settings.navMoreAdvanced")}
								aria-label={t("settings.navMoreAdvanced")}
								aria-expanded={isAdvancedExpanded}
								aria-controls="gui-settings-advanced-list"
								onClick={() => setAdvancedOpen(open => !open)}
							>
								<ChevronRight
									className={`gui-settings-nav-disclosure-chevron h-3.5 w-3.5${isAdvancedExpanded ? " gui-settings-nav-disclosure-chevron--open" : ""}`}
									aria-hidden="true"
								/>
								<span className="gui-settings-nav-label">{t("settings.navMoreAdvanced")}</span>
								<span className="gui-settings-nav-disclosure-count" aria-hidden="true">
									{advancedItems.length}
								</span>
							</button>
							<div
								id="gui-settings-advanced-list"
								onTransitionEnd={e => {
									if (e.propertyName === "height" && !isSearching) thumb.place();
								}}
							>
								<Reveal open={isAdvancedExpanded}>
									<div className="gui-settings-nav-disclosure-body">
										<div className="gui-settings-nav-card">{advancedItems.map(renderNavItem)}</div>
									</div>
								</Reveal>
							</div>
						</div>
					)}
				</div>
			</div>
			{!collapsedNav && renderCompactAiBar(false)}
			{!collapsedNav && (
				<MenuPopup
					open={modelMenuOpen}
					className="gui-settings-ai-model-popup"
					anchor={modelBtnRef.current}
					side="top"
					align="right"
					onOpenChange={setModelMenuOpen}
				>
					<div
						className="flex max-h-[240px] min-w-[200px] max-w-[260px] flex-col gap-0.5 overflow-y-auto p-1.5"
						role="listbox"
						aria-label={t("settings.searchAgentModelLabel")}
						data-settings-agent-model-picker=""
					>
						<div className="px-1.5 pb-1 pt-0.5 text-[10.5px] font-semibold text-[var(--color-text-faint)]">
							{t("settings.searchAgentModelLabel")}
						</div>
						{searchModel.options.map(opt => {
							const selected = opt.value === activeModelValue;
							return (
								<button
									key={opt.value}
									type="button"
									role="option"
									aria-selected={selected}
									className={`gui-settings-nav${selected ? " text-[var(--color-text)]" : ""}`}
									onClick={() => {
										searchModel.setSelectedModel(opt.value);
										setModelMenuOpen(false);
									}}
								>
									<span className="min-w-0 flex-1 truncate text-left">{opt.label}</span>
									{selected && <Check className="h-3.5 w-3.5 flex-none text-[var(--color-accent)]" />}
								</button>
							);
						})}
					</div>
				</MenuPopup>
			)}
			{/* Compact docked footer strip: onboarding, getting started, what's new. */}
			<div className="gui-settings-footer-strip" data-settings-footer-strip="">
				<button
					type="button"
					className="gui-settings-footer-btn"
					title={t("settings.onboarding")}
					aria-label={t("settings.onboarding")}
					onClick={() => window.dispatchEvent(new CustomEvent("musepi-open-onboarding"))}
				>
					<Icon name="rocket" className="h-3.5 w-3.5 flex-none" />
					<span className="gui-settings-footer-label">{t("settings.onboarding")}</span>
				</button>
				<button
					type="button"
					className="gui-settings-footer-btn"
					title={t("settings.gettingStarted")}
					aria-label={t("settings.gettingStarted")}
					onClick={() => window.dispatchEvent(new CustomEvent("musepi-getting-started-show"))}
				>
					<Icon name="compass-3" className="h-3.5 w-3.5 flex-none" />
					<span className="gui-settings-footer-label">{t("settings.gettingStarted")}</span>
				</button>
				<button
					type="button"
					className="gui-settings-footer-btn"
					title={t("settings.whatSNew")}
					aria-label={t("settings.whatSNew")}
					onClick={() => window.dispatchEvent(new CustomEvent("musepi-open-announcement"))}
				>
					<Icon name="sparkling" className="h-3.5 w-3.5 flex-none" />
					<span className="gui-settings-footer-label">{t("settings.whatSNew")}</span>
				</button>
			</div>
		</nav>
	);
}
