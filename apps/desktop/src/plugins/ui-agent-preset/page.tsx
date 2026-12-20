import type { RpcClient } from "@musepi/client-core";
import { SpotlightCard, t } from "@musepi/client-core";
import { resolveModeLabel } from "@musepi/client-core/src/lib/mode-label";
import { DialogFrame } from "@musepi/client-ui-primitives";
import { FadeScroll } from "@musepi/client-ui-primitives/client";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import {
	collectChainIds,
	MAX_MODE_CHAIN_DEPTH,
	type ModeChainView,
	type ModeDefLike,
	resolveModeView,
} from "../../lib/resolve-mode-view";

/** The members this contribution renders with; declared here so the plugin
 *  depends on what it uses, not on the host's whole slot interface. */
interface SlotProps {
	rpc?: RpcClient | null;
	onCreateChat?: (arg: string) => void;
}

import { Icon } from "@musepi/client-ui-primitives";

/** Settings → 智能体 → 预设:命名预设(工具集 + 提示词 + settings 覆盖)卡片面板
 *  + 完整编辑器(ModesCenter)。数据源 daemon modes.list/
 *  modes.get/modes.save;modes.changed 即时刷新。编辑字段:label/description/
 *  extends(继承多选)/extensions(三态白名单)/prompt 区块列表/promptComplete/
 *  runtimeContext/settings 键值。
 * 分组卡片 + 「查看配置」只读视图：内置/自定义两卡片区，只读视图
 * 展示继承展开结果(resolve-mode-view.ts,镜像 daemon resolveMode 语义,
 * 环/悬空/超深链客户端防御,零新 RPC——摘要行 + 链上逐次 modes.get)。 */

interface ModeRow {
	id: string;
	label: string;
	description?: string;
	extends: string[];
	extensions?: string[];
	/** Plugins this preset composes, in order. A preset IS a composition. */
	plugins?: { name: string; id?: string; enabled?: boolean }[];
	hasPrompt: boolean;
	promptComplete: boolean;
	settingsKeys: string[];
	builtin?: boolean;
	source?: "extension";
}

interface ModeDef {
	id: string;
	label?: string;
	description?: string;
	extends?: string[];
	extensions?: string[];
	prompt?: Array<{ name: string; order: number; text: string } | string>;
	promptComplete?: boolean;
	runtimeContext?: boolean;
	settings?: Record<string, unknown>;
}

/** 「查看配置」弹窗状态机:idle/loading/ready/error(判别联合,渲染按 status 分派)。 */
type ViewState =
	| { status: "idle" }
	| { status: "loading"; id: string }
	| { status: "error"; id: string; error: string }
	| { status: "ready"; id: string; view: ModeChainView };

