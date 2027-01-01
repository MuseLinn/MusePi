import type { RpcClient } from "@musepi/client-core";
import {
	isTopModal,
	Markdown,
	type MarketplaceCardAction,
	MarketplaceGrid,
	motionDisabled,
	SearchField,
	t,
	useLocale,
	useModalFocus,
} from "@musepi/client-core";
import { useConfirm } from "@musepi/client-core/src/lib/prompt-dialog";
import { lookupSkillMarketIcon } from "@musepi/client-core/src/lib/skill-market";
import { extensionDisplayName } from "@musepi/client-core/src/lib/slot-registry";
import { morphSurfaceFrom, surfaceName, withViewTransition } from "@musepi/client-core/src/lib/view-transition";
import { AdaptiveChunkGrid, Card, GuiSelect, Icon, ScrollFloatingHeader } from "@musepi/client-ui-primitives";
import { StateIcon } from "@musepi/client-ui-primitives/src/client/StateIcon";
import { Switch } from "@musepi/client-ui-settings-form";
import type { LocalizedPluginText } from "@musepi/pi-wire";
import {
	Check as CheckIconData,
	Circle as CircleIconData,
	CircleCheck as CircleCheckIconData,
	ExternalLink as ExternalLinkIconData,
} from "lucide";
import { MorphIcon } from "morphicons/react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

/**
 * 能力中心 (capability center) — the acquisition surface of the extensions
 * story, two screens deep:
 *
 *   ① installed — every discovered skill (skills.list) as a card grid,
 *      framed like 设计稿 frame 2:250: 来源/排序 双下拉 + 批量管理开关、
 *      级别筛选 chips、`全部技能 · N` 标题行 + 网格/列表切换、方形彩色
 *      字形图标卡、以及底部批量操作条。
 *      Clicking a card opens the skill detail DRAWER (SKILL.md rendered,
 *      ignore toggle, delete for user-owned files).
 *   ② acquire — install NEW capabilities: skills.install from a Git URL
 *      (with overwrite retry on name conflicts) plus the shared
 *      MarketplaceGrid (marketplace.list / install / remove).
 *
 * The diagnostics tab (extensions health report) lives here too — it reads
 * the same daemon inventories and answers "why is X not working" in one
 * glance: load errors, shadowed items, skill discovery warnings, disabled
 * sources.
 */

/** Install provenance recorded by the daemon (`.musepi-skill.json`). */
interface SkillMarketMeta {
	source: "skillhub" | "skills.sh" | "git" | "local";
	slug?: string;
	repo?: string;
	url?: string;
	subdir?: string;
	version?: string;
	commit?: string;
	installedAt: string;
}

/** Another catalog publishing the same skill. */
interface SkillUpdateCandidate {
	source: SkillMarketMeta["source"];
	slug: string;
	repo?: string;
	name?: string;
	latestVersion?: string;
	current: boolean;
}

/** One row of `skills.marketplace.updates`. */
interface SkillUpdateRow {
	name: string;
	source: SkillMarketMeta["source"];
	installedVersion?: string;
	installedCommit?: string;
	latestVersion?: string;
	latestCommit?: string;
	updateAvailable: boolean | null;
	versionRelation?: "newer" | "same" | "different" | "unknown";
	locallyModified?: boolean;
	alternatives?: SkillUpdateCandidate[];
	error?: string;
}

/** A stable view-transition name for one skill, valid as a CSS custom-ident. */
function skillSurfaceName(name: string): string {
	return surfaceName("skill", name);
}

/** The drawer header's name while a card grows into it. */
function skillPanelName(name: string): string {
	return surfaceName("skill-panel", name);
}

/** One row of daemon skills.list (trimmed to what the UI renders). */
interface SkillRow {
	name: string;
	description: string;
	filePath: string;
	source: string;
	hide: boolean;
	content?: string;
	ignored: boolean;
	version?: string;
	market?: SkillMarketMeta;
	_source?: { provider: string; providerName: string; path: string; level: "user" | "project" | "native" };
}

/** 内置产品技能名单 —— 镜像 `packages/coding-agent/src/plugins/prompt/product-skills/index.ts`
 *  的 PRODUCT_SKILL_NAMES。本地镜像而非跨包 import：浏览器包不拖 agent
 *  包（client-core marketplace/types.ts 同款约定）；daemon 的
 *  skills.delete 守卫才是权威，这里只决定卸载按钮显隐。新增内置产品
 *  技能时两边同步。 */
const PRODUCT_SKILL_NAMES: readonly string[] = [
	"widget-design",
	"musepi-help",
	"musepi-plugin-dev",
	"ui-ux-pro-max",
	"board-design",
	"companion-design",
	"office",
	"musepi-migrate",
	"musepi-automation",
	"musepi-customizations",
	"musepi-theme",
];

/** 历史遗留 bundled 技能副本：旧版安装器落盘到 user 级 skills 目录，native
 *  扫描后 provider/level 与用户安装技能完全相同，只能按名字区分。 */
function isBundledSkill(s: SkillRow): boolean {
	return s._source?.provider === "native" && s._source.level === "user" && PRODUCT_SKILL_NAMES.includes(s.name);
}

/** skills.delete 守卫的 GUI 镜像（daemon marketplace-service.ts
 *  skillDeleteBlockReason）：仅用户安装的文件技能可卸载 —— 扩展虚拟技能
 *  （filePath === ""）、项目级、musepi-managed（auto-learn）、musepi-plugins
 *  （Cordis 插件包自有技能）与 bundled 技能一律不可。daemon 仍会再拦一次，
 *  这里让按钮根本不出现。 */
function isSkillUninstallable(s: SkillRow): boolean {
	const src = s._source;
	if (s.filePath === "" || src?.level !== "user") return false;
	if (src.provider === "musepi-managed" || src.provider === "musepi-plugins" || src.provider === "extension") {
		return false;
	}
	return !isBundledSkill(s);
}

/** 级别:内置 / 用户级 / 项目级 —— 同时也是 2:250 的筛选 chip 维度。 */
type LevelKey = "builtin" | "user" | "project";

function skillLevel(s: SkillRow): LevelKey {
	// bundled 落盘在 user 级目录，但身份是随客户端分发的内置部署物
	// （ExtensionsCenter 的 builtin 标注行同款语义）。
	if (isBundledSkill(s)) return "builtin";
	const level = s._source?.level;
	if (!level || level === "native") return "builtin";
	return level === "project" ? "project" : "user";
}

function skillLevelLabel(s: SkillRow): string {
	const key = skillLevel(s);
	return key === "builtin"
		? t("tools.skillFilterBuiltin")
		: key === "project"
			? t("tools.skillFilterProject")
			: t("tools.skillFilterUser");
}

/** 卡片副行:`官方 · SkillHub · v2.1.0` 的同一根线索在列表视图复用。 */
function skillOriginLabel(s: SkillRow): string {
	if (s.market?.source === "local") return t("tools.skillOriginLocal");
	const provider = s._source?.providerName ?? s._source?.provider ?? s.source;
	if (s.source.startsWith("managed")) return t("tools.skillOriginOfficial");
	if (s.filePath === "") return t("tools.skillOriginExtension");
	return provider || t("tools.skillOriginLocal");
}

function skillVersionLabel(s: SkillRow): string {
	const version = (s as { version?: string }).version;
	return version ? `v${version}` : t("tools.skillVersionUnpinned");
}

