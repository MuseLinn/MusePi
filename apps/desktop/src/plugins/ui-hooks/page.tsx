import type { RpcClient } from "@musepi/client-core";
import { getLocaleSnapshot, Segmented, t } from "@musepi/client-core";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { tapFeedback } from "@musepi/client-core/src/lib/haptic";
import type { ExtensionItem } from "@musepi/client-core/src/lib/slot-registry";
import { Button, Card, DialogFrame, Disclosure, GuiSelect, Icon, SearchField } from "@musepi/client-ui-primitives";
import { Switch } from "@musepi/client-ui-settings-form";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { copyToClipboard, openPathInFileManager } from "../../lib/electron";
import { useExtensionRegistry } from "../../lib/slot-host";
import "./page.css";

interface SlotProps {
	rpc?: RpcClient | null;
	cwd?: string;
}

interface CommandHookConfigSummary {
	dialect: "claude-code" | "codex";
	level: "user" | "project";
	path: string;
	events: Array<{ event: string; matcherCount: number; commandCount: number }>;
	totalCommands: number;
	error?: string;
}

interface HooksInfoResponse {
	userHooksDir: string;
	userHooksDirExists: boolean;
	projectHooksDir: string | null;
	projectHooksDirExists: boolean;
	commandHookConfigs: CommandHookConfigSummary[];
}

interface HookTemplate {
	id: string;
	phase: "pre" | "post";
	tool: string;
	ext: "sh" | "py";
	titleZh: string;
	titleEn: string;
	content: string;
}

const HOOK_TEMPLATES: readonly HookTemplate[] = [
	{
		id: "guard-dangerous-bash",
		phase: "pre",
		tool: "bash",
		ext: "sh",
		titleZh: "危险命令拦截",
		titleEn: "Guard shell commands",
		content: `#!/usr/bin/env bash
# PreToolUse hook for bash — exit 2 blocks the tool call and returns stderr to the model.
set -euo pipefail
payload="$(cat)"
if echo "$payload" | grep -Eq '(rm[[:space:]]+-rf[[:space:]]+/|git[[:space:]]+push[[:space:]]+--force)'; then
  echo "Blocked potentially destructive shell command." >&2
  exit 2
fi
`,
	},
	{
		id: "post-edit-lint",
		phase: "post",
		tool: "edit",
		ext: "sh",
		titleZh: "编辑后检查",
		titleEn: "Post-edit check",
		content: `#!/usr/bin/env bash
# PostToolUse hook for edit — inspect or format changed files after editing.
set -euo pipefail
payload="$(cat)"
echo "[hook:post-edit] edit completed" >&2
`,
	},
	{
		id: "audit-all-tools",
		phase: "post",
		tool: "all",
		ext: "sh",
		titleZh: "工具审计日志",
		titleEn: "Tool audit log",
		content: `#!/usr/bin/env bash
# PostToolUse wildcard hook (all.sh) — logs tool completions to ~/.musepi/hook-audit.log.
set -euo pipefail
log_file="\${HOME}/.musepi/hook-audit.log"
printf '%s tool_completed\\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$log_file"
`,
	},
];

const COMMON_TOOL_OPTIONS = ["bash", "edit", "write", "read", "all", "__custom__"] as const;

function isZhLocale(): boolean {
	return getLocaleSnapshot().toLowerCase().startsWith("zh");
}

function bi(zh: string, en: string): string {
	return isZhLocale() ? zh : en;
}

function openSection(section: string): void {
	window.dispatchEvent(new CustomEvent("musepi-gui-open-settings-section", { detail: section }));
}

function parseHookMeta(item: ExtensionItem): { phase: "pre" | "post" | "other"; tool: string } {
	const trigger = item.trigger ?? "";
	const colon = trigger.indexOf(":");
	if (colon > 0) {
		const rawPhase = trigger.slice(0, colon);
		const tool = trigger.slice(colon + 1) || "*";
		if (rawPhase === "pre" || rawPhase === "post") {
			return { phase: rawPhase, tool };
		}
	}
	return { phase: "other", tool: item.name };
}