export default function ModesSettingsPage({ rpc, onCreateChat }: SlotProps): ReactNode {
	const [modes, setModes] = useState<ModeRow[] | null>(null);
	const [errors, setErrors] = useState<string[]>([]);

	/** 看板式新建输入框(参考 BoardPage 悬浮输入):始终可见的自然语言输入,
	 *  Enter 把预设描述发给 Creator 会话 —— 由 Creator 设计并保存预设。 */
	const [newDesc, setNewDesc] = useState("");
	const [saving, setSaving] = useState(false);
	const [saveMsg, setSaveMsg] = useState<string | null>(null);
	/** 当前默认预设(新会话;profile patch 持久化,localStorage 仅作旧版回退)。 */
	const [defaultModeId, setDefaultModeId] = useState<string | null>(
		() => localStorage.getItem("musepi-gui-default-mode") ?? "work",
	);
	/** 「查看配置」弹窗状态(DialogFrame 始终挂载、open 驱动)。 */
	const [viewState, setViewState] = useState<ViewState>({ status: "idle" });
	/** 复制弹窗来源(null = 关闭)。 */
	const [duplicateSource, setDuplicateSource] = useState<ModeDef | null>(null);
	const [dupId, setDupId] = useState("");
	/** modes 目录(打开目录按钮;modes.list 返回)。 */
	const [modesDir, setModesDir] = useState<string | null>(null);

	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		const load = (): void => {
			if (document.visibilityState === "hidden") return;
			void rpc
				.request<{ modes: ModeRow[]; modesDir?: string } | null>("presets.list", {})
				.then(res => {
					if (!alive) return;
					setModes(res?.modes ?? []);
					if (res?.modesDir) setModesDir(res.modesDir);
					setErrors([]);
				})
				.catch(error => {
					if (!alive) return;
					setModes([]);
					setErrors([String(error)]);
				});
			void rpc
				.request<{ id: string }>("presets.getDefault", {})
				.then(res => {
					if (alive) setDefaultModeId(res.id);
				})
				.catch(() => {});
		};
		load();
		const id = setInterval(() => {
			if (!document.hidden) load();
		}, 5000);
		const onVisible = (): void => {
			if (!document.hidden) load();
		};
		document.addEventListener("visibilitychange", onVisible);
		const off = rpc.addEventListener(event => {
			const payload = event.payload as { type?: string } | undefined;
			if (payload?.type === "presets.changed") load();
		});
		return () => {
			alive = false;
			clearInterval(id);
			document.removeEventListener("visibilitychange", onVisible);
			off();
		};
	}, [rpc]);

	/** Creator flow: send the preset description to a Creator session
	 *  (app layer owns createAndSend → createSession + sendPrompt). */
	const submitPreset = (): void => {
		const desc = newDesc.trim();
		if (!desc || !onCreateChat) return;
		setNewDesc("");
		onCreateChat(desc);
	};

	const setDefault = (id: string): void => {
		void rpc
			?.request("presets.setDefault", { id })
			.then(() => {
				setDefaultModeId(id);
				window.dispatchEvent(new CustomEvent("musepi-gui-default-mode-changed", { detail: id }));
			})
			.catch(error => setErrors([String(error)]));
	};

	/** 「查看配置」:只读展示继承展开结果。数据源零新 RPC——根定义 modes.get,
	 *  链闭包由 modes.list 摘要行的 extends 一次算出,链上全部层并行 modes.get,
	 *  再交 resolveModeView 合并(环/悬空/超深链只记标记不抛错)。 */
	const openView = (id: string): void => {
		if (!rpc) return;
		setViewState({ status: "loading", id });
		void (async () => {
			try {
				const rootDef = await rpc.request<ModeDef | null>("presets.get", { id });
				if (!rootDef) {
					setViewState({ status: "error", id, error: t("settings.modesViewMissing", { id }) });
					return;
				}
				const rows = modes ?? [];
				const chainIds = collectChainIds(id, mid =>
					mid === id ? (rootDef.extends ?? []) : rows.find(r => r.id === mid)?.extends,
				);
				const fetched = await Promise.all(
					chainIds.map(mid =>
						mid === id
							? Promise.resolve(rootDef)
							: rpc.request<ModeDef | null>("presets.get", { id: mid }).catch(() => null),
					),
				);
				const byId = new Map<string, ModeDefLike>();
				for (const def of fetched) {
					if (def) byId.set(def.id, def);
				}
				const view = resolveModeView(id, mid => byId.get(mid));
				setViewState({ status: "ready", id, view });
			} catch (error) {
				setViewState({ status: "error", id, error: String(error) });
			}
		})();
	};

	const openDuplicate = (id: string): void => {
		if (!rpc) return;
		void rpc
			.request<ModeDef | null>("presets.get", { id })
			.then(def => {
				if (!def) return;
				setDuplicateSource(def);
				setDupId("");
				setSaveMsg(null);
			})
			.catch(error => setErrors([String(error)]));
	};

	const doDuplicate = async (): Promise<void> => {
		if (!rpc || !duplicateSource || !dupId.trim()) return;
		const id = dupId.trim();
		if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) {
			setSaveMsg(`⚠ invalid id: ${id}`);
			return;
		}
		setSaving(true);
		try {
			await rpc.request("presets.save", { ...duplicateSource, id, label: duplicateSource.label ?? id });
			setSaveMsg(t("settings.modesSaved"));
			setDuplicateSource(null);
		} catch (error) {
			setSaveMsg(`⚠ ${String(error)}`);
		} finally {
			setSaving(false);
		}
	};

	const openModesDir = async (): Promise<void> => {
		if (!modesDir) return;
		const api = (
			window as unknown as { electronAPI?: { openPath?(p: string): Promise<{ ok?: boolean; error?: string }> } }
		).electronAPI;
		const res = await api?.openPath?.(modesDir);
		if (res && res.ok === false) setErrors([String(res.error)]);
	};

	const remove = (id: string): void => {
		if (!rpc) return;
		void rpc
			.request("presets.delete", { id })
			.then(() => {
				setModes(prev => (prev ? prev.filter(m => m.id !== id) : prev));
				setErrors([]);
			})
			.catch(error => setErrors([String(error)]));
	};

	/** 分组卡片:内置(builtin)与自定义分两卡片区。插件注册的
	 * 预设(source=extension)归入自定义区,操作按钮自带禁用逻辑。 */
	const builtinModes = modes?.filter(m => m.builtin === true) ?? [];
	const customModes = modes?.filter(m => m.builtin !== true) ?? [];

	const renderModeCard = (mode: ModeRow): ReactNode => {
		const isDefault = defaultModeId === mode.id;
		return (
			<div
				key={mode.id}
				className={`gui-agent-card gui-agent-card--interactive gui-card--interactive cursor-pointer${
					isDefault ? " gui-agent-card--active gui-card--selected" : ""
				}`}
				onClick={() => setDefault(mode.id)}
				role="button"
				tabIndex={0}
				aria-pressed={isDefault}
				onKeyDown={e => {
					if (e.key === "Enter" || e.key === " ") setDefault(mode.id);
				}}
			>
				<div className="min-w-0 flex-1">
					<div className="flex flex-wrap items-center gap-1.5">
						{isDefault && <Icon name="check" className="h-3.5 w-3.5 flex-shrink-0 text-[var(--color-accent)]" />}
						<span className="truncate text-[13px] font-medium">{resolveModeLabel(mode.id, modes)}</span>
						<span className="text-[11px] text-[var(--color-text-faint)]">({mode.id})</span>
						{isDefault && (
							<span className="gui-agent-card-badge--accent">{t("settings.modesViewDefaultBadge")}</span>
						)}
						<span className="gui-provider-chip">
							{mode.builtin === true ? t("settings.modesBuiltinBadge") : t("settings.modesCustomBadge")}
						</span>
						{mode.promptComplete ? (
							<span className="gui-provider-chip">{t("settings.modesCompleteBadge")}</span>
						) : null}
						{mode.extensions?.length === 0 ? (
							<span className="gui-provider-chip">{t("settings.modesCoreOnlyBadge")}</span>
						) : null}
						{mode.settingsKeys.length > 0 ? (
							<span className="gui-provider-chip">
								{t("settings.settingsWithCount", { count: String(mode.settingsKeys.length) })}
							</span>
						) : null}
					</div>
					{mode.description ? (
						<div className="mt-0.5 text-[12px] text-[var(--color-text-muted)]">{mode.description}</div>
					) : null}
					{mode.extends.length > 0 ? (
						<div className="mt-0.5 text-[12px] text-[var(--color-text-faint)]">
							{t("settings.modesBased")} {mode.extends.map(e => resolveModeLabel(e, modes)).join(" + ")}
						</div>
					) : null}
					{/* 卡片右下角操作：内置 = 查看/复制;
					 * 自定义 = 编辑/打开目录/复制/删除。点击卡片主体 = 设为默认。 */}
					<div className="mt-1.5 flex items-center gap-2" onClick={e => e.stopPropagation()}>
						<button
							type="button"
							className="text-[12px] text-[var(--color-accent)] hover:underline"
							onClick={() => openView(mode.id)}
							disabled={mode.source === "extension"}
						>
							{t("settings.modesView")}
						</button>
						<button
							type="button"
							className="text-[12px] text-[var(--color-accent)] hover:underline"
							onClick={() => openDuplicate(mode.id)}
							disabled={mode.source === "extension"}
						>
							{t("settings.modesDuplicate")}
						</button>
						{mode.builtin !== true && mode.source !== "extension" && (
							<>
								<button
									type="button"
									className="text-[12px] text-[var(--color-accent)] hover:underline"
									onClick={() => void openModesDir()}
								>
									{t("settings.modesOpenDir")}
								</button>
								<button
									type="button"
									className="text-[12px] text-[var(--color-danger)] hover:underline"
									onClick={() => remove(mode.id)}
								>
									{t("settings.modesDelete")}
								</button>
							</>
						)}
					</div>
				</div>
			</div>
		);
	};

	return (
		<>
			<p className="gui-settings-page-desc">{t("settings.modesDescription")}</p>
			{errors.length > 0 && (
				<div className="gui-settings-row text-[12px] text-[var(--color-danger)]">{errors.join("; ")}</div>
			)}
			{/* 新建预设:看板式始终可见自然语言输入框 —— Enter/发送把预设描述
			 * 发给 Creator 会话,由 Creator 设计并保存预设。SpotlightCard
			 * 提供板输入框同款光标跟随光晕(accent 微光),overflow-visible 让
			 * 发送按钮的 glow 不被容器裁掉。 */}
			<SpotlightCard
				className="mt-2 flex items-center gap-2 overflow-visible rounded-xl border border-[var(--color-accent)] bg-[var(--color-surface)] px-3 py-1.5"
				spotlightColor="color-mix(in oklab, var(--color-accent) 10%, transparent)"
				glowSize={340}
			>
				<input
					className="gui-board-home-input"
					placeholder={t("settings.modesCreatePlaceholder")}
					value={newDesc}
					onChange={e => setNewDesc(e.target.value)}
					onKeyDown={e => {
						if (e.key === "Enter") submitPreset();
					}}
				/>
				<button
					type="button"
					className="gui-board-home-send"
					disabled={!newDesc.trim() || !onCreateChat}
					onClick={submitPreset}
				>
					<Icon name="arrow-up" className="h-4 w-4" />
				</button>
			</SpotlightCard>

			{modes === null ? (
				<div className="gui-settings-row text-[12px] text-[var(--color-text-muted)]">{t("settings.loading")}</div>
			) : modes.length === 0 ? (
				<div className="gui-settings-row text-[12px] text-[var(--color-text-muted)]">
					{t("settings.modesEmpty")}
				</div>
			) : (
				<>
					<p className="mt-1 text-[11px] text-[var(--color-text-faint)]">{t("settings.modesDefaultHint")}</p>
					{builtinModes.length > 0 && (
						<>
							<div className="gui-modes-group-title">{t("settings.modesBuiltinGroup")}</div>
							<div className="mt-1 flex flex-col gap-2">{builtinModes.map(renderModeCard)}</div>
						</>
					)}
					{customModes.length > 0 && (
						<>
							<div className="gui-modes-group-title">{t("settings.modesCustomGroup")}</div>
							<div className="mt-1 flex flex-col gap-2">{customModes.map(renderModeCard)}</div>
						</>
					)}
				</>
			)}
			{/* 「查看配置」弹窗(DialogFrame = 进入/退出动画 + Escape/焦点托管 +
			 * portal 到 body;始终挂载、用 open 驱动,条件挂载会杀掉退出动画):
			 * 只读展示继承展开结果——继承链逐层 + 提示词区块(按 order)+ 扩展
			 * 白名单 + settings 覆盖 + 标志位,环/悬空/超深链显示诊断提示。 */}
			<DialogFrame
				open={viewState.status !== "idle"}
				onClose={() => setViewState({ status: "idle" })}
				label={t("settings.modesViewTitle")}
				labelledBy="gui-modes-view-title"
				describedBy="gui-modes-view-desc"
				className="gui-modes-view-dialog"
				morphKey={viewState.status}
			>
				{viewState.status !== "idle" && (
					<>
						<div className="gui-dialog-head gui-modes-view-head">
							<div className="gui-modes-view-heading">
								<h3 id="gui-modes-view-title" className="gui-modes-view-title">
									{t("settings.modesViewTitle")}
								</h3>
								<div id="gui-modes-view-desc" className="gui-modes-view-summary">
									<span className="gui-modes-view-name">{resolveModeLabel(viewState.id, modes)}</span>
									<code className="gui-modes-view-id">{viewState.id}</code>
									<span className="gui-provider-chip">
										{modes?.find(mode => mode.id === viewState.id)?.builtin === true
											? t("settings.modesBuiltinBadge")
											: t("settings.modesCustomBadge")}
									</span>
									{defaultModeId === viewState.id ? (
										<span className="gui-provider-chip gui-modes-chip--accent">
											{t("settings.modesViewDefaultBadge")}
										</span>
									) : null}
								</div>
							</div>
							<button
								type="button"
								className="gui-tool-btn gui-modes-view-close"
								aria-label={t("settings.close")}
								title={t("settings.close")}
								onClick={() => setViewState({ status: "idle" })}
							>
								<Icon name="close" className="h-4 w-4" />
							</button>
						</div>
						{viewState.status === "loading" ? (
							<div className="gui-modes-view-state">{t("settings.loading")}</div>
						) : viewState.status === "error" ? (
							<div className="gui-modes-view-state gui-modes-view-state--error" role="alert">
								{viewState.error}
							</div>
						) : (
							<ModeViewBody id={viewState.id} view={viewState.view} catalog={modes} />
						)}
					</>
				)}
			</DialogFrame>
			{/* 复制弹窗(DialogFrame 紧凑样式 gui-dialog--confirm:自动尺寸 +
			 * 进入/退出动画):输入新 id → 复制为自定义预设。 */}
			<DialogFrame
				open={duplicateSource !== null}
				onClose={() => setDuplicateSource(null)}
				label={t("settings.modesDuplicate2")}
				className="gui-dialog--confirm"
			>
				{duplicateSource && (
					<>
						<h3 className="text-[14px] font-medium">{t("settings.modesDuplicate2")}</h3>
						<p className="mt-1 text-[12px] text-[var(--color-text-muted)]">{t("settings.modesDuplicateHint")}</p>
						<input
							className="mt-2 w-full rounded-md border border-[var(--border)] bg-[var(--color-surface)] px-2 py-1 text-[13px] outline-none focus:border-[var(--color-accent)]"
							placeholder={`${duplicateSource.id}-copy`}
							autoFocus
							value={dupId}
							onChange={e => setDupId(e.target.value)}
							onKeyDown={e => {
								if (e.key === "Enter") void doDuplicate();
								if (e.key === "Escape") setDuplicateSource(null);
							}}
						/>
						<div className="mt-3 flex items-center gap-2">
							<button
								type="button"
								className="gui-pane-action"
								onClick={() => void doDuplicate()}
								disabled={saving || !dupId.trim()}
							>
								<span>{t("settings.modesDuplicate")}</span>
							</button>
							<button type="button" className="gui-pane-action" onClick={() => setDuplicateSource(null)}>
								<span>{t("settings.modesCancel")}</span>
							</button>
							{saveMsg && <span className="text-[12px] text-[var(--color-text-muted)]">{saveMsg}</span>}
						</div>
					</>
				)}
			</DialogFrame>
		</>
	);
}