/** 卡片上的字形图标:有 iconUrl 用图,否则取首字符 + 按名字取色的方块。
 *  色相由名字 hash 决定,所以同一技能的两个视图永远同色。 */
function hashHue(seed: string): number {
	let h = 0;
	for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) % 360;
	return h;
}

function SkillGlyph({ skill, size }: { skill: SkillRow; size: number }): ReactNode {
	// 本地 SKILL.md 解析不带 icon 字段 —— 市场图标缓存(lib/skill-market,
	// 发现页拉目录时按 name/slug 记录)命中则沿用同一张图,否则才回落到
	// 首字母色块,保证同一张卡安装前后图标一致。
	const iconUrl = (skill as { iconUrl?: string }).iconUrl ?? lookupSkillMarketIcon(skill.name);
	const [broken, setBroken] = useState(false);
	const hue = hashHue(skill.name);
	const style = { width: size, height: size, borderRadius: "var(--radius-md)" } as const;
	if (iconUrl && !broken) {
		return (
			<img
				className="gui-cap-glyph"
				src={iconUrl}
				alt=""
				style={style}
				onError={() => setBroken(true)}
				loading="lazy"
			/>
		);
	}
	return (
		<span
			className="gui-cap-glyph gui-cap-glyph--initial"
			style={{ ...style, background: `oklch(0.30 0.07 ${hue})`, color: `oklch(0.86 0.10 ${hue})` }}
			aria-hidden
		>
			{skill.name.slice(0, 1).toUpperCase()}
		</span>
	);
}

/** Diagnostics entry: one problem row with a kind badge + reason. */
interface DiagRow {
	id: string;
	kind: "load-error" | "shadowed" | "warning" | "provider-off";
	title: string;
	detail?: string;
}

interface DiagSection {
	kind: DiagRow["kind"];
	label: string;
	rows: DiagRow[];
}

/** 扩展健康诊断:一个聚合视图回答"为什么 X 没生效" —— 加载失败 / 遮蔽 /
 *  技能发现警告 / 已关闭来源。extensions/tabs 直接吃父级 registry 单例
 *  (数据已在内存,切 tab 即渲染);只自拉 skills.list 的警告(轻量 TTL 缓存)。
 *  之前这个视图自己重拉 extensions.list + skills.list —— 全量扩展扫描慢,
 *  且 rows===null 时整块空白,与"全部健康"无法区分,用户看到的是"空白 +
 *  转半天";registry 就绪前渲染骨架占位。 */
function DiagnosticsView({
	rpc,
	extensions,
	tabs,
}: {
	rpc: RpcClient | null;
	extensions: Array<{
		id: string;
		name: string;
		displayName?: string;
		displayNameI18n?: LocalizedPluginText;
		loadError?: string | null;
		state: string;
		shadowedBy?: string | null;
	}> | null;
	tabs: Array<{ id: string; enabled: boolean }>;
}): ReactNode {
	const locale = useLocale();
	const [warnings, setWarnings] = useState<string[] | null>(null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		void rpc
			.request<{ skills: unknown[]; warnings: string[] }>("skills.list", {})
			.then(res => {
				if (alive) setWarnings(res?.warnings ?? []);
			})
			.catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)));
		return () => {
			alive = false;
		};
	}, [rpc]);

	const rows: DiagRow[] = useMemo(() => {
		const out: DiagRow[] = [];
		for (const e of extensions ?? []) {
			if (e.loadError) {
				out.push({ id: e.id, kind: "load-error", title: extensionDisplayName(e, locale), detail: e.loadError });
				continue;
			}
			if (e.state === "shadowed") {
				out.push({
					id: e.id,
					kind: "shadowed",
					title: extensionDisplayName(e, locale),
					detail: e.shadowedBy ? t("tools.shadowedByWithName", { name: e.shadowedBy }) : undefined,
				});
			}
		}
		for (const w of warnings ?? []) {
			out.push({ id: `w:${out.length}`, kind: "warning", title: w });
		}
		for (const tab of tabs) {
			if (!tab.enabled) out.push({ id: `t:${tab.id}`, kind: "provider-off", title: tab.id });
		}
		return out;
	}, [extensions, warnings, tabs, locale]);

	const loading = extensions === null;

	const sections: DiagSection[] = [
		{ kind: "load-error", label: t("tools.diagLoadErrors"), rows: rows.filter(r => r.kind === "load-error") },
		{ kind: "shadowed", label: t("tools.diagShadowed"), rows: rows.filter(r => r.kind === "shadowed") },
		{ kind: "warning", label: t("tools.diagWarnings"), rows: rows.filter(r => r.kind === "warning") },
		{
			kind: "provider-off",
			label: t("tools.diagDisabledProviders"),
			rows: rows.filter(r => r.kind === "provider-off"),
		},
	];

	return (
		<div className="gui-cap-diag">
			{error && <div className="gui-ext-plugins-error">{error}</div>}
			{loading ? (
				// 骨架:registry 首拉未就绪 —— 占位节奏与概览统计卡同宽。
				[0, 1, 2].map(i => <div key={i} className="gui-cap-diag-skeleton" aria-hidden />)
			) : (
				<>
					{rows.length === 0 && (
						<div className="gui-cap-diag-clear">
							<Icon name="shield-check" className="h-4 w-4" />
							<span>{t("tools.diagnosticsAllClear")}</span>
						</div>
					)}
					{sections.map(
						sec =>
							sec.rows.length > 0 && (
								<div key={sec.kind} className="gui-cap-diag-section">
									<div className="gui-cap-diag-head">
										<Icon
											name={
												sec.kind === "load-error"
													? "alert"
													: sec.kind === "shadowed"
														? "eye"
														: sec.kind === "warning"
															? "alert"
															: "pause"
											}
											className="h-3.5 w-3.5 shrink-0 opacity-70"
										/>
										<span className="text-[12px] font-medium">{sec.label}</span>
										<span className="gui-ext-group-count">({sec.rows.length})</span>
									</div>
									{sec.rows.map(r => (
										<div key={r.id} className="gui-cap-diag-row">
											<span className="gui-cap-diag-title">{r.title}</span>
											{r.detail && (
												<span className="gui-cap-diag-detail" title={r.detail}>
													{r.detail}
												</span>
											)}
										</div>
									))}
								</div>
							),
					)}
				</>
			)}
		</div>
	);
}

/** 技能详情抽屉 (设计稿 2:665):portal 到 body 的右侧悬浮抽屉(DialogFrame
 *  同款 fixed 弹层,能力中心列表滚动不再带走面板),§5u 取档 —— 标准 scrim、
 *  背板 160ms 纯 opacity 淡入、卡片 240ms --spring-liquid 入场、出场 140ms
 *  --spring-snappy(宿主保持挂载 180ms,由定时器卸载)。头部字形图标 +
 *  meta 行 + 自动触发开关(技能级启停,skills.setIgnored —— 停用 ≠ 卸载,
 *  仅关自动触发、保留手动 /调用),动作行(在会话中调用 = 复制
 *  /skill-name、卸载 = user 级文件技能),3 tab(概览 / SKILL.md / 版本记录),概览底部
 *  挂卸载风险块。prefers-reduced-motion 时跳过动画立即关。 */
