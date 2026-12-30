import type { RpcClient } from "@musepi/client-core";
import { useLocale } from "@musepi/client-core";
import { dispatchDeepLink } from "@musepi/client-core/src/lib/deep-link/registry";
import { useConfirm } from "@musepi/client-core/src/lib/prompt-dialog";
import {
	deleteProject,
	listProjects,
	setProjectPrimary,
	updateProject,
} from "@musepi/client-core/src/lib/workspace-projects";
import { GuiSelect, Icon, InspectorCard, SearchField, StackedMeter } from "@musepi/client-ui-primitives";
import { Disclosure } from "@musepi/client-ui-primitives/src/client/Disclosure";
import { DirectoryListEditor } from "@musepi/client-ui-settings-form/src/client/DirectoryListEditor";
import type {
	ExtensionManifestEntry,
	ManagedExtensionKind,
	ProjectTokenBudgetItem,
	ProjectTokenBudgetReport,
	WorkspaceProject,
} from "@musepi/pi-wire";
import { AlertTriangle, ChevronDown, ExternalLink, X } from "lucide-react";
import { type CSSProperties, memo, type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { pickDirectory } from "../../lib/electron";
import { GithubRunnerCard } from "./GithubRunnerCard";
import enUS from "./locale/en-US.json";
import zhCN from "./locale/zh-CN.json";
import "./project-settings.css";

interface SlotProps {
	rpc?: RpcClient | null;
	settingsSection?: {
		rowKey?: string;
		group?: string;
	};
}

type OverrideMode = "inherit" | "on" | "off";
type ExtensionFilter = "all" | "overridden" | "limited";
type BudgetKind = "rule" | "skill" | "mcp";
type CopyKey = Exclude<keyof typeof enUS, "meta">;
type TranslateFn = (key: CopyKey, vars?: Record<string, string | number>) => string;

const GROUP_ORDER: readonly ManagedExtensionKind[] = ["plugin", "rule", "skill", "mcp", "hook"];
const AUTO_EXPAND_THRESHOLD = 12;
const OVERRIDE_MODES: readonly OverrideMode[] = ["inherit", "on", "off"];

function useCopy(): TranslateFn {
	const locale = useLocale();
	const dict = locale.startsWith("zh") ? zhCN : enUS;
	return useCallback(
		(key: CopyKey, vars?: Record<string, string | number>): string => {
			let text: string = dict[key] ?? enUS[key] ?? key;
			if (vars) {
				for (const [k, v] of Object.entries(vars)) text = text.replace(`{${k}}`, String(v));
			}
			return text;
		},
		[dict],
	);
}

function pluginShortName(parentPluginId: string | undefined): string | null {
	if (!parentPluginId) return null;
	const stripped = parentPluginId.startsWith("plugin:") ? parentPluginId.slice("plugin:".length) : parentPluginId;
	return stripped.trim() || null;
}

function sourceScopeLabel(scope: string, tr: TranslateFn): string {
	if (scope === "builtin") return tr("scopeBuiltin");
	return scope === "project" ? tr("scopeProject") : tr("scopeGlobal");
}

function groupLabel(kind: ManagedExtensionKind, tr: TranslateFn): string {
	switch (kind) {
		case "plugin":
			return tr("groupPlugin");
		case "rule":
			return tr("groupRule");
		case "skill":
			return tr("groupSkill");
		case "mcp":
			return tr("groupMcp");
		case "hook":
			return tr("groupHook");
	}
}

function budgetReasonTooltip(
	item: Pick<
		ProjectTokenBudgetItem,
		| "budgetStatus"
		| "budgetReason"
		| "fullTokens"
		| "activeTokens"
		| "excludedToolCount"
		| "excludedToolTokens"
		| "excludedTools"
	>,
	tr: TranslateFn,
): string | undefined {
	if (item.excludedToolCount && item.excludedToolCount > 0) {
		const names = (item.excludedTools ?? [])
			.slice(0, 8)
			.map(t => t.name)
			.join(", ");
		const vars = {
			n: item.excludedToolCount,
			tokens: (item.excludedToolTokens ?? Math.max(0, item.fullTokens - item.activeTokens)).toLocaleString(),
			names,
		};
		return names ? tr("reasonMcpToolsExcludedList", vars) : tr("reasonMcpToolsExcluded", vars);
	}
	if (item.budgetStatus !== "excluded" && item.budgetStatus !== "demoted_pointer") return undefined;
	const vars = {
		full: item.fullTokens.toLocaleString(),
		active: item.activeTokens.toLocaleString(),
	};
	if (item.budgetReason === "over_rules_budget" || item.budgetStatus === "demoted_pointer") {
		return tr("reasonOverRules", vars);
	}
	if (item.budgetReason?.includes("sub")) {
		return tr("reasonOverSubLimit", vars);
	}
	return tr("reasonOverExtensions", vars);
}

/** Lightweight, zero-observer 3-state override switch (avoids mounting 100+
 *  ResizeObservers and getComputedStyle reads in large extension lists). */
const OverrideSwitch = memo(function OverrideSwitch({
	value,
	disabled,
	onChange,
	labels,
}: {
	value: OverrideMode;
	disabled: boolean;
	onChange(next: OverrideMode): void;
	labels: { inherit: string; on: string; off: string };
}): ReactNode {
	const activeIndex = OVERRIDE_MODES.indexOf(value);
	const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
		if (disabled) return;
		let nextIdx = -1;
		if (event.key === "ArrowRight" || event.key === "ArrowDown") nextIdx = (activeIndex + 1) % 3;
		else if (event.key === "ArrowLeft" || event.key === "ArrowUp") nextIdx = (activeIndex + 2) % 3;
		else if (event.key === "Home") nextIdx = 0;
		else if (event.key === "End") nextIdx = 2;
		if (nextIdx === -1) return;
		event.preventDefault();
		onChange(OVERRIDE_MODES[nextIdx]!);
	};

	return (
		<div
			className="gui-proj-ov"
			data-mode={value}
			data-disabled={disabled ? "true" : undefined}
			role="radiogroup"
			style={{ "--ov-idx": activeIndex } as CSSProperties}
			onKeyDown={handleKeyDown}
		>
			<span className="gui-proj-ov__thumb" aria-hidden="true" />
			{OVERRIDE_MODES.map(mode => {
				const checked = mode === value;
				return (
					<button
						key={mode}
						type="button"
						role="radio"
						aria-checked={checked}
						tabIndex={!disabled && checked ? 0 : -1}
						disabled={disabled}
						className="gui-proj-ov__btn"
						onClick={() => {
							if (!disabled && mode !== value) onChange(mode);
						}}
					>
						{labels[mode]}
					</button>
				);
			})}
		</div>
	);
});