/** 「查看配置」正文:诊断警告(环/截断/悬空)→ 继承链逐层 → 展开结果四段
 *  (提示词区块按 order、扩展白名单、settings 覆盖、标志位)。展示顺序
 *  把 sources(拓扑序,父先子后)反转成「当前预设 → 父 → 祖父」的继承
 *  阅读方向,与卡片行的「基于 X + Y」一致。 */
type SettingValueKind = "string" | "number" | "boolean" | "null" | "array" | "object" | "other";

function settingValueKind(value: unknown): SettingValueKind {
	if (value === null) return "null";
	if (Array.isArray(value)) return "array";
	const type = typeof value;
	if (type === "string" || type === "number" || type === "boolean") return type;
	return type === "object" ? "object" : "other";
}

function settingTypeLabel(kind: SettingValueKind): string {
	switch (kind) {
		case "string":
			return t("settings.modesViewTypeString");
		case "number":
			return t("settings.modesViewTypeNumber");
		case "boolean":
			return t("settings.modesViewTypeBoolean");
		case "null":
			return t("settings.modesViewTypeNull");
		case "array":
			return t("settings.modesViewTypeArray");
		case "object":
			return t("settings.modesViewTypeObject");
		default:
			return t("settings.modesViewTypeOther");
	}
}