function SkillDrawer({
	rpc,
	skill,
	update,
	updateCheckFailed,
	updating,
	onUpdate,
	onUpdateFrom,
	onClose,
	onChanged,
	onDeleted,
}: {
	rpc: RpcClient;
	skill: SkillRow;
	update?: SkillUpdateRow;
	updateCheckFailed?: boolean;
	updating?: boolean;
	onUpdate?(): void;
	onUpdateFrom?(candidate: SkillUpdateCandidate): void;
	onClose(): void;
	onChanged(): void;
	onDeleted(name: string): void;
}): ReactNode {
	const [detail, setDetail] = useState<{ content: string; filePath: string } | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [tab, setTab] = useState<"overview" | "skillmd" | "versions">("overview");
	const [closing, setClosing] = useState(false);
	const [copied, setCopied] = useState(false);
	// 启停开关的就地确认（WorkBuddy 同款提示条语义，抽屉内 1.8s 自消退）。
	const [flash, setFlash] = useState<string | null>(null);
	const { confirm } = useConfirm();
	const drawerRef = useModalFocus<HTMLDivElement>(true);
	const closeTimerRef = useRef<number | null>(null);

	useEffect(() => {
		let alive = true;
		setDetail(null);
		setError(null);
		// Virtual skills (extension-declared) carry their body in the list
		// entry itself — no file, no skills.read round-trip.
		if (skill.content) {
			setDetail({ content: skill.content, filePath: "" });
			return () => {
				alive = false;
			};
		}
		void rpc
			.request<{ content: string; filePath: string }>("skills.read", { name: skill.name })
			.then(res => {
				if (alive) setDetail(res ? { content: res.content, filePath: res.filePath } : null);
			})
			.catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)));
		return () => {
			alive = false;
		};
	}, [rpc, skill.name, skill.content]);

	const requestClose = useCallback((): void => {
		if (closing) return;
		if (motionDisabled()) {
			onClose();
			return;
		}
		setClosing(true);
		// DialogFrame parity (§5u ladder): the exit animation runs 140ms but
		// the host stays mounted 180ms — a timer owns the unmount so card and
		// backdrop always leave together.
		closeTimerRef.current = window.setTimeout(onClose, 180);
	}, [closing, onClose]);

	useEffect(
		() => () => {
			if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
		},
		[],
	);

	const requestCloseRef = useRef(requestClose);
	requestCloseRef.current = requestClose;
	useEffect(() => {
		const onKey = (event: KeyboardEvent): void => {
			const drawer = drawerRef.current;
			if (event.key !== "Escape" || !drawer || !isTopModal(drawer)) return;
			event.preventDefault();
			event.stopPropagation();
			requestCloseRef.current();
		};
		document.addEventListener("keydown", onKey, true);
		return () => document.removeEventListener("keydown", onKey, true);
	}, [drawerRef]);

	// 「已复制」反馈自动消退(按钮图标回位,不弹 toast —— 抽屉内就地反馈)。
	useEffect(() => {
		if (!copied) return;
		const id = window.setTimeout(() => setCopied(false), 1800);
		return () => window.clearTimeout(id);
	}, [copied]);

	// 启停确认条同样 1.8s 自消退。
	useEffect(() => {
		if (!flash) return;
		const id = window.setTimeout(() => setFlash(null), 1800);
		return () => window.clearTimeout(id);
	}, [flash]);

	const canDelete = isSkillUninstallable(skill);

	// 启停开关 = skills.setIgnored（服务端 read-modify-write
	// skills.ignoredSkills）：停用只关自动触发，文件保留，会话中仍可手动
	// /调用 —— WorkBuddy 对齐语义，不是卸载。
	const toggleIgnored = (): void => {
		const nextIgnored = !skill.ignored;
		void rpc
			.request("skills.setIgnored", { names: [skill.name], ignored: nextIgnored })
			.then(() => {
				setFlash(
					t(nextIgnored ? "tools.skillAutoTriggerOffWithName" : "tools.skillAutoTriggerWithName", {
						name: skill.name,
					}),
				);
				onChanged();
			})
			.catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
	};

	const removeSkill = (): void => {
		void confirm(t("tools.deleteSkillConfirmWithName", { name: skill.name }), t("settings.delete"), {
			destructive: true,
		}).then(ok => {
			if (!ok) return;
			void rpc
				.request("skills.delete", { name: skill.name })
				.then(() => {
					onDeleted(skill.name);
					// 删除成功后必须重拉列表 —— 只把名字移出批量选择集并不会
					// 让已删卡片从网格里消失（卸载后列表仍显示该技能直到下次
					// 挂载/TTL 刷新，用户看到"卸载了但还在"）。
					onChanged();
					requestClose();
				})
				.catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
		});
	};

	// 能力中心在设置窗口,没有会话可注入 —— 「在会话中调用」诚实落地为
	// 复制 slash 命令,用户粘贴到会话即触发。
	const invokeSkill = (): void => {
		void navigator.clipboard
			.writeText(`/${skill.name}`)
			.then(() => setCopied(true))
			.catch(() => {});
	};

	const basePath = detail?.filePath ? detail.filePath.replace(/[/\\]SKILL\.md$/i, "") : undefined;
	const metaText = [skillOriginLabel(skill), skillVersionLabel(skill), skillLevelLabel(skill)].join(" · ");

	// Portal to document.body (DialogFrame precedent): a backdrop-filter
	// ancestor creates a containing block that hijacks position:fixed, and
	// an in-flow root would scroll away with the capability-center list.
	return createPortal(
		<div
			className={`gui-cap-drawer-root${closing ? " gui-cap-drawer-root--closing" : ""}`}
			role="dialog"
			aria-modal="true"
			aria-label={skill.name}
		>
			<div className="gui-cap-drawer-backdrop" onClick={requestClose} />
			<div ref={drawerRef} className="gui-cap-drawer" tabIndex={-1}>
				<div className="gui-cap-drawer-head" style={{ viewTransitionName: skillPanelName(skill.name) }}>
					<SkillGlyph skill={skill} size={40} />
					<div className="gui-cap-drawer-titles">
						<div className="gui-cap-drawer-name">{skill.name}</div>
						<div className="gui-cap-drawer-meta">
							<span className="gui-cap-drawer-meta-text">{metaText}</span>
							{skill.ignored && (
								<span className="gui-ext-item-tag gui-ext-item-tag--err">{t("tools.skillDisabled")}</span>
							)}
						</div>
					</div>
					<Switch
						checked={!skill.ignored}
						onChange={() => toggleIgnored()}
						ariaLabel={t("tools.skillAutoTrigger")}
						title={t("tools.skillAutoTriggerHint")}
						size="sm"
						className="gui-cap-drawer-switch"
					/>
					<button
						type="button"
						className="gui-cap-drawer-close"
						aria-label={t("settings.close")}
						onClick={requestClose}
					>
						<Icon name="close" className="h-4 w-4" />
					</button>
				</div>
				{flash && <div className="gui-cap-drawer-flash">{flash}</div>}
				<div className="gui-cap-drawer-actions">
					<button type="button" className="gui-btn gui-cap-drawer-primary" onClick={invokeSkill}>
						<MorphIcon
							icon={copied ? CheckIconData : ExternalLinkIconData}
							size={14}
							spring="snappy"
							reducedMotion="user"
							className="h-3.5 w-3.5"
						/>
						{copied ? t("tools.skillInvokeCopied") : t("tools.skillInvoke")}
					</button>
					{canDelete && (
						<button type="button" className="gui-btn gui-cap-drawer-delete" onClick={removeSkill}>
							{t("tools.uninstall")}
						</button>
					)}
				</div>
				{error && <div className="gui-ext-plugins-error">{error}</div>}
				<div className="gui-cap-drawer-tabs" role="tablist">
					{(
						[
							["overview", t("tools.skillTabOverview")],
							["skillmd", t("tools.skillTabSkillmd")],
							["versions", t("tools.skillTabVersions")],
						] as const
					).map(([id, label]) => (
						<button
							key={id}
							type="button"
							role="tab"
							aria-selected={tab === id}
							className={`gui-cap-drawer-tab${tab === id ? " gui-cap-drawer-tab--on" : ""}`}
							onClick={() => setTab(id)}
						>
							{label}
						</button>
					))}
				</div>
				<div className="gui-cap-drawer-body">
					{tab === "overview" && (
						<div className="gui-cap-drawer-overview">
							{skill.description && (
								<>
									<div className="gui-cap-drawer-section">{t("tools.skillOverviewSummary")}</div>
									<p className="gui-cap-drawer-section-text">{skill.description}</p>
								</>
							)}
							<div className="gui-cap-drawer-section">{t("tools.skillKvSourceGroup")}</div>
							<div className="gui-cap-drawer-kv">
								<span className="gui-cap-drawer-kv-key">{t("tools.skillKvSource")}</span>
								<span className="gui-cap-drawer-kv-val">{skillOriginLabel(skill)}</span>
								<span className="gui-cap-drawer-kv-key">{t("tools.skillKvLevel")}</span>
								<span className="gui-cap-drawer-kv-val">{skillLevelLabel(skill)}</span>
								<span className="gui-cap-drawer-kv-key">{t("tools.version")}</span>
								<span className="gui-cap-drawer-kv-val">{skillVersionLabel(skill)}</span>
								<span className="gui-cap-drawer-kv-key">{t("tools.skillKvPath")}</span>
								<span className="gui-cap-drawer-kv-val gui-cap-drawer-kv-val--mono">
									{skill.filePath || t("tools.skillKvPathVirtual")}
								</span>
							</div>
							{canDelete && (
								<div className="gui-cap-drawer-risk">
									<Icon name="alert" className="h-3.5 w-3.5 shrink-0" />
									<span>{t("tools.skillRiskBody")}</span>
								</div>
							)}
						</div>
					)}
					{tab === "skillmd" &&
						(detail ? (
							<Markdown text={detail.content} basePath={basePath} allowHtml />
						) : (
							<div className="text-[12px] text-[var(--color-text-faint)]">{t("tools.noContent")}</div>
						))}
					{tab === "versions" && (
						<div className="gui-cap-drawer-overview">
							<div className="gui-cap-drawer-kv">
								<span className="gui-cap-drawer-kv-key">{t("tools.version")}</span>
								<span className="gui-cap-drawer-kv-val">{skillVersionLabel(skill)}</span>
								<span className="gui-cap-drawer-kv-key">{t("tools.skillKvSource")}</span>
								<span className="gui-cap-drawer-kv-val">{skillOriginLabel(skill)}</span>
								{skill.market && (
									<>
										<span className="gui-cap-drawer-kv-key">{t("tools.skillUpdateLatest")}</span>
										<span className="gui-cap-drawer-kv-val">
											{update?.latestVersion
												? `v${update.latestVersion}`
												: update?.latestCommit
													? update.latestCommit.slice(0, 7)
													: "—"}
										</span>
									</>
								)}
							</div>
							{skill.market ? (
								<div className="gui-cap-drawer-versions-empty">
									{update?.updateAvailable === true
										? t("tools.skillUpdateAvailable")
										: update?.versionRelation === "different"
											? t("tools.skillUpdateDifferent")
											: update?.updateAvailable === false
												? t("tools.skillUpdateCurrent")
												: update?.error || updateCheckFailed
													? t("tools.skillUpdateUnknown")
													: t("tools.skillUpdateChecking")}
								</div>
							) : (
								<div className="gui-cap-drawer-versions-empty">
									{skillLevel(skill) === "builtin"
										? t("tools.skillBuiltinUpdateNote")
										: t("tools.skillUserUpdateNote")}
								</div>
							)}
							{update?.updateAvailable === true &&
								onUpdate &&
								!(update.alternatives?.some(candidate => !candidate.current) ?? false) && (
									<button type="button" className="gui-btn mt-2" onClick={onUpdate} disabled={updating}>
										<Icon name="download" className="h-3.5 w-3.5" />
										{updating ? t("tools.skillUpdateRunning") : t("tools.skillUpdateAction")}
									</button>
								)}
							{update?.locallyModified && (
								<div className="gui-cap-drawer-risk">
									<Icon name="alert" className="h-3.5 w-3.5 shrink-0" />
									<span>{t("tools.skillUpdateLocalEdits")}</span>
								</div>
							)}
							{update?.alternatives?.some(candidate => !candidate.current) && (
								<>
									<div className="gui-cap-drawer-section mt-3">{t("tools.skillUpdateSources")}</div>
									{update.alternatives.map(candidate => (
										<div className="gui-cap-drawer-kv" key={`${candidate.source}:${candidate.slug}`}>
											<span className="gui-cap-drawer-kv-key">{candidate.source}</span>
											<span className="gui-cap-drawer-kv-val">
												{candidate.latestVersion ? `v${candidate.latestVersion}` : candidate.slug}
												{candidate.current ? ` · ${t("tools.skillUpdateCurrentSource")}` : ""}
											</span>
											{onUpdateFrom && (
												<button
													type="button"
													className="gui-btn"
													disabled={updating}
													onClick={() => onUpdateFrom(candidate)}
												>
													{candidate.current ? t("tools.skillUpdateAction") : t("tools.skillUpdateSwitch")}
												</button>
											)}
										</div>
									))}
								</>
							)}
						</div>
					)}
				</div>
			</div>
		</div>,
		document.body,
	);
}