const BudgetDetailRow = memo(function BudgetDetailRow({
	item,
	busy,
	onDisable,
	tr,
}: {
	item: ProjectTokenBudgetItem;
	busy: boolean;
	onDisable(id: string): void;
	tr: TranslateFn;
}): ReactNode {
	const plugin = pluginShortName(item.parentPluginId);
	const hasExcludedTools = (item.excludedToolCount ?? 0) > 0;
	const limited = hasExcludedTools || item.budgetStatus === "excluded" || item.budgetStatus === "demoted_pointer";
	const reason = budgetReasonTooltip(item, tr);
	return (
		<div className="gui-proj-detail-row">
			<div className="gui-proj-detail-left">
				<span
					className={`gui-proj-dot${item.budgetStatus === "disabled" ? " gui-proj-dot--muted" : ""}`}
					data-kind={item.kind}
					aria-hidden="true"
				/>
				<span className="gui-proj-detail-name" title={item.displayName}>
					{item.displayName}
				</span>
				<span className="gui-proj-pill" data-scope={item.scope}>
					{sourceScopeLabel(item.scope, tr)}
				</span>
				{plugin && (
					<span className="gui-proj-pill gui-proj-pill--plugin">{tr("pluginBadge", { name: plugin })}</span>
				)}
				{item.kind === "rule" && item.alwaysApply && (
					<span className="gui-proj-pill">{tr("alwaysApplyBadge")}</span>
				)}
				{limited && (
					<span className="gui-proj-pill gui-proj-pill--warn" title={reason}>
						<AlertTriangle size={10} aria-hidden="true" />
						{hasExcludedTools
							? tr("toolsExcludedCount", { n: item.excludedToolCount! })
							: item.budgetStatus === "excluded"
								? tr("excludedCount", { n: 1 })
								: tr("demotedCount", { n: 1 })}
					</span>
				)}
			</div>
			<div className="gui-proj-detail-right">
				{item.toolCount !== undefined && (
					<span className="gui-proj-tool-count">{tr("toolCountLabel", { n: item.toolCount })}</span>
				)}
				{limited && item.fullTokens > item.activeTokens && (
					<span className="gui-proj-tok-strike">{item.fullTokens.toLocaleString()}</span>
				)}
				<span className="gui-proj-tok">{item.activeTokens.toLocaleString()}</span>
				<span className="gui-proj-row-actions">
					{item.budgetStatus !== "disabled" && (
						<button
							type="button"
							className="gui-proj-mini-btn"
							disabled={busy}
							onClick={() => onDisable(item.id)}
						>
							{busy ? tr("ghStatusChecking") : tr("disableHere")}
						</button>
					)}
					<button
						type="button"
						className="gui-proj-icon-btn"
						title={tr("openDetail")}
						aria-label={tr("openDetail")}
						onClick={() => dispatchDeepLink(item.deepLink)}
					>
						<ExternalLink size={12.5} aria-hidden="true" />
					</button>
				</span>
			</div>
		</div>
	);
});