function formatToolLabel(tool: string): string {
	if (tool === "*" || tool === "all") return bi("所有工具", "All tools");
	return tool;
}

function dirnameOf(filePath: string): string {
	const idx = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
	return idx > 0 ? filePath.slice(0, idx) : filePath;
}

/** Shorten home directory prefix for calmer visual scanning; full path stays in `title`. */
function compactPath(filePath: string): string {
	return filePath.replace(/^(?:[A-Za-z]:\\Users\\[^\\]+|\/Users\/[^/]+|\/home\/[^/]+)/, "~").replace(/\\/g, "/");
}

function isManagedMusepiHook(item: ExtensionItem, info: HooksInfoResponse | null): boolean {
	if (!info) return false;
	const normalize = (p: string): string => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
	const parent = normalize(dirnameOf(item.path));
	const roots = [info.userHooksDir, info.projectHooksDir].filter((d): d is string => Boolean(d));
	return roots.some(root => {
		const r = normalize(root);
		return parent === `${r}/pre` || parent === `${r}/post`;
	});
}

/**
 * Settings → 智能体 → 钩子:
 * Built entirely on `@musepi/client-ui-primitives` (`Button`, `Card`,
 * `DialogFrame`, `Disclosure`, `GuiSelect`, `SearchField`, `Icon`).
 */
