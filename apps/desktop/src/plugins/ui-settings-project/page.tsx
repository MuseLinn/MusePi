import type { RpcClient } from "@musepi/client-core";
import { Segmented, SlidingNumber, useLocale } from "@musepi/client-core";
import { dispatchDeepLink } from "@musepi/client-core/src/lib/deep-link/registry";
import { useConfirm } from "@musepi/client-core/src/lib/prompt-dialog";
import {
	deleteProject,
	listProjects,
	setProjectPrimary,
	updateProject,
} from "@musepi/client-core/src/lib/workspace-projects";
import { GuiSelect, Icon, InspectorCard, LiquidPrismGauge } from "@musepi/client-ui-primitives";
import { Disclosure } from "@musepi/client-ui-primitives/src/client/Disclosure";
import { DirectoryListEditor } from "@musepi/client-ui-settings-form/src/client/DirectoryListEditor";
import type {
	ExtensionManifestEntry,
	ProjectTokenBudgetItem,
	ProjectTokenBudgetReport,
	WorkspaceProject,
} from "@musepi/pi-wire";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { pickDirectory } from "../../lib/electron";
import { GithubRunnerCard } from "./GithubRunnerCard";
import enUS from "./locale/en-US.json";
import zhCN from "./locale/zh-CN.json";

interface SlotProps {
	rpc?: RpcClient | null;
	settingsSection?: {
		rowKey?: string;
		group?: string;
	};
}

type OverrideMode = "inherit" | "on" | "off";

type CopyKey = Exclude<keyof typeof enUS, "meta">;