const ExtensionRow = memo(function ExtensionRow({
	ext,
	busy,
	labels,
	onChangeMode,
	tr,
}: {
	ext: ExtensionManifestEntry;
	busy: boolean;
	labels: { inherit: string; on: string; off: string };
	onChangeMode(id: string, mode: OverrideMode): void;
	tr: TranslateFn;
}): ReactNode {
	const mode: OverrideMode = ext.projectOverride === true ? "on" : ext.projectOverride === false ? "off" : "inherit";
	const plugin = pluginShortName(ext.parentPluginId);
	const hasExcludedTools = (ext.excludedToolCount ?? 0) > 0;
	const limited = hasExcludedTools || ext.budgetStatus === "excluded" || ext.budgetStatus === "demoted_pointer";
	const tokenCount = ext.tokenEstimate.activeTokens;
	const reason = budgetReasonTooltip(
		{
			budgetStatus: ext.budgetStatus,
			budgetReason: ext.budgetReason,
			fullTokens: ext.tokenEstimate.fullTokens,
			activeTokens: ext.tokenEstimate.activeTokens,
			excludedToolCount: ext.excludedToolCount,
			excludedToolTokens: ext.excludedToolTokens,
			excludedTools: ext.excludedTools,
		},
		tr,
	);
	return (
		<div className="gui-proj-ext-row">
			<div className="gui-proj-ext-meta">
				<div className="gui-proj-ext-titleline">
					<span className="gui-proj-ext-name">{ext.displayName}</span>
					<span className="gui-proj-pill" data-scope={ext.sourceScope}>
						{sourceScopeLabel(ext.sourceScope, tr)}
					</span>
					{plugin && (
						<span className="gui-proj-pill gui-proj-pill--plugin">{tr("pluginBadge", { name: plugin })}</span>
					)}
					{(ext.projectOverride === true || ext.projectOverride === false) && (
						<span className="gui-proj-pill gui-proj-pill--override">{tr("overrideBadge")}</span>
					)}
					{ext.readonly && <span className="gui-proj-pill">{tr("readonlyBadge")}</span>}
					{ext.disabledReason === "parent-disabled" && (
						<span className="gui-proj-pill gui-proj-pill--warn">{tr("parentDisabled")}</span>
					)}
					{limited && (
						<span className="gui-proj-pill gui-proj-pill--warn" title={reason}>
							<AlertTriangle size={10} aria-hidden="true" />
							{hasExcludedTools
								? tr("toolsExcludedCount", { n: ext.excludedToolCount! })
								: ext.budgetStatus === "excluded"
									? tr("excludedCount", { n: 1 })
									: tr("demotedCount", { n: 1 })}
						</span>
					)}
					{ext.toolCount !== undefined && (
						<span className="gui-proj-tool-count">{tr("toolCountLabel", { n: ext.toolCount })}</span>
					)}
					{tokenCount > 0 && (
						<span className="gui-proj-cat-pct">{tr("tokUnit", { n: tokenCount.toLocaleString() })}</span>
					)}
				</div>
				{ext.description && <p className="gui-proj-ext-desc">{ext.description}</p>}
			</div>
			<div className="gui-proj-ext-controls">
				{!ext.readonly && (
					<OverrideSwitch
						value={mode}
						disabled={busy}
						labels={labels}
						onChange={next => onChangeMode(ext.id, next)}
					/>
				)}
				<button
					type="button"
					className="gui-proj-icon-btn"
					title={tr("openDetail")}
					aria-label={tr("openDetail")}
					onClick={() => dispatchDeepLink(ext.deepLink)}
				>
					<ExternalLink size={13} aria-hidden="true" />
				</button>
			</div>
		</div>
	);
});