function isPrimitiveItem(value: unknown): value is string | number | boolean | null {
	return value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

function scalarValueText(value: unknown): string {
	if (value === null) return "null";
	if (typeof value === "string") return value === "" ? '""' : value;
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	return String(value);
}

/** Pretty JSON for nested containers, shown in one bounded inner scroller so a
 *  large object/array can never stretch the dialog body or create horizontal
 *  overflow (long values wrap inside the `<pre>`). */
function formatStructuredValue(value: unknown): string {
	try {
		return JSON.stringify(value, null, 2) ?? String(value);
	} catch {
		return String(value);
	}
}

/** One settings-override value, rendered by shape instead of as raw JSON:
 *  booleans/scalars become compact value chips, primitive arrays become a
 *  count + wrapping chip cloud (`tools.disabled` must never arrive as one
 *  mammoth JSON line), and nested arrays/objects become indented code in a
 *  height-limited inner scroll block. Empty containers say so explicitly. */
function SettingValueView({ settingKey, value }: { settingKey: string; value: unknown }): ReactNode {
	const kind = settingValueKind(value);
	if (kind === "string" || kind === "number" || kind === "boolean") {
		return (
			<code
				className={`gui-modes-value-chip gui-modes-value-chip--${kind}`}
				data-modes-setting-value-kind={kind}
				{...(kind === "boolean" ? { "data-modes-bool": String(value) } : {})}
			>
				{scalarValueText(value)}
			</code>
		);
	}
	if (kind === "null") {
		return (
			<code className="gui-modes-value-chip gui-modes-value-chip--null" data-modes-setting-value-kind="null">
				null
			</code>
		);
	}
	if (kind === "array") {
		const list = value as unknown[];
		if (list.length === 0) {
			return (
				<span className="gui-modes-empty-value" data-modes-empty="array">
					<code className="gui-modes-mono">[]</code>
					<span>{t("settings.modesViewEmptyArray")}</span>
				</span>
			);
		}
		if (list.every(isPrimitiveItem)) {
			return (
				<div className="gui-modes-array-chips" data-modes-setting-chips="">
					{list.map((item, index) => {
						const itemKind = item === null ? "null" : typeof item;
						return (
							<code
								key={`${index}:${String(item)}`}
								className={`gui-modes-item-chip gui-modes-item-chip--${itemKind}`}
							>
								{scalarValueText(item)}
							</code>
						);
					})}
				</div>
			);
		}
		return (
			<pre className="gui-modes-code-block" tabIndex={0} aria-label={settingKey}>
				{formatStructuredValue(value)}
			</pre>
		);
	}
	if (kind === "object") {
		const entries = Object.entries(value as Record<string, unknown>);
		if (entries.length === 0) {
			return (
				<span className="gui-modes-empty-value" data-modes-empty="object">
					<code className="gui-modes-mono">{"{}"}</code>
					<span>{t("settings.modesViewEmptyObject")}</span>
				</span>
			);
		}
		return (
			<pre className="gui-modes-code-block" tabIndex={0} aria-label={settingKey}>
				{formatStructuredValue(value)}
			</pre>
		);
	}
	return <code className="gui-modes-value-chip">{String(value)}</code>;
}

/** One top-level settings override row: key + type/count line, then the value
 *  rendered by {@link SettingValueView}. Hairline separators come from the
 *  sibling rule so the card reads as one grouped surface, not nested borders. */
function ModeSettingRow({ settingKey, value }: { settingKey: string; value: unknown }): ReactNode {
	const kind = settingValueKind(value);
	let countNote: string | null = null;
	if (kind === "array") {
		countNote = t("settings.modesViewArrayCount", { count: String((value as unknown[]).length) });
	} else if (kind === "object") {
		countNote = t("settings.modesViewObjectCount", {
			count: String(Object.keys(value as Record<string, unknown>).length),
		});
	}
	return (
		<div className="gui-modes-setting" data-modes-setting={settingKey} data-modes-setting-kind={kind}>
			<div className="gui-modes-setting-head">
				<code className="gui-modes-setting-key">{settingKey}</code>
				<span className="gui-modes-type-pill">{settingTypeLabel(kind)}</span>
				{countNote ? <span className="gui-modes-count-note">{countNote}</span> : null}
			</div>
			<div className="gui-modes-setting-value">
				<SettingValueView settingKey={settingKey} value={value} />
			</div>
		</div>
	);
}

function ModeFlagRow({
	flag,
	label,
	on,
	detail,
	mono = true,
}: {
	flag: string;
	label: string;
	on?: boolean;
	detail?: string;
	mono?: boolean;
}): ReactNode {
	return (
		<div className="gui-modes-flag-row" data-modes-flag={flag}>
			<code className={mono ? "gui-modes-flag-key" : "gui-modes-flag-label"}>{label}</code>
			<span className="gui-modes-flag-value">
				{on === undefined ? (
					detail ? (
						<code className="gui-modes-value-chip">{detail}</code>
					) : (
						<span className="gui-modes-muted">{t("settings.modesViewModelRoleNone")}</span>
					)
				) : (
					<span className={`gui-provider-chip gui-modes-flag-chip${on ? " gui-modes-flag-chip--on" : ""}`}>
						{on ? t("settings.modesViewFlag") : t("settings.modesViewFlagOff")}
					</span>
				)}
				{on !== undefined && detail ? <code className="gui-modes-flag-source">{detail}</code> : null}
			</span>
		</div>
	);
}

/** 「查看配置」正文:诊断警告(环/截断/悬空)→ 继承链逐层 → 展开结果四段
 *  (提示词区块按 order、扩展白名单、settings 覆盖、标志位)。展示顺序
 *  把 sources(拓扑序,父先子后)反转成「当前预设 → 父 → 祖父」的继承
 *  阅读方向,与卡片行的「基于 X + Y」一致。 */
function ModeViewBody({
	id,
	view,
	catalog,
}: {
	id: string;
	view: ModeChainView;
	catalog: ModeRow[] | null;
}): ReactNode {
	const { resolved } = view;
	const chainDisplay = [...view.sources].reverse();
	const settingsEntries = Object.entries(resolved.settings);
	const promptSorted = [...resolved.prompt].sort((a, b) => a.order - b.order);
	const diagnostics = Boolean(view.cycle) || view.truncated || view.missing.length > 0;
	return (
		<FadeScroll className="gui-modes-view-body">
			{diagnostics ? (
				<div className="gui-modes-diagnostics">
					{view.cycle && (
						<div className="gui-modes-alert gui-modes-alert--danger" role="alert" data-modes-diagnostic="cycle">
							<Icon name="alert" className="gui-modes-alert-icon h-3.5 w-3.5" aria-hidden="true" />
							<span>{t("settings.modesViewCycleWarning", { path: view.cycle.join(" → ") })}</span>
						</div>
					)}
					{view.truncated && (
						<div
							className="gui-modes-alert gui-modes-alert--warn"
							role="status"
							data-modes-diagnostic="truncated"
						>
							<Icon name="alert" className="gui-modes-alert-icon h-3.5 w-3.5" aria-hidden="true" />
							<span>{t("settings.modesViewTruncated", { max: String(MAX_MODE_CHAIN_DEPTH) })}</span>
						</div>
					)}
					{view.missing.map(missingId => (
						<div
							key={missingId}
							className="gui-modes-alert gui-modes-alert--danger"
							role="alert"
							data-modes-diagnostic="missing"
						>
							<Icon name="alert" className="gui-modes-alert-icon h-3.5 w-3.5" aria-hidden="true" />
							<span>{t("settings.modesViewMissing", { id: missingId })}</span>
						</div>
					))}
				</div>
			) : null}

			<section className="gui-modes-card" data-modes-section="chain" aria-labelledby="gui-modes-chain-title">
				<div className="gui-modes-card-head">
					<h4 id="gui-modes-chain-title" className="gui-modes-card-title">
						{t("settings.modesViewChain")}
					</h4>
				</div>
				{chainDisplay.length === 0 ? (
					<div className="gui-modes-empty">{t("settings.modesViewNone")}</div>
				) : (
					<ol className="gui-modes-chain">
						{chainDisplay.map((nodeId, i) => (
							<li key={nodeId} className="gui-modes-chain-row" data-modes-chain-root={i === 0 ? "" : undefined}>
								<span className="gui-modes-chain-rail" aria-hidden="true">
									<span className="gui-modes-chain-dot" />
								</span>
								<div className="gui-modes-chain-copy">
									<div className="gui-modes-chain-line">
										<span className="gui-modes-chain-name">{resolveModeLabel(nodeId, catalog)}</span>
										{i === 0 ? (
											<span className="gui-provider-chip gui-modes-chip--accent">
												{t("settings.modesViewChainRoot")}
											</span>
										) : (
											<span className="gui-modes-chain-rel">{t("settings.modesViewChainParent")}</span>
										)}
									</div>
									<code className="gui-modes-chain-id">{nodeId}</code>
								</div>
							</li>
						))}
					</ol>
				)}
			</section>

			<section className="gui-modes-card" data-modes-section="prompt" aria-labelledby="gui-modes-prompt-title">
				<div className="gui-modes-card-head">
					<h4 id="gui-modes-prompt-title" className="gui-modes-card-title">
						{t("settings.modesViewPromptSections")}
					</h4>
				</div>
				{promptSorted.length === 0 ? (
					<div className="gui-modes-empty">{t("settings.modesViewPromptEmpty")}</div>
				) : (
					<div className="gui-modes-prompt-list">
						{promptSorted.map(section => (
							<article key={section.name} className="gui-modes-prompt-block">
								<div className="gui-modes-prompt-head">
									<span className="gui-modes-order-badge" title={t("settings.modesPromptOrder")}>
										<span className="gui-modes-order-label">{t("settings.modesPromptOrder")}</span>
										<span className="gui-modes-order-value">{section.order}</span>
									</span>
									<span className="gui-modes-prompt-name">{section.name}</span>
								</div>
								<pre className="gui-modes-prompt-text" tabIndex={0} aria-label={section.name}>
									{section.text}
								</pre>
							</article>
						))}
					</div>
				)}
			</section>

			<section
				className="gui-modes-card"
				data-modes-section="extensions"
				aria-labelledby="gui-modes-extensions-title"
			>
				<div className="gui-modes-card-head">
					<h4 id="gui-modes-extensions-title" className="gui-modes-card-title">
						{t("settings.modesViewExtensions")}
					</h4>
					{resolved.extensionsExplicit && resolved.extensions ? (
						<span className="gui-modes-count-pill">
							{t("settings.modesViewArrayCount", { count: String(resolved.extensions.length) })}
						</span>
					) : null}
				</div>
				<div className="gui-modes-card-body">
					{!resolved.extensionsExplicit ? (
						<div className="gui-modes-inline-note">
							<Icon name="check" className="h-3.5 w-3.5" aria-hidden="true" />
							<span>{t("settings.modesExtensionsAll")}</span>
						</div>
					) : resolved.extensions && resolved.extensions.length > 0 ? (
						<div className="gui-modes-chip-cloud">
							{resolved.extensions.map(ext => (
								<span key={ext} className="gui-provider-chip gui-modes-ext-chip">
									{ext}
								</span>
							))}
						</div>
					) : (
						<div className="gui-modes-empty gui-modes-empty--inset">{t("settings.modesExtensionsNone")}</div>
					)}
				</div>
			</section>

			<section className="gui-modes-card" data-modes-section="settings" aria-labelledby="gui-modes-settings-title">
				<div className="gui-modes-card-head">
					<h4 id="gui-modes-settings-title" className="gui-modes-card-title">
						{t("settings.modesViewSettings")}
					</h4>
					{settingsEntries.length > 0 ? (
						<span className="gui-modes-count-pill">
							{t("settings.settingsWithCount", { count: String(settingsEntries.length) })}
						</span>
					) : null}
				</div>
				{settingsEntries.length === 0 ? (
					<div className="gui-modes-empty">{t("settings.modesViewSettingsEmpty")}</div>
				) : (
					<div className="gui-modes-settings-list">
						{settingsEntries.map(([key, value]) => (
							<ModeSettingRow key={key} settingKey={key} value={value} />
						))}
					</div>
				)}
			</section>

			<section className="gui-modes-card" data-modes-section="flags" aria-labelledby="gui-modes-flags-title">
				<div className="gui-modes-card-head">
					<h4 id="gui-modes-flags-title" className="gui-modes-card-title">
						{t("settings.modesViewFlags")}
					</h4>
				</div>
				<div className="gui-modes-flags">
					<ModeFlagRow
						flag="promptComplete"
						label="promptComplete"
						on={resolved.promptComplete}
						detail={resolved.promptCompleteSource}
					/>
					<ModeFlagRow flag="runtimeContext" label="runtimeContext" on={resolved.runtimeContext} />
					<ModeFlagRow
						flag="modelRole"
						label={t("settings.modesViewModelRole")}
						detail={resolved.modelRole}
						mono={false}
					/>
				</div>
			</section>

			{/* 兜底提示:视图根 id 与展示 id 不符说明聚合来自部分链。 */}
			{view.missing.includes(id) && (
				<div className="gui-modes-footnote">
					{t("settings.modesViewTitle")} · {id}
				</div>
			)}
		</FadeScroll>
	);
}