function useCopy() {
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

function BudgetBar({
	label,
	usageText,
	percent,
	color,
	over,
}: {
	label: string;
	usageText: string;
	percent: number;
	color: string;
	over: boolean;
}): ReactNode {
	const width = Math.min(100, Math.max(0, percent));
	return (
		<div className="space-y-1.5">
			<div className="flex items-center justify-between text-xs">
				<span className="font-medium text-[var(--fg)]">{label}</span>
				<span
					className={`tabular-nums ${over ? "text-[var(--danger,#dc2626)] font-medium" : "text-[var(--fg-muted)]"}`}
				>
					{usageText}
				</span>
			</div>
			<div
				className="h-2 w-full overflow-hidden bg-[color-mix(in_oklab,var(--fg)_10%,transparent)]"
				style={{ borderRadius: "var(--radius-full, var(--radius-md))" }}
			>
				<div
					className="h-full transition-all duration-300"
					style={{
						width: `${width}%`,
						background: over ? "var(--danger, #dc2626)" : color,
						borderRadius: "var(--radius-full, var(--radius-md))",
					}}
				/>
			</div>
		</div>
	);
}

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

	const activeProject = useMemo(
		() => projects.find(p => p.id === selectedProjectId) ?? projects[0] ?? null,
		[projects, selectedProjectId],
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

	if (!activeProject) {
		return (
			<div className="space-y-4">
				<h2 className="text-xl font-semibold text-[var(--fg)]">{tr("title")}</h2>
				<p className="text-sm text-[var(--fg-muted)]">{tr("noProjects")}</p>
			</div>
		);
	}

	const roots = [activeProject.root, ...activeProject.additionalDirs];
	const ruleItems = (budget?.items ?? []).filter(i => i.kind === "rule");
	const skillItems = (budget?.items ?? []).filter(i => i.kind === "skill");
	const mcpItems = (budget?.items ?? []).filter(i => i.kind === "mcp");

	const renderBudgetRows = (rows: ProjectTokenBudgetItem[]): ReactNode => (
		<div className="mt-2 space-y-1.5">
			{rows.map(item => (
				<div
					key={item.id}
					className="flex items-center justify-between gap-2 border border-[var(--border)] px-2.5 py-1.5 text-xs"
					style={{ borderRadius: "var(--radius-md)" }}
				>
					<div className="flex min-w-0 items-center gap-2">
						<span className="truncate font-medium text-[var(--fg)]">{item.displayName}</span>
						<span
							className="shrink-0 bg-[color-mix(in_oklab,var(--fg)_8%,transparent)] px-1.5 py-0.5 text-[10px] text-[var(--fg-muted)]"
							style={{ borderRadius: "var(--radius-sm)" }}
						>
							{item.scope === "builtin"
								? tr("scopeBuiltin")
								: item.effectiveScope === "project"
									? tr("scopeProject")
									: tr("scopeGlobal")}
						</span>
						{item.budgetStatus === "excluded" && (
							<span className="shrink-0 text-[var(--warn,#d97706)]">{tr("excludedCount", { n: 1 })}</span>
						)}
						{item.budgetStatus === "demoted_pointer" && (
							<span className="shrink-0 text-[var(--warn,#d97706)]">{tr("demotedCount", { n: 1 })}</span>
						)}
					</div>
					<div className="flex shrink-0 items-center gap-2">
						<span className="tabular-nums text-[var(--fg-muted)]">
							{tr("tokUnit", { n: item.activeTokens.toLocaleString() })}
						</span>
						{item.budgetStatus !== "disabled" && (
							<button
								type="button"
								className="border border-[var(--border)] px-2 py-0.5 text-[11px] text-[var(--fg-muted)] transition-colors hover:border-[var(--accent)] hover:text-[var(--fg)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] disabled:opacity-50"
								style={{ borderRadius: "var(--radius-sm)" }}
								disabled={busyId === item.id}
								onClick={() => void setOverride(item.id, "off")}
							>
								{busyId === item.id ? tr("ghStatusChecking") : tr("disableHere")}
							</button>
						)}
						<button
							type="button"
							className="text-[11px] text-[var(--accent)] hover:underline"
							onClick={() => dispatchDeepLink(item.deepLink)}
						>
							{tr("openDetail")}
						</button>
					</div>
				</div>
			))}
		</div>
	);

	return (
		<div className="space-y-5">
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
				tone={budget?.overBudget ? "hot" : "ok"}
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
				<div className="space-y-4">
					<p className="text-xs text-[var(--fg-muted)]">{tr("budgetHint")}</p>
					{budget?.overBudget && (
						<div
							className="border border-[color-mix(in_oklab,var(--warn,#d97706)_45%,var(--border))] bg-[color-mix(in_oklab,var(--warn,#d97706)_10%,transparent)] px-3 py-2 text-xs text-[var(--fg)]"
							style={{ borderRadius: "var(--radius-md)" }}
						>
							{tr("budgetOver")}
						</div>
					)}
					{budget && (
						<>
							<div className="flex flex-wrap items-center gap-4">
								<LiquidPrismGauge
									percent={Math.min(100, budget.extensions.percent)}
									threshold={100}
									size={72}
									label={tr("otherExtensions")}
									valueNode={<SlidingNumber value={Math.round(budget.extensions.percent)} />}
									secondaryValue={String(budget.excludedItems.length)}
									secondaryLabel={tr("exclLabel")}
								/>
								<div className="min-w-[220px] flex-1 space-y-3">
									<BudgetBar
										label={tr("rulesLibrary")}
										usageText={tr("tokenUsage", {
											used: budget.rules.usedTokens.toLocaleString(),
											limit: budget.rules.limitTokens.toLocaleString(),
											percent: budget.rules.percent.toFixed(1),
										})}
										percent={budget.rules.percent}
										color="var(--accent, #2563eb)"
										over={budget.rules.overBudget}
									/>
									<BudgetBar
										label={tr("otherExtensions")}
										usageText={tr("tokenUsage", {
											used: budget.extensions.usedTokens.toLocaleString(),
											limit: budget.extensions.limitTokens.toLocaleString(),
											percent: budget.extensions.percent.toFixed(1),
										})}
										percent={budget.extensions.percent}
										color="#16a34a"
										over={budget.extensions.overBudget}
									/>
								</div>
							</div>

							<div className="space-y-2 border-t border-[var(--border)] pt-3">
								<Disclosure
									summary={
										<div className="flex w-full items-center justify-between gap-4 text-xs">
											<span className="truncate">
												{tr("rulesLibrary")} (
												{tr("tokUnit", { n: budget.rules.usedTokens.toLocaleString() })})
												{budget.rules.demotedCount > 0 &&
													` · ${tr("demotedCount", { n: budget.rules.demotedCount })}`}
											</span>
											<span className="shrink-0 whitespace-nowrap text-[var(--accent)]">
												{tr("showBreakdown", { n: ruleItems.length })}
											</span>
										</div>
									}
								>
									{renderBudgetRows(ruleItems)}
								</Disclosure>
								<Disclosure
									summary={
										<div className="flex w-full items-center justify-between gap-4 text-xs">
											<span className="truncate">
												{tr("skillsLibrary")} (
												{tr("tokUnit", { n: budget.skills.usedTokens.toLocaleString() })})
												{budget.skills.excludedCount > 0 &&
													` · ${tr("excludedCount", { n: budget.skills.excludedCount })}`}
											</span>
											<span className="shrink-0 whitespace-nowrap text-[var(--accent)]">
												{tr("showBreakdown", { n: skillItems.length })}
											</span>
										</div>
									}
								>
									{renderBudgetRows(skillItems)}
								</Disclosure>
								<Disclosure
									summary={
										<div className="flex w-full items-center justify-between gap-4 text-xs">
											<span className="truncate">
												{tr("mcpTools")} ({tr("tokUnit", { n: budget.mcp.usedTokens.toLocaleString() })})
												{budget.mcp.excludedCount > 0 &&
													` · ${tr("excludedCount", { n: budget.mcp.excludedCount })}`}
											</span>
											<span className="shrink-0 whitespace-nowrap text-[var(--accent)]">
												{tr("showBreakdown", { n: mcpItems.length })}
											</span>
										</div>
									}
								>
									{renderBudgetRows(mcpItems)}
								</Disclosure>
							</div>

							<Disclosure
								summary={
									<span className="text-xs font-medium text-[var(--fg-muted)]">{tr("budgetAdvanced")}</span>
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
						</>
					)}
				</div>
			</InspectorCard>

			<InspectorCard icon={<Icon name="sparkling" className="h-3.5 w-3.5" />} title={tr("extensionsTitle")}>
				<div className="space-y-2">
					{extensions.map(ext => {
						const mode: OverrideMode =
							ext.projectOverride === true ? "on" : ext.projectOverride === false ? "off" : "inherit";
						return (
							<div
								key={ext.id}
								className="flex flex-wrap items-center justify-between gap-3 border border-[var(--border)] px-3 py-2"
								style={{ borderRadius: "var(--radius-md)" }}
							>
								<div className="min-w-0 flex-1">
									<div className="flex flex-wrap items-center gap-2">
										<span className="truncate text-sm font-medium text-[var(--fg)]">{ext.displayName}</span>
										<span
											className="bg-[color-mix(in_oklab,var(--fg)_8%,transparent)] px-1.5 py-0.5 text-[10px] text-[var(--fg-muted)]"
											style={{ borderRadius: "var(--radius-sm)" }}
										>
											{ext.sourceScope === "builtin"
												? tr("scopeBuiltin")
												: ext.effectiveScope === "project"
													? tr("scopeProject")
													: tr("scopeGlobal")}
										</span>
										{ext.readonly && (
											<span className="text-[10px] text-[var(--fg-faint)]">{tr("readonlyBadge")}</span>
										)}
										{ext.disabledReason === "parent-disabled" && (
											<span className="text-[10px] text-[var(--warn,#d97706)]">{tr("parentDisabled")}</span>
										)}
									</div>
									{ext.description && (
										<p className="mt-0.5 truncate text-xs text-[var(--fg-muted)]">{ext.description}</p>
									)}
								</div>
								<div className="flex shrink-0 items-center gap-3">
									{!ext.readonly && (
										<div className="shrink-0">
											<Segmented<OverrideMode>
												value={mode}
												onChange={next => void setOverride(ext.id, next)}
												options={[
													{ value: "inherit", label: tr("modeInherit") },
													{ value: "on", label: tr("modeEnable") },
													{ value: "off", label: tr("modeDisable") },
												]}
											/>
										</div>
									)}
									<button
										type="button"
										className="shrink-0 whitespace-nowrap text-xs text-[var(--accent)] hover:underline"
										onClick={() => dispatchDeepLink(ext.deepLink)}
									>
										{tr("openDetail")}
									</button>
								</div>
							</div>
						);
					})}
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