export default function HooksSettingsPage({ rpc, cwd }: SlotProps): ReactNode {
	const data = useExtensionRegistry(rpc ?? null);
	const hooks = useMemo(() => (data?.extensions ?? []).filter(e => e.kind === "hook"), [data]);

	const [info, setInfo] = useState<HooksInfoResponse | null>(null);
	const [query, setQuery] = useState("");
	const [phaseFilter, setPhaseFilter] = useState<"all" | "pre" | "post">("all");
	const [codeById, setCodeById] = useState<Record<string, { loading?: boolean; content?: string; error?: string }>>(
		{},
	);
	const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
	const [busyId, setBusyId] = useState<string | null>(null);

	// New hook dialog state
	const [createOpen, setCreateOpen] = useState(false);
	const [draftScope, setDraftScope] = useState<"user" | "project">("user");
	const [draftPhase, setDraftPhase] = useState<"pre" | "post">("pre");
	const [draftToolPreset, setDraftToolPreset] = useState<string>("bash");
	const [draftCustomTool, setDraftCustomTool] = useState("");
	const [draftExt, setDraftExt] = useState<"sh" | "py">("sh");
	const [draftContent, setDraftContent] = useState(HOOK_TEMPLATES[0].content);
	const [createError, setCreateError] = useState<string | null>(null);
	const [creating, setCreating] = useState(false);

	const refreshInfo = useCallback(async (): Promise<void> => {
		if (!rpc) return;
		try {
			const res = await rpc.request<HooksInfoResponse>("hooks.info", cwd ? { cwd } : {});
			setInfo(res);
		} catch {
			// Older daemon without hooks.info: degrade gracefully.
		}
	}, [rpc, cwd]);

	useEffect(() => {
		void refreshInfo();
	}, [refreshInfo, hooks.length]);

	const toggleHook = useCallback(
		(item: ExtensionItem, next: boolean): void => {
			if (!rpc) return;
			void rpc.request("extensions.setEnabled", { id: item.id, enabled: next }).catch(err => {
				pushActionToast({
					kind: "error",
					message: err instanceof Error ? err.message : String(err),
				});
			});
		},
		[rpc],
	);

	const openHooksDir = useCallback(
		async (scope: "user" | "project"): Promise<void> => {
			if (!rpc) return;
			try {
				const res = await rpc.request<{ path: string }>("hooks.ensureDir", {
					scope,
					...(cwd ? { cwd } : {}),
				});
				await openPathInFileManager(res.path);
				void refreshInfo();
			} catch (err) {
				pushActionToast({
					kind: "error",
					message: err instanceof Error ? err.message : bi("无法打开钩子目录", "Unable to open hooks directory"),
				});
			}
		},
		[rpc, cwd, refreshInfo],
	);

	const loadScriptSource = useCallback(
		async (item: ExtensionItem): Promise<void> => {
			if (!rpc) return;
			setCodeById(prev => ({ ...prev, [item.id]: { loading: true } }));
			try {
				const res = await rpc.request<{ content: string }>("hooks.read", { id: item.id });
				setCodeById(prev => ({ ...prev, [item.id]: { content: res.content } }));
			} catch (err) {
				setCodeById(prev => ({
					...prev,
					[item.id]: { error: err instanceof Error ? err.message : String(err) },
				}));
			}
		},
		[rpc],
	);

	const deleteHook = useCallback(
		async (item: ExtensionItem): Promise<void> => {
			if (!rpc) return;
			setBusyId(item.id);
			try {
				await rpc.request("hooks.delete", { id: item.id, ...(cwd ? { cwd } : {}) });
				setConfirmDeleteId(null);
				pushActionToast({
					kind: "success",
					message: bi(`已删除钩子 ${item.name}`, `Deleted hook ${item.name}`),
				});
				void refreshInfo();
			} catch (err) {
				pushActionToast({
					kind: "error",
					message: err instanceof Error ? err.message : String(err),
				});
			} finally {
				setBusyId(null);
			}
		},
		[rpc, cwd, refreshInfo],
	);

	const openCreateWithTemplate = useCallback((tpl?: HookTemplate): void => {
		const chosen = tpl ?? HOOK_TEMPLATES[0];
		setDraftScope("user");
		setDraftPhase(chosen.phase);
		setDraftToolPreset((COMMON_TOOL_OPTIONS as readonly string[]).includes(chosen.tool) ? chosen.tool : "__custom__");
		setDraftCustomTool((COMMON_TOOL_OPTIONS as readonly string[]).includes(chosen.tool) ? "" : chosen.tool);
		setDraftExt(chosen.ext);
		setDraftContent(chosen.content);
		setCreateError(null);
		setCreateOpen(true);
	}, []);

	const effectiveTool = draftToolPreset === "__custom__" ? draftCustomTool.trim() : draftToolPreset;
	const targetRoot = draftScope === "project" && info?.projectHooksDir ? info.projectHooksDir : info?.userHooksDir;
	const previewPath = compactPath(
		targetRoot
			? `${targetRoot.replace(/[\\/]+$/, "")}/${draftPhase}/${effectiveTool || "<tool>"}.${draftExt}`
			: `${draftScope === "project" ? ".musepi/hooks" : "~/.musepi/agent/hooks"}/${draftPhase}/${effectiveTool || "<tool>"}.${draftExt}`,
	);

	const submitCreate = useCallback(async (): Promise<void> => {
		if (!rpc) return;
		if (!effectiveTool) {
			setCreateError(
				bi("请填写目标工具名称（例如 bash、edit 或 all）", "Enter a target tool name (e.g. bash, edit, or all)."),
			);
			return;
		}
		setCreating(true);
		setCreateError(null);
		try {
			await rpc.request("hooks.create", {
				scope: draftScope,
				phase: draftPhase,
				tool: effectiveTool,
				ext: draftExt,
				content: draftContent,
				...(cwd ? { cwd } : {}),
			});
			setCreateOpen(false);
			pushActionToast({
				kind: "success",
				message: bi(
					`已创建钩子 ${draftPhase}/${effectiveTool}.${draftExt}`,
					`Created hook ${draftPhase}/${effectiveTool}.${draftExt}`,
				),
			});
			void refreshInfo();
		} catch (err) {
			setCreateError(err instanceof Error ? err.message : String(err));
		} finally {
			setCreating(false);
		}
	}, [rpc, effectiveTool, draftScope, draftPhase, draftExt, draftContent, cwd, refreshInfo]);

	const filteredHooks = useMemo(() => {
		const q = query.trim().toLowerCase();
		return hooks.filter(h => {
			const meta = parseHookMeta(h);
			if (phaseFilter !== "all" && meta.phase !== phaseFilter) return false;
			if (!q) return true;
			const haystack =
				`${h.displayName} ${h.name} ${meta.tool} ${meta.phase} ${h.path} ${h.source.providerName}`.toLowerCase();
			return haystack.includes(q);
		});
	}, [hooks, phaseFilter, query]);

	const copyPath = useCallback((target: string): void => {
		void copyToClipboard(target).then(ok => {
			if (ok) {
				pushActionToast({
					kind: "success",
					message: bi("路径已复制", "Path copied"),
				});
			}
		});
	}, []);

	const commandConfigs = info?.commandHookConfigs ?? [];

	return (
		<div className="gui-hooks-page">
			{/* Top lead + unified Button primitives */}
			<div className="gui-hooks-hero">
				<div className="gui-hooks-hero-copy">
					<p className="gui-settings-page-desc">
						{t("settings.hooksDescription") ||
							bi(
								"在工具执行前拦截校验，或在执行后触发检查与记录。",
								"Guard tool calls before execution or run checks afterward.",
							)}
					</p>
				</div>
				<div className="gui-hooks-hero-actions">
					<Button
						variant="secondary"
						size="sm"
						leadingIcon="folder"
						onClick={() => void openHooksDir("user")}
						disabled={!rpc}
					>
						{bi("打开目录", "Open folder")}
					</Button>
					<Button
						variant="primary"
						size="sm"
						leadingIcon="add"
						onClick={() => openCreateWithTemplate()}
						disabled={!rpc}
					>
						{bi("新建钩子", "New hook")}
					</Button>
				</div>
			</div>

			{/* Section 1: Script hooks */}
			<section className="gui-settings-section">
				<div className="gui-hooks-section-head">
					<h3 className="gui-settings-section-title">
						{bi("脚本钩子", "Script Hooks")}
						{hooks.length > 0 && <span className="gui-hooks-section-count">{hooks.length}</span>}
					</h3>
				</div>

				{hooks.length === 0 ? (
					<Card padding="lg" className="gui-hooks-empty-body">
						<div className="gui-hooks-empty-row">
							<span className="gui-hooks-tile gui-hooks-tile--post">
								<Icon name="node-tree" />
							</span>
							<div>
								<h4 className="gui-hooks-empty-title">{bi("暂无脚本钩子", "No script hooks yet")}</h4>
								<p className="gui-hooks-empty-desc">
									{bi(
										"从下方模板一键创建，或将脚本放入 ~/.musepi/agent/hooks/{pre,post}/ 目录。",
										"Start from a template below or drop scripts into ~/.musepi/agent/hooks/{pre,post}/.",
									)}
								</p>
							</div>
						</div>

						<div className="gui-hooks-quick-chips">
							{HOOK_TEMPLATES.map(tpl => (
								<Button
									key={tpl.id}
									variant="secondary"
									size="sm"
									leadingIcon="add"
									onClick={() => openCreateWithTemplate(tpl)}
									disabled={!rpc}
								>
									{bi(tpl.titleZh, tpl.titleEn)} ·{" "}
									{tpl.phase === "pre" ? bi("Pre", "Pre") : bi("Post", "Post")}
								</Button>
							))}
						</div>
					</Card>
				) : (
					<>
						{hooks.length >= 4 && (
							<div className="gui-hooks-toolbar">
								<SearchField
									size="compact"
									className="gui-hooks-toolbar-search"
									value={query}
									onChange={setQuery}
									placeholder={bi("筛选钩子…", "Filter hooks…")}
								/>
								<Segmented
									value={phaseFilter}
									onChange={v => setPhaseFilter(v as "all" | "pre" | "post")}
									options={[
										{ value: "all", label: bi("全部", "All") },
										{ value: "pre", label: bi("Pre", "Pre") },
										{ value: "post", label: bi("Post", "Post") },
									]}
								/>
							</div>
						)}

						{filteredHooks.length === 0 ? (
							<Card padding="md">
								<p className="gui-hooks-empty-desc">
									{bi("没有匹配的钩子。", "No hooks match the current filter.")}
								</p>
							</Card>
						) : (
							<div className="gui-hooks-list">
								{filteredHooks.map(h => {
									const meta = parseHookMeta(h);
									const codeState = codeById[h.id];
									const canDelete = isManagedMusepiHook(h, info);
									const isConfirming = confirmDeleteId === h.id;
									return (
										<Card key={h.id} padding="none" muted={h.state !== "active"}>
											<div className="gui-hooks-card-main">
												<span
													className={`gui-hooks-tile ${
														meta.phase === "pre"
															? "gui-hooks-tile--pre"
															: meta.phase === "post"
																? "gui-hooks-tile--post"
																: "gui-hooks-tile--muted"
													}`}
												>
													<Icon name={meta.phase === "pre" ? "shield-check" : "terminal-window"} />
												</span>

												<div className="gui-hooks-card-body">
													<div className="gui-hooks-card-title-row">
														<span className="gui-hooks-card-name" title={h.displayName || h.name}>
															{h.displayName || h.name}
														</span>
														{meta.phase !== "other" && (
															<span className={`gui-hooks-pill gui-hooks-pill--${meta.phase}`}>
																{meta.phase === "pre" ? bi("Pre", "Pre") : bi("Post", "Post")}
															</span>
														)}
														<span className="gui-hooks-pill gui-hooks-pill--mono">
															{formatToolLabel(meta.tool)}
														</span>
														<span className="gui-hooks-pill">
															{h.source.level === "project" ? bi("项目", "Project") : bi("用户", "User")}
														</span>
													</div>
													<div className="gui-hooks-card-path" title={h.path}>
														{compactPath(h.path)}
													</div>
												</div>

												<div className="gui-hooks-card-actions">
													<Button
														variant="ghost"
														size="icon"
														leadingIcon="folder"
														title={bi("在文件管理器中定位", "Reveal in file manager")}
														aria-label={bi("在文件管理器中定位", "Reveal in file manager")}
														onClick={() => void openPathInFileManager(h.path)}
													/>
													{canDelete &&
														(isConfirming ? (
															<>
																<Button
																	variant="danger"
																	size="sm"
																	disabled={busyId === h.id}
																	onClick={() => void deleteHook(h)}
																>
																	{bi("删除", "Delete")}
																</Button>
																<Button
																	variant="ghost"
																	size="sm"
																	onClick={() => setConfirmDeleteId(null)}
																>
																	{bi("取消", "Cancel")}
																</Button>
															</>
														) : (
															<Button
																variant="danger"
																size="icon"
																leadingIcon="delete-bin"
																title={bi("删除脚本钩子", "Delete hook script")}
																aria-label={bi("删除脚本钩子", "Delete hook script")}
																onClick={() => setConfirmDeleteId(h.id)}
															/>
														))}
													<Switch
														checked={h.state === "active"}
														onChange={next => {
															tapFeedback();
															toggleHook(h, next);
														}}
													/>
												</div>
											</div>

											<Disclosure
												className="gui-hooks-disclosure"
												summaryClassName="gui-hooks-disclosure-btn"
												onOpenChange={open => {
													if (open && !codeState?.content && !codeState?.loading) {
														void loadScriptSource(h);
													}
												}}
												summary={
													<>
														<Icon name="arrow-right-s" />
														<span>{bi("查看脚本", "View script")}</span>
													</>
												}
											>
												<div className="gui-hooks-code-wrap">
													{codeState?.loading ? (
														<pre className="gui-hooks-code">{bi("正在读取…", "Loading…")}</pre>
													) : codeState?.error ? (
														<pre className="gui-hooks-code">{codeState.error}</pre>
													) : (
														<pre className="gui-hooks-code">{codeState?.content ?? ""}</pre>
													)}
												</div>
											</Disclosure>
										</Card>
									);
								})}
							</div>
						)}
					</>
				)}
			</section>

			{/* Section 2: External declarative command hooks */}
			<section className="gui-settings-section">
				<div className="gui-hooks-section-head">
					<h3 className="gui-settings-section-title">
						{bi("外部命令钩子", "Command Hook Configs")}
						{commandConfigs.length > 0 && (
							<span className="gui-hooks-section-count">{commandConfigs.length}</span>
						)}
					</h3>
					<Button variant="ghost" size="sm" trailingIcon="arrow-right-s" onClick={() => openSection("modes")}>
						{bi("前往预设挂载", "Presets")}
					</Button>
				</div>

				{commandConfigs.length > 0 ? (
					<div className="gui-hooks-list">
						{commandConfigs.map(cfg => (
							<Card key={`${cfg.dialect}:${cfg.path}`} padding="none">
								<div className="gui-hooks-card-main">
									<span className="gui-hooks-tile gui-hooks-tile--post">
										<Icon name="terminal-box" />
									</span>
									<div className="gui-hooks-card-body">
										<div className="gui-hooks-card-title-row">
											<span className="gui-hooks-card-name">
												{cfg.dialect === "claude-code"
													? bi("Claude Code Hooks", "Claude Code Hooks")
													: bi("Codex Hooks", "Codex Hooks")}
											</span>
											<span className="gui-hooks-pill">
												{cfg.level === "project" ? bi("项目", "Project") : bi("用户", "User")}
											</span>
											{cfg.error ? (
												<span className="gui-hooks-pill gui-hooks-pill--error">
													{bi("解析错误", "Parse error")}
												</span>
											) : (
												cfg.events.map(ev => (
													<span key={ev.event} className="gui-hooks-pill gui-hooks-pill--mono">
														{ev.event} · {ev.commandCount}
													</span>
												))
											)}
										</div>
										<div className="gui-hooks-card-path" title={cfg.path}>
											{cfg.error ? `${compactPath(cfg.path)} — ${cfg.error}` : compactPath(cfg.path)}
										</div>
									</div>
									<div className="gui-hooks-card-actions">
										<Button
											variant="ghost"
											size="icon"
											leadingIcon="folder"
											title={bi("在文件管理器中定位", "Reveal in file manager")}
											aria-label={bi("在文件管理器中定位", "Reveal in file manager")}
											onClick={() => void openPathInFileManager(cfg.path)}
										/>
										<Button
											variant="ghost"
											size="icon"
											leadingIcon="file-copy"
											title={bi("复制路径", "Copy path")}
											aria-label={bi("复制路径", "Copy path")}
											onClick={() => copyPath(cfg.path)}
										/>
									</div>
								</div>
							</Card>
						))}
					</div>
				) : (
					<Card padding="md">
						<p className="gui-hooks-empty-desc">
							{bi(
								"未检测到 .claude/settings.json 或 .codex/hooks.json 中的 hooks 配置；配置后可在「预设」中按会话挂载。",
								"No hooks block found in .claude/settings.json or .codex/hooks.json. Once configured, mount them per preset.",
							)}
						</p>
					</Card>
				)}
			</section>

			{/* Create Script Hook Dialog */}
			<DialogFrame
				open={createOpen}
				onClose={() => {
					if (!creating) setCreateOpen(false);
				}}
				label={bi("新建钩子", "New hook")}
				className="gui-hooks-dialog"
			>
				<div>
					<h3 className="gui-hooks-dialog-title">{bi("新建脚本钩子", "New Script Hook")}</h3>
					<p className="gui-hooks-dialog-sub">
						{bi(
							"写入 hooks/{pre,post}/ 后会自动生效。",
							"Saved under hooks/{pre,post}/ and enabled automatically.",
						)}
					</p>
				</div>

				<div className="gui-hooks-form-grid">
					<div className="gui-hooks-field">
						<span className="gui-hooks-field-label">{bi("作用域", "Scope")}</span>
						<Segmented
							value={draftScope}
							onChange={v => setDraftScope(v as "user" | "project")}
							options={[
								{ value: "user", label: bi("用户", "User") },
								{
									value: "project",
									label: bi("项目", "Project"),
									...(info?.projectHooksDir ? {} : { disabled: true }),
								},
							]}
						/>
					</div>

					<div className="gui-hooks-field">
						<span className="gui-hooks-field-label">{bi("触发时机", "Phase")}</span>
						<Segmented
							value={draftPhase}
							onChange={v => setDraftPhase(v as "pre" | "post")}
							options={[
								{ value: "pre", label: bi("工具前", "Pre") },
								{ value: "post", label: bi("工具后", "Post") },
							]}
						/>
					</div>

					<div className="gui-hooks-field">
						<span className="gui-hooks-field-label">{bi("目标工具", "Target tool")}</span>
						<GuiSelect
							value={draftToolPreset}
							onChange={setDraftToolPreset}
							ariaLabel={bi("选择目标工具", "Select target tool")}
							options={[
								{ value: "bash", label: bi("bash", "bash") },
								{ value: "edit", label: bi("edit", "edit") },
								{ value: "write", label: bi("write", "write") },
								{ value: "read", label: bi("read", "read") },
								{ value: "all", label: bi("all（所有工具）", "all (every tool)") },
								{ value: "__custom__", label: bi("自定义…", "Custom…") },
							]}
						/>
					</div>

					<div className="gui-hooks-field">
						<span className="gui-hooks-field-label">{bi("脚本语言", "Script type")}</span>
						<Segmented
							value={draftExt}
							onChange={v => setDraftExt(v as "sh" | "py")}
							options={[
								{ value: "sh", label: bi("Shell (.sh)", "Shell (.sh)") },
								{ value: "py", label: bi("Python (.py)", "Python (.py)") },
							]}
						/>
					</div>
				</div>

				{draftToolPreset === "__custom__" && (
					<div className="gui-hooks-field">
						<span className="gui-hooks-field-label">{bi("自定义工具名", "Custom tool name")}</span>
						<input
							type="text"
							className="gui-input"
							value={draftCustomTool}
							onChange={e => setDraftCustomTool(e.target.value)}
							placeholder={bi("例如：grep, web_fetch", "e.g. grep, web_fetch")}
						/>
					</div>
				)}

				<div className="gui-hooks-field">
					<span className="gui-hooks-field-label">{bi("保存路径", "Destination")}</span>
					<div className="gui-hooks-path-preview" title={previewPath}>
						{previewPath}
					</div>
				</div>

				<div className="gui-hooks-field">
					<span className="gui-hooks-field-label">{bi("脚本内容", "Script")}</span>
					<textarea
						className="gui-hooks-textarea"
						value={draftContent}
						onChange={e => setDraftContent(e.target.value)}
						spellCheck={false}
					/>
				</div>

				{createError && <div className="gui-hooks-dialog-error">{createError}</div>}

				<div className="gui-hooks-dialog-foot">
					<Button variant="ghost" size="sm" onClick={() => setCreateOpen(false)} disabled={creating}>
						{bi("取消", "Cancel")}
					</Button>
					<Button variant="primary" size="sm" onClick={() => void submitCreate()} disabled={creating || !rpc}>
						{creating ? bi("创建中…", "Creating…") : bi("创建并启用", "Create")}
					</Button>
				</div>
			</DialogFrame>
		</div>
	);
}