export default function ProjectSettingsPage({ rpc, settingsSection }: SlotProps): ReactNode {
	const tr = useCopy();
	const { confirm } = useConfirm();
	const [projects, setProjects] = useState<WorkspaceProject[]>([]);
	const [selectedProjectId, setSelectedProjectId] = useState<string>(settingsSection?.rowKey ?? "");
	const [workspaceFilter, setWorkspaceFilter] = useState<string>("__all__");
	const [extensions, setExtensions] = useState<ExtensionManifestEntry[]>([]);
	const [budget, setBudget] = useState<ProjectTokenBudgetReport | null>(null);
	const [rulesLimitInput, setRulesLimitInput] = useState("20000");
	const [extLimitInput, setExtLimitInput] = useState("20000");
	const [autoDegrade, setAutoDegrade] = useState(true);
	const [busyId, setBusyId] = useState<string | null>(null);
	const [savedNote, setSavedNote] = useState(false);
	const [error, setError] = useState<string | null>(null);

	// Interactive budget breakdown linkage & disclosure state.
	const [hoveredBudgetKey, setHoveredBudgetKey] = useState<string | null>(null);
	const [openBudgetKinds, setOpenBudgetKinds] = useState<Partial<Record<BudgetKind, boolean>>>({});

	// Extension search, filter, and per-kind group disclosure state.
	const [extQuery, setExtQuery] = useState("");
	const [extFilter, setExtFilter] = useState<ExtensionFilter>("all");
	const [groupOpenOverrides, setGroupOpenOverrides] = useState<Partial<Record<ManagedExtensionKind, boolean>>>({});

	const activeProject = useMemo(
		() => projects.find(p => p.id === selectedProjectId) ?? projects[0] ?? null,
		[projects, selectedProjectId],
	);

	const modeLabels = useMemo(
		() => ({ inherit: tr("modeInherit"), on: tr("modeEnable"), off: tr("modeDisable") }),
		[tr],
	);

	const refreshProjects = useCallback(async () => {
		if (!rpc) return;
		const rows = await listProjects(rpc);
		setProjects(rows);
		setSelectedProjectId(prev => {
			if (prev && rows.some(r => r.id === prev)) return prev;
			if (settingsSection?.rowKey && rows.some(r => r.id === settingsSection.rowKey)) return settingsSection.rowKey;
			return rows[0]?.id ?? "";
		});
	}, [rpc, settingsSection?.rowKey]);

	const refreshState = useCallback(async () => {
		if (!rpc || !activeProject) return;
		try {
			setError(null);
			const res = await rpc.request<{
				extensions: ExtensionManifestEntry[];
				budget: ProjectTokenBudgetReport;
			}>("projectConfig.extensions", {
				projectId: activeProject.id,
				primaryRoot: activeProject.root,
				...(workspaceFilter !== "__all__" ? { workspaceFilter } : {}),
			});
			setExtensions(res.extensions ?? []);
			setBudget(res.budget ?? null);
			if (res.budget) {
				setRulesLimitInput(String(res.budget.budgets.rulesMaxTokens));
				setExtLimitInput(String(res.budget.budgets.extensionsMaxTokens));
				setAutoDegrade(res.budget.autoDegradeOverBudget);
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		}
	}, [rpc, activeProject, workspaceFilter]);

	useEffect(() => {
		void refreshProjects();
	}, [refreshProjects]);

	useEffect(() => {
		void refreshState();
	}, [refreshState]);

	useEffect(() => {
		if (settingsSection?.group !== "github") return;
		const timer = window.setTimeout(() => {
			document.getElementById("github-runner")?.scrollIntoView({ behavior: "smooth", block: "start" });
		}, 120);
		return () => window.clearTimeout(timer);
	}, [settingsSection?.group, activeProject?.id]);

	const setOverride = useCallback(
		async (extId: string, mode: OverrideMode) => {
			if (!rpc || !activeProject) return;
			setBusyId(extId);
			setError(null);
			try {
				if (mode === "inherit") {
					await rpc.request("projectConfig.clearExtensionOverride", {
						projectId: activeProject.id,
						extensionId: extId,
					});
				} else {
					await rpc.request("projectConfig.setExtensionOverride", {
						projectId: activeProject.id,
						extensionId: extId,
						enabled: mode === "on",
					});
				}
				await refreshState();
			} catch (err) {
				setError(err instanceof Error ? err.message : String(err));
			} finally {
				setBusyId(null);
			}
		},
		[rpc, activeProject, refreshState],
	);

	const handleDisableInProject = useCallback(
		(extId: string) => {
			void setOverride(extId, "off");
		},
		[setOverride],
	);

	const handleChangeMode = useCallback(
		(extId: string, mode: OverrideMode) => {
			void setOverride(extId, mode);
		},
		[setOverride],
	);

	const saveBudgets = useCallback(async () => {
		if (!rpc || !activeProject) return;
		setError(null);
		const rulesMaxTokens = Math.max(0, Number.parseInt(rulesLimitInput, 10) || 20_000);
		const extensionsMaxTokens = Math.max(0, Number.parseInt(extLimitInput, 10) || 20_000);
		try {
			await rpc.request("projectConfig.setTokenBudgets", {
				projectId: activeProject.id,
				tokenBudgets: { rulesMaxTokens, extensionsMaxTokens },
				autoDegradeOverBudget: autoDegrade,
			});
			setSavedNote(true);
			window.setTimeout(() => setSavedNote(false), 1600);
			await refreshState();
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		}
	}, [rpc, activeProject, rulesLimitInput, extLimitInput, autoDegrade, refreshState]);

	const handleRemoveProject = useCallback(async () => {
		if (!rpc || !activeProject) return;
		const ok = await confirm(tr("deleteConfirm", { name: activeProject.name }), tr("deleteProject"));
		if (!ok) return;
		await deleteProject(rpc, activeProject.id);
		await refreshProjects();
	}, [rpc, activeProject, confirm, tr, refreshProjects]);

	// Partition budget items once per report instead of 3 filter passes per render.
	const budgetGroups = useMemo(() => {
		const rule: ProjectTokenBudgetItem[] = [];
		const skill: ProjectTokenBudgetItem[] = [];
		const mcp: ProjectTokenBudgetItem[] = [];
		for (const item of budget?.items ?? []) {
			if (item.kind === "rule") rule.push(item);
			else if (item.kind === "skill") skill.push(item);
			else if (item.kind === "mcp") mcp.push(item);
		}
		return { rule, skill, mcp };
	}, [budget]);

	const rulesSegments = useMemo(
		() =>
			budget
				? [
						{
							key: "rule",
							label: tr("rulesLibrary"),
							value: budget.rules.usedTokens,
							formattedValue: tr("tokUnit", { n: budget.rules.usedTokens.toLocaleString() }),
							tone: budget.rules.overBudget ? ("hot" as const) : ("input" as const),
						},
					]
				: [],
		[budget, tr],
	);

	const extSegments = useMemo(
		() =>
			budget
				? [
						{
							key: "skill",
							label: tr("skillsLibrary"),
							value: budget.skills.usedTokens,
							formattedValue: tr("tokUnit", { n: budget.skills.usedTokens.toLocaleString() }),
							tone: "success" as const,
						},
						{
							key: "mcp",
							label: tr("mcpTools"),
							value: budget.mcp.usedTokens,
							formattedValue: tr("tokUnit", { n: budget.mcp.usedTokens.toLocaleString() }),
							tone: "warn" as const,
						},
					]
				: [],
		[budget, tr],
	);

	const totalOverridden = useMemo(
		() => extensions.filter(ext => ext.projectOverride === true || ext.projectOverride === false).length,
		[extensions],
	);

	const isFiltering = extQuery.trim().length > 0 || extFilter !== "all";
	const groupedExtensions = useMemo(() => {
		const q = extQuery.trim().toLowerCase();
		const buckets = new Map<ManagedExtensionKind, ExtensionManifestEntry[]>();
		for (const kind of GROUP_ORDER) buckets.set(kind, []);
		for (const ext of extensions) {
			if (extFilter === "overridden" && ext.projectOverride !== true && ext.projectOverride !== false) continue;
			if (
				extFilter === "limited" &&
				ext.budgetStatus !== "excluded" &&
				ext.budgetStatus !== "demoted_pointer" &&
				!(ext.excludedToolCount && ext.excludedToolCount > 0)
			) {
				continue;
			}
			if (q) {
				const plugin = pluginShortName(ext.parentPluginId)?.toLowerCase() ?? "";
				const hit =
					ext.displayName.toLowerCase().includes(q) ||
					ext.name.toLowerCase().includes(q) ||
					(ext.description?.toLowerCase().includes(q) ?? false) ||
					plugin.includes(q);
				if (!hit) continue;
			}
			const list = buckets.get(ext.kind);
			if (list) list.push(ext);
		}
		return GROUP_ORDER.map(kind => {
			const items = buckets.get(kind) ?? [];
			let overridden = 0;
			let demoted = 0;
			let excluded = 0;
			for (const item of items) {
				if (item.projectOverride === true || item.projectOverride === false) overridden++;
				if (item.budgetStatus === "demoted_pointer") demoted++;
				else if (item.budgetStatus === "excluded" || (item.excludedToolCount ?? 0) > 0) excluded++;
			}
			return { kind, items, overridden, demoted, excluded };
		}).filter(g => g.items.length > 0);
	}, [extensions, extQuery, extFilter]);

	if (!activeProject) {
		return (
			<div className="space-y-4">
				<h2 className="text-xl font-semibold text-[var(--fg)]">{tr("title")}</h2>
				<p className="text-sm text-[var(--fg-muted)]">{tr("noProjects")}</p>
			</div>
		);
	}

	const roots = [activeProject.root, ...activeProject.additionalDirs];
	const budgetRows: ReadonlyArray<{
		kind: BudgetKind;
		label: string;
		used: number;
		percent: number;
		warning: string | null;
		items: ProjectTokenBudgetItem[];
	}> = budget
		? [
				{
					kind: "rule",
					label: tr("rulesLibrary"),
					used: budget.rules.usedTokens,
					percent: budget.rules.percent,
					warning: budget.rules.demotedCount > 0 ? tr("demotedCount", { n: budget.rules.demotedCount }) : null,
					items: budgetGroups.rule,
				},
				{
					kind: "skill",
					label: tr("skillsLibrary"),
					used: budget.skills.usedTokens,
					percent: budget.skills.percentOfCombined,
					warning:
						budget.skills.excludedCount > 0 ? tr("excludedCount", { n: budget.skills.excludedCount }) : null,
					items: budgetGroups.skill,
				},
				{
					kind: "mcp",
					label: tr("mcpTools"),
					used: budget.mcp.usedTokens,
					percent: budget.mcp.percentOfCombined,
					warning: budget.mcp.excludedToolCount
						? tr("toolsExcludedCount", { n: budget.mcp.excludedToolCount })
						: budget.mcp.excludedCount > 0
							? tr("excludedCount", { n: budget.mcp.excludedCount })
							: null,
					items: budgetGroups.mcp,
				},
			]
		: [];

	return (
		<div className="gui-proj-page space-y-5">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div>
					<div className="flex flex-wrap items-center gap-2">
						<h2 className="text-xl font-semibold text-[var(--fg)]">{activeProject.name}</h2>
						{activeProject.gitRemote && (
							<button
								type="button"
								className="inline-flex items-center gap-1 border border-[var(--border)] bg-[color-mix(in_oklab,var(--fg)_6%,transparent)] px-2 py-0.5 text-xs text-[var(--fg-muted)] transition-colors hover:border-[var(--accent)] hover:text-[var(--fg)]"
								style={{ borderRadius: "var(--radius-full, var(--radius-md))" }}
								title={tr("openPrBoard")}
								onClick={() => dispatchDeepLink("app://view/pr")}
							>
								<Icon name="github" className="h-3 w-3" />
								<span>{activeProject.gitRemote}</span>
							</button>
						)}
					</div>
					<p className="mt-0.5 text-sm text-[var(--fg-muted)]">{tr("subtitle")}</p>
				</div>
				{projects.length > 1 && (
					<div className="min-w-[200px]">
						<GuiSelect
							value={activeProject.id}
							onChange={value => setSelectedProjectId(value)}
							options={projects.map(p => ({ value: p.id, label: p.name }))}
						/>
					</div>
				)}
			</div>

			{error && (
				<div
					className="border border-[color-mix(in_oklab,var(--danger,#dc2626)_45%,var(--border))] bg-[color-mix(in_oklab,var(--danger,#dc2626)_8%,transparent)] px-3 py-2 text-xs text-[var(--danger,#dc2626)]"
					style={{ borderRadius: "var(--radius-md)" }}
				>
					{error}
				</div>
			)}

			<InspectorCard icon={<Icon name="folder" className="h-3.5 w-3.5" />} title={tr("folders")}>
				<DirectoryListEditor
					primary={activeProject.root}
					directories={activeProject.additionalDirs}
					onPick={async () => pickDirectory()}
					onChange={next => {
						if (!rpc) return;
						void updateProject(rpc, activeProject.id, { additionalDirs: next }).then(async () => {
							await refreshProjects();
							await refreshState();
						});
					}}
					onSetPrimary={directory => {
						if (!rpc) return;
						void setProjectPrimary(rpc, activeProject.id, directory).then(async () => {
							await refreshProjects();
							await refreshState();
						});
					}}
				/>
			</InspectorCard>

			<GithubRunnerCard
				rpc={rpc}
				projectRoot={activeProject.root}
				gitRemote={activeProject.gitRemote}
				tr={(key, vars) => tr(key as CopyKey, vars)}
			/>

			<InspectorCard
				variant="hero"
				tone={budget?.overBudget ? "hot" : "neutral"}
				icon={<Icon name="donut-chart" className="h-3.5 w-3.5" />}
				title={tr("budgetTitle")}
				meta={
					<GuiSelect
						value={workspaceFilter}
						onChange={value => setWorkspaceFilter(value)}
						options={[
							{ value: "__all__", label: tr("allWorkspaces") },
							...roots.map(r => ({ value: r, label: r.split(/[\\/]/).at(-1) || r })),
						]}
					/>
				}
			>
				<div className="space-y-3">
					<p className="text-xs text-[var(--fg-muted)]">{tr("budgetHint")}</p>
					{budget?.overBudget && (
						<div
							className="flex items-center gap-2 border border-[color-mix(in_oklab,var(--warn,#d97706)_45%,var(--border))] bg-[color-mix(in_oklab,var(--warn,#d97706)_10%,transparent)] px-3 py-2 text-xs text-[var(--fg)]"
							style={{ borderRadius: "var(--radius-md)" }}
						>
							<AlertTriangle size={13.5} className="shrink-0 text-[var(--warn,#d97706)]" aria-hidden="true" />
							<span>{tr("budgetOver")}</span>
						</div>
					)}
					{budget && (
						<>
							<div className="gui-proj-meters">
								<div className="gui-proj-meter-row">
									<div className="gui-proj-meter-head">
										<span className="gui-proj-meter-label">{tr("rulesLibrary")}</span>
										<span
											className={`gui-proj-meter-usage${budget.rules.overBudget ? " gui-proj-meter-usage--over" : ""}`}
										>
											{tr("tokenUsage", {
												used: budget.rules.usedTokens.toLocaleString(),
												limit: budget.rules.limitTokens.toLocaleString(),
												percent: budget.rules.percent.toFixed(1),
											})}
										</span>
									</div>
									<StackedMeter
										segments={rulesSegments}
										max={budget.rules.limitTokens}
										activeKey={hoveredBudgetKey === "rule" ? "rule" : null}
										onHoverKey={setHoveredBudgetKey}
										ariaLabel={tr("rulesLibrary")}
									/>
								</div>

								<div className="gui-proj-meter-row">
									<div className="gui-proj-meter-head">
										<span className="gui-proj-meter-label">{tr("otherExtensions")}</span>
										<span
											className={`gui-proj-meter-usage${budget.extensions.overBudget ? " gui-proj-meter-usage--over" : ""}`}
										>
											{tr("tokenUsage", {
												used: budget.extensions.usedTokens.toLocaleString(),
												limit: budget.extensions.limitTokens.toLocaleString(),
												percent: budget.extensions.percent.toFixed(1),
											})}
										</span>
									</div>
									<StackedMeter
										segments={extSegments}
										max={budget.extensions.limitTokens}
										activeKey={
											hoveredBudgetKey === "skill" || hoveredBudgetKey === "mcp" ? hoveredBudgetKey : null
										}
										onHoverKey={setHoveredBudgetKey}
										ariaLabel={tr("otherExtensions")}
									/>
								</div>
							</div>

							<div className="gui-proj-breakdown">
								{budgetRows.map(row => {
									const isOpen = openBudgetKinds[row.kind] === true;
									const dimmed = hoveredBudgetKey !== null && hoveredBudgetKey !== row.kind;
									return (
										<Disclosure
											key={row.kind}
											lazy
											open={isOpen}
											onOpenChange={next => setOpenBudgetKinds(prev => ({ ...prev, [row.kind]: next }))}
											summaryClassName="w-full"
											summary={
												<div
													className="gui-proj-cat-summary"
													data-dimmed={dimmed ? "true" : undefined}
													onMouseEnter={() => setHoveredBudgetKey(row.kind)}
													onMouseLeave={() => setHoveredBudgetKey(null)}
												>
													<span className="gui-proj-cat-left">
														<span className="gui-proj-dot" data-kind={row.kind} aria-hidden="true" />
														<span className="gui-proj-cat-name">{row.label}</span>
														<span className="gui-proj-cat-tok">
															({tr("tokUnit", { n: row.used.toLocaleString() })})
														</span>
														<span className="gui-proj-cat-pct">{row.percent.toFixed(1)}%</span>
														{row.warning && (
															<span className="gui-proj-pill gui-proj-pill--warn">
																<AlertTriangle size={10} aria-hidden="true" />
																{row.warning}
															</span>
														)}
													</span>
													<span className="gui-proj-cat-toggle">
														<span>
															{isOpen
																? tr("hideBreakdown")
																: tr("showBreakdown", { n: row.items.length })}
														</span>
														<ChevronDown className="gui-proj-chevron" aria-hidden="true" />
													</span>
												</div>
											}
										>
											<div className="gui-proj-detail-list">
												{row.items.map(item => (
													<BudgetDetailRow
														key={item.id}
														item={item}
														busy={busyId === item.id}
														onDisable={handleDisableInProject}
														tr={tr}
													/>
												))}
											</div>
										</Disclosure>
									);
								})}
							</div>

							<div className="gui-proj-budget-foot">
								<Disclosure
									lazy
									summaryClassName="gui-proj-adv-trigger"
									summary={
										<>
											<span>{tr("budgetAdvanced")}</span>
											<ChevronDown className="gui-proj-chevron" aria-hidden="true" />
										</>
									}
								>
									<div className="mt-2 grid gap-3 sm:grid-cols-2">
										<label className="space-y-1 text-xs">
											<span className="text-[var(--fg-muted)]">{tr("rulesLimit")}</span>
											<input
												type="number"
												min={0}
												value={rulesLimitInput}
												onChange={e => setRulesLimitInput(e.target.value)}
												className="w-full border border-[var(--border)] bg-transparent px-2.5 py-1.5 text-xs text-[var(--fg)]"
												style={{ borderRadius: "var(--radius-md)" }}
											/>
										</label>
										<label className="space-y-1 text-xs">
											<span className="text-[var(--fg-muted)]">{tr("extensionsLimit")}</span>
											<input
												type="number"
												min={0}
												value={extLimitInput}
												onChange={e => setExtLimitInput(e.target.value)}
												className="w-full border border-[var(--border)] bg-transparent px-2.5 py-1.5 text-xs text-[var(--fg)]"
												style={{ borderRadius: "var(--radius-md)" }}
											/>
										</label>
										<label className="flex items-center gap-2 text-xs text-[var(--fg)] sm:col-span-2">
											<input
												type="checkbox"
												checked={autoDegrade}
												onChange={e => setAutoDegrade(e.target.checked)}
											/>
											<span>{tr("autoDegrade")}</span>
										</label>
										<div className="flex items-center gap-2 sm:col-span-2">
											<button
												type="button"
												onClick={() => void saveBudgets()}
												className="border border-[var(--accent)] bg-[color-mix(in_oklab,var(--accent)_14%,transparent)] px-3 py-1.5 text-xs font-medium text-[var(--accent)]"
												style={{ borderRadius: "var(--radius-md)" }}
											>
												{savedNote ? tr("saved") : tr("saveBudgets")}
											</button>
										</div>
									</div>
								</Disclosure>
							</div>
						</>
					)}
				</div>
			</InspectorCard>

			<InspectorCard
				icon={<Icon name="sparkling" className="h-3.5 w-3.5" />}
				title={tr("extensionsTitle")}
				meta={
					<div className="flex items-center gap-1.5">
						{totalOverridden > 0 && (
							<span className="gui-proj-pill gui-proj-pill--plugin">
								{tr("overriddenCount", { n: totalOverridden })}
							</span>
						)}
						<span className="gui-proj-pill gui-proj-pill--count">{extensions.length}</span>
					</div>
				}
			>
				<div className="space-y-3">
					<div className="gui-proj-toolbar">
						<SearchField
							size="compact"
							className="gui-proj-search"
							value={extQuery}
							onChange={setExtQuery}
							placeholder={tr("searchExtensions")}
							ariaLabel={tr("searchExtensions")}
							trailing={
								extQuery ? (
									<button
										type="button"
										className="gui-proj-icon-btn"
										aria-label={tr("clearSearch")}
										onClick={() => setExtQuery("")}
									>
										<X size={12.5} aria-hidden="true" />
									</button>
								) : null
							}
						/>
						<div className="gui-proj-filters" role="group" aria-label={tr("extensionsTitle")}>
							{(["all", "overridden", "limited"] as const).map(filter => (
								<button
									key={filter}
									type="button"
									className="gui-proj-filter-btn"
									data-active={extFilter === filter ? "true" : undefined}
									onClick={() => setExtFilter(filter)}
								>
									{filter === "all"
										? tr("filterAll")
										: filter === "overridden"
											? tr("filterOverridden")
											: tr("filterLimited")}
								</button>
							))}
						</div>
					</div>

					{groupedExtensions.length === 0 ? (
						<div className="flex items-center justify-between py-3 text-xs text-[var(--fg-muted)]">
							<span>{tr("noMatchingExtensions")}</span>
							{isFiltering && (
								<button
									type="button"
									className="gui-proj-mini-btn"
									onClick={() => {
										setExtQuery("");
										setExtFilter("all");
									}}
								>
									{tr("clearSearch")}
								</button>
							)}
						</div>
					) : (
						<div className="gui-proj-groups">
							{groupedExtensions.map(group => {
								const defaultOpen = isFiltering || group.items.length <= AUTO_EXPAND_THRESHOLD;
								const isOpen = isFiltering ? true : (groupOpenOverrides[group.kind] ?? defaultOpen);
								return (
									<Disclosure
										key={group.kind}
										lazy
										open={isOpen}
										onOpenChange={next => setGroupOpenOverrides(prev => ({ ...prev, [group.kind]: next }))}
										summaryClassName="w-full"
										summary={
											<div className="gui-proj-group-head">
												<span className="gui-proj-group-left">
													<span className="gui-proj-dot" data-kind={group.kind} aria-hidden="true" />
													<span className="gui-proj-group-title">{groupLabel(group.kind, tr)}</span>
													<span className="gui-proj-pill gui-proj-pill--count">{group.items.length}</span>
													{group.overridden > 0 && (
														<span className="gui-proj-pill gui-proj-pill--plugin">
															{tr("overriddenCount", { n: group.overridden })}
														</span>
													)}
													{group.demoted > 0 && (
														<span className="gui-proj-pill gui-proj-pill--warn">
															<AlertTriangle size={10} aria-hidden="true" />
															{tr("demotedCount", { n: group.demoted })}
														</span>
													)}
													{group.excluded > 0 && (
														<span className="gui-proj-pill gui-proj-pill--warn">
															<AlertTriangle size={10} aria-hidden="true" />
															{tr("excludedCount", { n: group.excluded })}
														</span>
													)}
												</span>
												<ChevronDown className="gui-proj-chevron" aria-hidden="true" />
											</div>
										}
									>
										<div className="gui-proj-ext-list">
											{group.items.map(ext => (
												<ExtensionRow
													key={ext.id}
													ext={ext}
													busy={busyId === ext.id}
													labels={modeLabels}
													onChangeMode={handleChangeMode}
													tr={tr}
												/>
											))}
										</div>
									</Disclosure>
								);
							})}
						</div>
					)}
				</div>
			</InspectorCard>

			<InspectorCard tone="hot" icon={<Icon name="delete-bin" className="h-3.5 w-3.5" />} title={tr("dangerZone")}>
				<div className="flex flex-wrap items-center justify-between gap-3">
					<div>
						<div className="text-sm font-medium text-[var(--fg)]">{tr("deleteProject")}</div>
						<div className="text-xs text-[var(--fg-muted)]">{tr("deleteDesc")}</div>
					</div>
					<button
						type="button"
						onClick={() => void handleRemoveProject()}
						className="shrink-0 whitespace-nowrap border border-[var(--danger,#dc2626)] bg-[color-mix(in_oklab,var(--danger,#dc2626)_14%,transparent)] px-3 py-1.5 text-xs font-medium text-[var(--danger,#dc2626)]"
						style={{ borderRadius: "var(--radius-md)" }}
					>
						{tr("deleteProject")}
					</button>
				</div>
			</InspectorCard>
		</div>
	);
}