/** 屏 2 的"从 Git 安装技能"卡:URL(+可选名称)→ skills.install;
 *  名称冲突时给出覆盖安装重试。 */
function GitInstallCard({ rpc, onInstalled }: { rpc: RpcClient; onInstalled(): void }): ReactNode {
	const [url, setUrl] = useState("");
	const [name, setName] = useState("");
	const [busy, setBusy] = useState(false);
	const [msg, setMsg] = useState<{ ok: boolean; text: string; canOverwrite: boolean } | null>(null);

	const install = async (overwrite: boolean): Promise<void> => {
		if (!url.trim() || busy) return;
		setBusy(true);
		setMsg(null);
		try {
			const res = await rpc.request<{ ok: boolean; name: string; dir: string }>("skills.install", {
				url: url.trim(),
				...(name.trim() ? { name: name.trim() } : {}),
				...(overwrite ? { overwrite: true } : {}),
			});
			setMsg({ ok: true, text: t("tools.skillInstalledWithName", { name: res?.name ?? "" }), canOverwrite: false });
			setUrl("");
			setName("");
			onInstalled();
		} catch (e: unknown) {
			const text = e instanceof Error ? e.message : String(e);
			// Name conflicts surface as an explicit retry affordance instead of
			// a dead error line — overwrite is the expected second click.
			setMsg({ ok: false, text, canOverwrite: /exist|conflict|overwrite/i.test(text) });
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="gui-cap-install-card">
			<div className="gui-cap-install-head">
				<Icon name="download" className="h-3.5 w-3.5 shrink-0 opacity-70" />
				<span className="text-[12px] font-medium">{t("tools.installGit")}</span>
			</div>
			<input
				className="gui-cap-install-input"
				placeholder={t("tools.gitUrlHint")}
				value={url}
				onChange={e => setUrl(e.target.value)}
				spellCheck={false}
			/>
			<input
				className="gui-cap-install-input"
				placeholder={t("tools.optionalNameOverride")}
				value={name}
				onChange={e => setName(e.target.value)}
				spellCheck={false}
			/>
			<div className="gui-cap-install-foot">
				<button
					type="button"
					className="gui-btn"
					disabled={busy || url.trim().length === 0}
					onClick={() => void install(false)}
				>
					{busy ? t("tools.installing") : t("tools.installSkill")}
				</button>
				{msg?.canOverwrite && (
					<button type="button" className="gui-btn" disabled={busy} onClick={() => void install(true)}>
						{t("tools.overwriteInstall")}
					</button>
				)}
			</div>
			{msg && <div className={`gui-cap-install-msg${msg.ok ? " gui-cap-install-msg--ok" : ""}`}>{msg.text}</div>}
		</div>
	);
}

/**
 * 我安装的 (设计稿 frame 2:250).
 *
 * 三个可操作维度都映射到 daemon 已有的开关,没有新状态:
 *   批量启用/停用 → skills.setIgnored (服务端 read-modify-write,与抽屉开关同一条路径)
 *   卸载         → skills.delete (daemon 侧守卫:仅 user 级文件技能)
 *   筛选/排序    → 纯客户端,不动 RPC
 * 内置技能与扩展声明的虚拟技能不可卸载 —— 卡片上以"内置 · 随客户端分发 ·
 * 不可卸载"明示,批量卸载整批跳过它们(daemon 会拒绝,不如不让用户点)。
 */
function InstalledSkillsPane({
	rpc,
	onCountChange,
	onAcquire,
}: {
	rpc: RpcClient | null;
	onCountChange?(n: number): void;
	onAcquire(): void;
}): ReactNode {
	const [skills, setSkills] = useState<SkillRow[] | null>(null);
	const [updates, setUpdates] = useState<Map<string, SkillUpdateRow> | null>(null);
	const [updateCheckFailed, setUpdateCheckFailed] = useState(false);
	const [updatesChecking, setUpdatesChecking] = useState(false);
	const [updating, setUpdating] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [query, setQuery] = useState("");
	const [level, setLevel] = useState<"all" | LevelKey | "disabled">("all");
	const [origin, setOrigin] = useState<"all" | "official" | "user" | "project" | "extension">("all");
	const [sortKey, setSortKey] = useState<"recent" | "name" | "level">("recent");
	const [view, setView] = useState<"grid" | "list">("grid");

	/** The card surface becomes the drawer header; the rest of the drawer fades in. */
	const openSkillDrawer = (name: string): void => {
		const card = document.querySelectorAll<HTMLElement>("[data-capability-skill]");
		const source = [...card].find(el => el.dataset.capabilitySkill === name) ?? null;
		morphSurfaceFrom(source, skillPanelName(name), () => setDrawerName(name));
	};
	const [manage, setManage] = useState(false);
	const [selected, setSelected] = useState<Set<string>>(new Set());
	const [busy, setBusy] = useState(false);
	const [drawerName, setDrawerName] = useState<string | null>(null);
	const { confirm } = useConfirm();

	/** 市场/ Git 安装的来源版本比对；没有来源记录的技能不在结果里。
	 *  远端不可达只影响对应条目的状态，不阻塞列表。 */
	const loadUpdates = useCallback((): void => {
		if (!rpc || updatesChecking) return;
		setUpdatesChecking(true);
		void rpc
			.request<{ updates: SkillUpdateRow[] }>("skills.marketplace.updates", {})
			.then(res => {
				setUpdates(new Map((res?.updates ?? []).map(u => [u.name, u])));
				setUpdateCheckFailed(false);
			})
			.catch(() => {
				setUpdates(new Map());
				setUpdateCheckFailed(true);
			})
			.finally(() => setUpdatesChecking(false));
	}, [rpc, updatesChecking]);

	// 拉取技能清单:挂载时 + 每次批量操作后(daemon 侧另有 10s TTL)。
	const reload = useCallback((): void => {
		if (!rpc) return;
		void rpc
			.request<{ skills: SkillRow[] }>("skills.list", {})
			.then(res => {
				const rows = res?.skills ?? [];
				setSkills(rows);
				setError(null);
				onCountChange?.(rows.length);
			})
			.catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
	}, [rpc, onCountChange]);

	useEffect(() => {
		reload();
	}, [reload]);

	// Deep-link focus (`app://skill/<name>`): auto-open the matching skill drawer once loaded.
	const pendingFocusSkillRef = useRef<string | null>(null);
	useEffect(() => {
		const onFocus = (event: Event): void => {
			const detail = (event as CustomEvent<{ kind?: string; id?: string }>).detail;
			if (detail?.kind !== "skill" || !detail.id) return;
			const target = detail.id;
			if (skills?.some(s => s.name === target)) {
				setDrawerName(target);
				pendingFocusSkillRef.current = null;
			} else {
				pendingFocusSkillRef.current = target;
			}
		};
		window.addEventListener("musepi-focus-extension", onFocus);
		return () => window.removeEventListener("musepi-focus-extension", onFocus);
	}, [skills]);
	useEffect(() => {
		const pending = pendingFocusSkillRef.current;
		if (!pending || !skills) return;
		if (skills.some(s => s.name === pending)) {
			setDrawerName(pending);
			pendingFocusSkillRef.current = null;
		}
	}, [skills]);

	// 更新检查是显式动作：进入技能页检查一次，之后由页头按钮触发。
	// （每次启停/删除后的列表刷新不再顺带打远端。）
	useEffect(() => {
		loadUpdates();
	}, []);

	/** 来源感知更新：git / skills.sh 走同步 skills.install；SkillHub 走
	 *  安装状态机，轮询到终态后再刷新列表。 */
	const updateSkill = useCallback(
		async (skill: SkillRow, candidate?: SkillUpdateCandidate): Promise<void> => {
			if (!rpc || updating) return;
			const market = skill.market;
			if (!market && !candidate) return;
			setUpdating(skill.name);
			setError(null);
			try {
				const wantsGit =
					candidate?.source === "skills.sh" ||
					(!candidate && (market?.source === "git" || market?.source === "skills.sh"));
				if (wantsGit) {
					const url =
						!candidate && market?.source === "git"
							? market.url
							: (candidate?.repo ?? market?.repo)
								? `https://github.com/${candidate?.repo ?? market?.repo}`
								: undefined;
					if (!url) throw new Error("skill source has no repository");
					const subdir =
						candidate?.slug ?? market?.subdir ?? (market?.source === "skills.sh" ? market?.slug : undefined);
					await rpc.request("skills.install", {
						url,
						...(subdir ? { subdir } : {}),
						name: skill.name,
						overwrite: true,
					});
				} else {
					const slug = candidate?.slug ?? market?.slug;
					if (!slug) throw new Error("skill source has no catalog slug");
					const started = await rpc.request<{ installId: string }>("skills.marketplace.install", {
						source: "skillhub",
						slug,
						name: skill.name,
						overwrite: true,
						version: candidate?.latestVersion ?? updates?.get(skill.name)?.latestVersion,
					});
					let deadline = Date.now() + 60_000;
					let approvalAsked = false;
					for (;;) {
						await new Promise(resolve => setTimeout(resolve, 600));
						const status = await rpc.request<{
							installs: Array<{
								installId: string;
								state: string;
								message?: string;
								scripts?: string[];
							}>;
						}>("skills.marketplace.status", {});
						const rec = status.installs.find(i => i.installId === started.installId);
						if (rec?.state === "done") break;
						if (rec?.state === "awaiting-approval" && !approvalAsked) {
							approvalAsked = true;
							const ok = await confirm(
								t("general.skillMarketInstallScripts", { count: rec.scripts?.length ?? 0 }),
								t("general.skillMarketInstallApprove"),
							);
							// A pending install waiting for a decision is not a
							// timeout: reset the clock after the user answers.
							deadline = Date.now() + 60_000;
							await rpc.request("skills.marketplace.approve", {
								installId: started.installId,
								approve: ok,
							});
							continue;
						}
						if (rec && (rec.state === "failed" || rec.state === "cancelled")) {
							throw new Error(rec.message ?? rec.state);
						}
						if (Date.now() > deadline) throw new Error("update timed out");
					}
				}
				reload();
				loadUpdates();
			} catch (e: unknown) {
				setError(e instanceof Error ? e.message : String(e));
			} finally {
				setUpdating(null);
			}
		},
		[rpc, updating, updates, reload, loadUpdates],
	);

	/** Same-source update: ask only when the folder no longer matches the
	 *  content hash recorded at install. */
	const requestUpdate = useCallback(
		async (skill: SkillRow): Promise<void> => {
			if (updates?.get(skill.name)?.locallyModified) {
				const ok = await confirm(t("tools.skillUpdateLocalEdits"), t("tools.skillUpdateAction"), {
					destructive: true,
				});
				if (!ok) return;
			}
			void updateSkill(skill);
		},
		[confirm, updates, updateSkill],
	);

	/** Switching sources replaces the folder: ask before discarding local edits. */
	const requestUpdateFrom = useCallback(
		async (skill: SkillRow, candidate: SkillUpdateCandidate): Promise<void> => {
			if (!candidate.current) {
				const ok = await confirm(t("tools.skillUpdateSwitchConfirm"), t("tools.skillUpdateSwitch"), {
					destructive: true,
				});
				if (!ok) return;
			}
			void updateSkill(skill, candidate);
		},
		[confirm, updateSkill],
	);

	const updateCount = useMemo(
		() => [...(updates?.values() ?? [])].filter(update => update.updateAvailable === true).length,
		[updates],
	);

	/** 卡片/列表行上"是否可批量操作"的单一判据,批量按钮与行内徽标共用。 */
	const uninstallable = isSkillUninstallable;

	const counts = useMemo(() => {
		const list = skills ?? [];
		let official = 0;
		let user = 0;
		let project = 0;
		let disabled = 0;
		for (const s of list) {
			const lvl = skillLevel(s);
			if (s.source.startsWith("managed") || lvl === "builtin") official += 1;
			if (lvl === "user") user += 1;
			else if (lvl === "project") project += 1;
			if (s.ignored) disabled += 1;
		}
		return { total: list.length, official, user, project, disabled };
	}, [skills]);

	const filtered = useMemo(() => {
		let list = skills ?? [];
		const q = query.trim().toLowerCase();
		if (q) {
			list = list.filter(s => s.name.toLowerCase().includes(q) || (s.description ?? "").toLowerCase().includes(q));
		}
		if (level === "disabled") list = list.filter(s => s.ignored);
		else if (level !== "all") list = list.filter(s => skillLevel(s) === level);
		if (origin === "official") list = list.filter(s => s.source.startsWith("managed") || skillLevel(s) === "builtin");
		else if (origin === "extension") list = list.filter(s => s.filePath === "");
		else if (origin === "user") list = list.filter(s => skillLevel(s) === "user");
		else if (origin === "project") list = list.filter(s => skillLevel(s) === "project");
		const rank: Record<LevelKey, number> = { builtin: 0, project: 1, user: 2 };
		const sorted = [...list];
		if (sortKey === "name") sorted.sort((a, b) => a.name.localeCompare(b.name));
		else if (sortKey === "level") sorted.sort((a, b) => rank[skillLevel(a)] - rank[skillLevel(b)]);
		else {
			// "最近使用" 的 daemon 端排名尚未暴露,退化为"启用先于停用、同级保持
			// 发现顺序" —— 至少让被停用的沉到底部,不假装有时间戳。
			sorted.sort((a, b) => Number(a.ignored) - Number(b.ignored));
		}
		return sorted;
	}, [skills, query, level, origin, sortKey]);

	const drawer = useMemo(() => {
		if (!drawerName || !skills) return null;
		return skills.find(s => s.name === drawerName) ?? null;
	}, [drawerName, skills]);

	/** 批量启停:与抽屉开关同一条 skills.setIgnored 路径（daemon 服务端
	 *  read-modify-write），再刷新。 */
	const setIgnoredBatch = useCallback(
		async (names: string[], ignored: boolean): Promise<void> => {
			if (!rpc || names.length === 0) return;
			setBusy(true);
			try {
				await rpc.request("skills.setIgnored", { names, ignored });
				reload();
				setSelected(new Set());
			} catch (e: unknown) {
				setError(e instanceof Error ? e.message : String(e));
			} finally {
				setBusy(false);
			}
		},
		[rpc, reload],
	);

	const uninstallSelected = useCallback(async (): Promise<void> => {
		if (!rpc || selected.size === 0) return;
		const names = [...selected].filter(n => {
			const s = (skills ?? []).find(x => x.name === n);
			return s ? uninstallable(s) : false;
		});
		const skipped = selected.size - names.length;
		const ok = await confirm(
			skipped > 0
				? t("tools.uninstallSkillsConfirmPartialWithNWithSkipped", { n: names.length, skipped })
				: t("tools.uninstallSkillsConfirmWithN", { n: names.length }),
			t("tools.uninstall"),
			{ destructive: true },
		);
		if (!ok) return;
		setBusy(true);
		try {
			// 逐个删:daemon 每个技能一次 skills.delete,部分失败不打断其余。
			const results = await Promise.allSettled(names.map(n => rpc.request("skills.delete", { name: n })));
			const failed = results.filter(r => r.status === "rejected").length;
			if (failed > 0) setError(t("tools.uninstallSomeFailedWithN", { n: failed }));
			reload();
			setSelected(new Set());
		} finally {
			setBusy(false);
		}
	}, [rpc, selected, skills, uninstallable, confirm, reload]);

	const toggleSelected = (name: string): void => {
		setSelected(prev => {
			const next = new Set(prev);
			if (next.has(name)) next.delete(name);
			else next.add(name);
			return next;
		});
	};

	const allSelected = filtered.length > 0 && filtered.every(s => selected.has(s.name));
	const selectedRows = (skills ?? []).filter(s => selected.has(s.name));
	const selectedUninstallable = selectedRows.filter(uninstallable).length;

	const levelChips: Array<{ id: "all" | LevelKey | "disabled"; label: string }> = [
		{ id: "all", label: t("tools.skillFilterAll") },
		{ id: "builtin", label: t("tools.skillFilterOfficial") },
		{ id: "user", label: t("tools.skillFilterUser") },
		{ id: "project", label: t("tools.skillFilterProject") },
		{ id: "disabled", label: t("tools.skillFilterDisabled") },
	];

	return (
		<div className="gui-skill-installed">
			{/* 工具行:来源/排序 双下拉 + 批量管理开关 (设计稿 2:250)。 */}
			<ScrollFloatingHeader>
				<div className="gui-skill-market-bar">
					<SearchField
						className="gui-skill-market-search"
						value={query}
						onChange={setQuery}
						placeholder={t("tools.searchSkills")}
					/>
					{/* Frosted GuiSelect (规范下拉): the native <select> was system
						 chrome — the "原始下拉" the consistency pass calls out. The
						 explicit type parameter keeps T narrow (the Dispatch-based
						 setter gives the inference engine no naked T position). */}
					<GuiSelect<"all" | "official" | "user" | "project" | "extension">
						value={origin}
						onChange={setOrigin}
						ariaLabel={t("general.skillMarketSource")}
						options={[
							{ value: "all", label: t("general.skillMarketSourceAll") },
							{ value: "official", label: t("tools.skillOriginOfficial") },
							{ value: "user", label: t("tools.skillFilterUser") },
							{ value: "project", label: t("tools.skillFilterProject") },
							{ value: "extension", label: t("tools.skillOriginExtension") },
						]}
					/>
					<GuiSelect<"recent" | "name" | "level">
						value={sortKey}
						onChange={setSortKey}
						ariaLabel={t("general.skillMarketSort")}
						options={[
							{ value: "recent", label: t("tools.skillSortRecent") },
							{ value: "name", label: t("tools.skillSortName") },
							{ value: "level", label: t("tools.skillSortLevel") },
						]}
					/>
					<button
						type="button"
						className={`gui-cap-manage${manage ? " gui-cap-manage--on" : ""}`}
						aria-pressed={manage}
						onClick={() => {
							setManage(v => !v);
							if (manage) setSelected(new Set());
						}}
					>
						<MorphIcon
							icon={manage ? CircleIconData : CircleCheckIconData}
							size={14}
							spring="snappy"
							reducedMotion="user"
							className="h-3.5 w-3.5"
						/>
						{t("tools.skillManage")}
					</button>
				</div>
			</ScrollFloatingHeader>

			{/* 工具行以下的全部内容:详情抽屉的定位容器。抽屉 absolute 覆盖
			 *  这一壳层 —— 顶栏/工具行保持在遮罩之外 (设计稿 2:665)。 */}
			<div className="gui-skill-installed-rest">
				{/* 级别筛选 chips。 */}
				<div className="gui-skill-market-chips">
					{levelChips.map(c => (
						<button
							key={c.id}
							type="button"
							className={`gui-skill-market-chip${level === c.id ? " gui-skill-market-chip--on" : ""}`}
							onClick={() => setLevel(c.id)}
						>
							{c.label}
						</button>
					))}
				</div>

				{error && <div className="gui-ext-plugins-error">{error}</div>}

				{/* 标题行:`全部技能 · N` + 网格/列表切换。 */}
				<div className="gui-cap-row">
					<span className="gui-cap-row-title">{t("tools.skillAllTitle")}</span>
					<span className="gui-cap-row-count">· {filtered.length}</span>
					{updateCount > 0 && (
						<span className="gui-ext-item-tag gui-ext-item-tag--gui">
							{t("tools.skillUpdatesAvailableCount", { count: String(updateCount) })}
						</span>
					)}
					<button
						type="button"
						className="gui-cap-viewbtn"
						aria-label={t("tools.skillCheckUpdates")}
						title={t("tools.skillCheckUpdates")}
						onClick={loadUpdates}
						disabled={updatesChecking}
					>
						<Icon name="refresh" className={`h-4 w-4${updatesChecking ? " gui-spin" : ""}`} />
					</button>
					<div className="gui-cap-viewtoggle">
						<button
							type="button"
							className={`gui-cap-viewbtn${view === "grid" ? " gui-cap-viewbtn--on" : ""}`}
							aria-label={t("tools.skillViewGrid")}
							aria-pressed={view === "grid"}
							onClick={() => withViewTransition(() => setView("grid"), { surfaceOnly: true })}
						>
							<Icon name="split-cells-horizontal" className="h-4 w-4" />
						</button>
						<button
							type="button"
							className={`gui-cap-viewbtn${view === "list" ? " gui-cap-viewbtn--on" : ""}`}
							aria-label={t("tools.skillViewList")}
							aria-pressed={view === "list"}
							onClick={() => withViewTransition(() => setView("list"), { surfaceOnly: true })}
						>
							<Icon name="list-check-2" className="h-4 w-4" />
						</button>
					</div>
				</div>

				<div className="gui-cap-grid-wrap">
					{skills === null ? (
						<div className="gui-cap-empty">{t("general.skillMarketLoading")}</div>
					) : filtered.length === 0 ? (
						<div className="gui-cap-empty">
							<Icon name="star" className="h-5 w-5 opacity-50" />
							<div>{t("tools.noSkillsInstalled")}</div>
							<div className="gui-cap-empty-hint">{t("tools.installOneGitMarketplace")}</div>
							<button type="button" className="gui-btn" onClick={onAcquire}>
								<Icon name="download" className="h-3.5 w-3.5" />
								{t("tools.acquireCapabilities")}
							</button>
						</div>
					) : view === "grid" ? (
						<AdaptiveChunkGrid
							items={filtered}
							className="gui-cap-grid"
							chunkGap={12}
							estimateChunkHeight={380}
							getKey={s => s.name}
							renderItem={s => {
								const picked = selected.has(s.name);
								return (
									<Card
										as="div"
										variant="interactive"
										padding="sm"
										role="button"
										tabIndex={0}
										style={
											drawerName === s.name ? { viewTransitionName: skillSurfaceName(s.name) } : undefined
										}
										data-capability-skill={s.name}
										className={`gui-plugin-card gui-skill-pcard${picked ? " gui-cap-card--picked" : ""}${s.ignored ? " gui-cap-card--off" : ""}`}
										onClick={() => (manage ? toggleSelected(s.name) : openSkillDrawer(s.name))}
										onKeyDown={e => {
											if (e.target !== e.currentTarget) return;
											if (e.key === "Enter" || e.key === " ") {
												e.preventDefault();
												if (manage) toggleSelected(s.name);
												else openSkillDrawer(s.name);
											}
										}}
									>
										{manage && (
											<span className={`gui-cap-pick${picked ? " gui-cap-pick--on" : ""}`} aria-hidden>
												{picked && <Icon name="check" className="h-3 w-3" />}
											</span>
										)}
										<div className="gui-plugin-card-icon">
											<SkillGlyph skill={s} size={32} />
										</div>
										<div className="gui-plugin-card-content">
											<div className="gui-plugin-card-name">{s.name}</div>
											<div className="gui-plugin-card-desc">{s.description || "—"}</div>
											<div className="gui-plugin-card-foot">
												{updates?.get(s.name)?.updateAvailable === true && (
													<span className="gui-ext-item-tag gui-ext-item-tag--gui">
														{t("tools.skillUpdateAvailable")}
													</span>
												)}
												{s.ignored ? (
													<span className="gui-ext-item-tag gui-ext-item-tag--err">
														{t("tools.skillDisabled")}
													</span>
												) : (
													<span className="gui-ext-item-tag gui-ext-item-tag--gui">
														{t("tools.skillEnabled")}
													</span>
												)}
												<span className="gui-cap-card-meta">
													{skillLevelLabel(s)} · {skillOriginLabel(s)} · {skillVersionLabel(s)}
												</span>
											</div>
										</div>
										<div className="gui-plugin-card-actions">
											<button
												type="button"
												className="gui-cap-card-menu"
												aria-label={t("tools.skillRowActions")}
												onClick={e => {
													e.stopPropagation();
													setDrawerName(s.name);
												}}
											>
												<Icon name="more-2" className="h-3.5 w-3.5" />
											</button>
										</div>
									</Card>
								);
							}}
						/>
					) : (
						<AdaptiveChunkGrid
							items={filtered}
							className="gui-cap-list"
							chunkGap={2}
							estimateChunkHeight={460}
							getKey={s => s.name}
							renderItem={s => {
								const picked = selected.has(s.name);
								return (
									<div
										role="button"
										tabIndex={0}
										style={
											drawerName === s.name ? { viewTransitionName: skillSurfaceName(s.name) } : undefined
										}
										data-capability-skill={s.name}
										className={`gui-cap-listrow${picked ? " gui-cap-card--picked" : ""}`}
										onClick={() => (manage ? toggleSelected(s.name) : openSkillDrawer(s.name))}
										onKeyDown={e => {
											if (e.key === "Enter" || e.key === " ") {
												e.preventDefault();
												if (manage) toggleSelected(s.name);
												else openSkillDrawer(s.name);
											}
										}}
									>
										{manage && (
											<span className={`gui-cap-pick${picked ? " gui-cap-pick--on" : ""}`} aria-hidden>
												{picked && <Icon name="check" className="h-3 w-3" />}
											</span>
										)}
										<SkillGlyph skill={s} size={24} />
										<span className="gui-cap-listrow-name">{s.name}</span>
										<span className="gui-cap-listrow-desc">{s.description || "—"}</span>
										<span className="gui-cap-listrow-meta">
											{skillLevelLabel(s)} · {skillOriginLabel(s)}
										</span>
										{updates?.get(s.name)?.updateAvailable === true && (
											<span className="gui-ext-item-tag gui-ext-item-tag--gui">
												{t("tools.skillUpdateAvailable")}
											</span>
										)}
										{s.ignored && (
											<span className="gui-ext-item-tag gui-ext-item-tag--err">
												{t("tools.skillDisabled")}
											</span>
										)}
									</div>
								);
							}}
						/>
					)}
				</div>

				{/* 底部批量操作条 (设计稿 2:250):仅批量管理开启时出现。 */}
				{manage && (
					<div className="gui-cap-batch">
						<span className="gui-cap-batch-info">
							{selected.size > 0 ? (
								<>
									<Icon name="checkbox-circle" className="h-3.5 w-3.5" />
									{t("tools.skillSelectedWithN", { n: selected.size })}
									<span className="gui-cap-batch-sep">·</span>
									{t("tools.skillTotalHintWithTotal", { total: counts.total })}
									<span className="gui-cap-batch-sep">·</span>
									{t("tools.skillBatchHint")}
								</>
							) : (
								<>
									<Icon name="checkbox-blank" className="h-3.5 w-3.5" />
									{t("tools.skillTotalHintWithTotal", { total: counts.total })}
									<span className="gui-cap-batch-sep">·</span>
									{t("tools.skillBatchHint")}
								</>
							)}
						</span>
						<div className="gui-cap-batch-actions">
							<button
								type="button"
								className="gui-btn"
								disabled={filtered.length === 0}
								onClick={() => setSelected(allSelected ? new Set() : new Set(filtered.map(s => s.name)))}
							>
								{t("tools.skillSelectAll")}
							</button>
							<button
								type="button"
								className="gui-btn gui-cap-uninstall"
								disabled={busy || selectedUninstallable === 0}
								onClick={() => void uninstallSelected()}
							>
								{t("tools.uninstall")}
							</button>
							<button
								type="button"
								className="gui-btn"
								disabled={busy || selected.size === 0}
								onClick={() => void setIgnoredBatch([...selected], true)}
							>
								{t("tools.skillBatchDisable")}
							</button>
							<button
								type="button"
								className="gui-btn gui-cap-batch-primary"
								disabled={busy || selected.size === 0}
								onClick={() => void setIgnoredBatch([...selected], false)}
							>
								{t("tools.skillBatchEnable")}
							</button>
						</div>
					</div>
				)}

				{/* 贴底状态条 —— 与"发现"页同一条线索 (设计稿 2:250 页脚)。 */}
				<div className="gui-skill-market-status">
					{t("tools.installedSkillsStatusWithEnabledWithDisabledWithTotal", {
						enabled: counts.total - counts.disabled,
						disabled: counts.disabled,
						total: counts.total,
					})}
				</div>

				{rpc && drawer && (
					<SkillDrawer
						rpc={rpc}
						skill={drawer}
						update={updates?.get(drawer.name)}
						updateCheckFailed={updateCheckFailed}
						updating={updating === drawer.name}
						onUpdate={() => void requestUpdate(drawer)}
						onUpdateFrom={candidate => void requestUpdateFrom(drawer, candidate)}
						onClose={() => setDrawerName(null)}
						onChanged={reload}
						onDeleted={name =>
							setSelected(prev => {
								const next = new Set(prev);
								next.delete(name);
								return next;
							})
						}
					/>
				)}
			</div>
		</div>
	);
}

export function CapabilityCenter({
	rpc,
	onCountChange,
}: {
	rpc: RpcClient | null;
	onCountChange?(n: number): void;
}): ReactNode {
	const [screen, setScreen] = useState<"installed" | "acquire">("installed");

	// MarketplaceGrid's duck-typed client + action routing (same shape the
	// extensions marketplace tab uses).
	const client = rpc ? { rpc: <T,>(m: string, p?: unknown): Promise<T> => rpc.request<T>(m, p) } : null;
	const handleMarketAction = async (action: MarketplaceCardAction): Promise<void> => {
		if (action.kind === "open") {
			action.onTransitionUpdate?.();
			return;
		}
		if (!rpc) return;
		if (action.kind === "upgrade") {
			await rpc.request("marketplace.upgrade", {
				pluginId: `${action.entry.name}@${action.entry.marketplace ?? "default"}`,
				scope: action.entry.installedScope ?? undefined,
			});
			return;
		}
		const method = action.kind === "install" ? "marketplace.install" : "marketplace.remove";
		await rpc.request(method, {
			name: action.entry.name,
			marketplace: action.entry.marketplace ?? "default",
		});
	};

	if (screen === "acquire") {
		return (
			<div className="gui-cap">
				<div className="gui-cap-head">
					<button type="button" className="gui-cap-back" onClick={() => setScreen("installed")}>
						<StateIcon on={false} pair={["arrow-right-s", "arrow-left-s"]} className="h-4 w-4" />
						{t("tools.installedCapabilities")}
					</button>
					<div className="gui-cap-head-title">{t("tools.acquireCapabilities")}</div>
				</div>
				<div className="gui-cap-acquire">
					{rpc && <GitInstallCard rpc={rpc} onInstalled={() => setScreen("installed")} />}
					<div className="gui-cap-mkt">
						<div className="gui-cap-mkt-head">
							<Icon name="plug-2" className="h-3.5 w-3.5 shrink-0 opacity-70" />
							<span className="text-[12px] font-medium">{t("tools.skillsMarketplace")}</span>
						</div>
						<MarketplaceGrid client={client} onAction={action => void handleMarketAction(action)} />
					</div>
				</div>
			</div>
		);
	}

	return (
		<div className="gui-cap">
			<InstalledSkillsPane rpc={rpc} onCountChange={onCountChange} onAcquire={() => setScreen("acquire")} />
		</div>
	);
}

export { DiagnosticsView };
