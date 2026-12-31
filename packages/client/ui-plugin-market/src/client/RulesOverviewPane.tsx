import type { RpcClient } from "@musepi/client-core";
import { Markdown, SearchField, t, useLocale } from "@musepi/client-core";
import { dispatchDeepLink } from "@musepi/client-core/src/lib/deep-link/registry";
import { copyToClipboard, openPathInFileManager } from "@musepi/client-core/src/lib/electron";
import { extensionDisplayName, useExtensionRegistry } from "@musepi/client-core/src/lib/slot-registry";
import { Card, Reveal, ScrollFloatingHeader } from "@musepi/client-ui-primitives";
import { BookOpen, Check, ChevronDown, ChevronRight, Copy, ExternalLink, FileText, FolderOpen } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { parseMarkdownFrontmatter } from "./plugin-detail-tabs";
import { parentDirOf } from "./PluginCapabilityInspectors";

interface ContextRuleFile {
	path: string;
	name: string;
	rel: string;
	level: string;
	depth: number;
}

interface AggregatedRule {
	key: string;
	kind: "context" | "plugin";
	name: string;
	subtitle: string;
	description?: string;
	level?: string;
	filePath?: string;
	pluginId?: string;
	pluginName?: string;
}

type RuleFilter = "all" | "context" | "plugin";

function contextLevelLabel(level?: string): string {
	if (level === "global" || level === "user" || level === "native") return t("tools.skillFilterUser");
	return t("tools.skillFilterProject");
}

function RuleRowCard({ rule, rpc }: { rule: AggregatedRule; rpc: RpcClient | null }): ReactNode {
	const [open, setOpen] = useState(false);
	const [content, setContent] = useState<string | null>(null);
	const [loading, setLoading] = useState(false);
	const [copied, setCopied] = useState(false);

	const toggle = (): void => {
		const next = !open;
		setOpen(next);
		if (!next || !rule.filePath || !rpc || content !== null || loading) return;
		setLoading(true);
		void rpc
			.request<{ content?: string | null }>("fs.read", { path: rule.filePath })
			.then(res => setContent(res?.content ?? ""))
			.catch(() => setContent(""))
			.finally(() => setLoading(false));
	};

	const copyPath = async (): Promise<void> => {
		if (!rule.filePath) return;
		await copyToClipboard(rule.filePath);
		setCopied(true);
		window.setTimeout(() => setCopied(false), 1400);
	};

	const parsed = useMemo(() => (content ? parseMarkdownFrontmatter(content) : null), [content]);
	const metaEntries = parsed
		? Object.entries(parsed.meta).filter(([k]) => k === "trigger" || k === "globs" || k === "alwaysApply")
		: [];
	const badge = rule.kind === "context" ? contextLevelLabel(rule.level) : (rule.pluginName ?? t("settings.plugins"));
	const showBodyPath = Boolean(rule.filePath && rule.description && rule.description !== rule.filePath);

	return (
		<Card
			as="article"
			variant="interactive"
			padding="sm"
			className={`gui-plugin-card gui-rule-card${open ? " gui-rule-card--open" : ""}`}
		>
			<div className="gui-rule-head-row">
				<button type="button" className="gui-rule-summary" aria-expanded={open} onClick={toggle}>
					<span className="gui-rule-icon" aria-hidden="true">
						{rule.kind === "context" ? <FileText size={15} /> : <BookOpen size={15} />}
					</span>
					<span className="gui-rule-copy">
						<span className="gui-rule-head">
							<span className="gui-rule-name">{rule.name}</span>
							<span className="gui-ext-item-tag">{badge}</span>
						</span>
						<span className="gui-rule-sub" title={rule.description || rule.subtitle}>
							{rule.description || rule.subtitle}
						</span>
					</span>
					<span className="gui-rule-chev" aria-hidden="true">
						{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
					</span>
				</button>
				<div className="gui-rule-actions">
					{rule.filePath && (
						<>
							<button
								type="button"
								className="gui-tool-btn"
								title={t("marketplace.pluginCopyPath")}
								aria-label={t("marketplace.pluginCopyPath")}
								onClick={() => void copyPath()}
							>
								{copied ? <Check size={13} /> : <Copy size={13} />}
							</button>
							<button
								type="button"
								className="gui-tool-btn"
								title={t("tools.rulesOpenFile")}
								aria-label={t("tools.rulesOpenFile")}
								onClick={() => void openPathInFileManager(rule.filePath!)}
							>
								<FolderOpen size={13} />
							</button>
						</>
					)}
					{rule.pluginId && (
						<button
							type="button"
							className="gui-tool-btn"
							title={t("tools.rulesOpenPlugin")}
							aria-label={t("tools.rulesOpenPlugin")}
							onClick={() => dispatchDeepLink(`app://plugin/${encodeURIComponent(rule.pluginId!)}`)}
						>
							<ExternalLink size={13} />
						</button>
					)}
				</div>
			</div>
			<Reveal open={open}>
				<div className="gui-rule-body">
					{(showBodyPath || metaEntries.length > 0) && (
						<div className="gui-rule-meta-bar">
							{showBodyPath && <code className="gui-rule-path">{rule.filePath}</code>}
							{metaEntries.map(([k, v]) => (
								<span key={k} className="gui-ext-item-tag">
									{k}: {v}
								</span>
							))}
						</div>
					)}
					{!rule.filePath ? (
						<p className="gui-rule-note">{rule.description || t("tools.noContent")}</p>
					) : loading ? (
						<p className="gui-rule-note">{t("marketplace.pluginMarkdownLoading")}</p>
					) : parsed?.body ? (
						<div className="gui-rule-md">
							<Markdown text={parsed.body} basePath={parentDirOf(rule.filePath)} allowHtml />
						</div>
					) : (
						<p className="gui-rule-note">{t("tools.noContent")}</p>
					)}
				</div>
			</Reveal>
		</Card>
	);
}

/**
 * Lightweight read-only Rules view inside Capability Center → 技能.
 * Aggregates discovered context rule files (`context.list`, e.g. `AGENTS.md`)
 * and plugin-declared rule docs from the shared `useExtensionRegistry` store.
 */
export function RulesOverviewPane({
	rpc,
	onCountChange,
}: {
	rpc: RpcClient | null;
	onCountChange?(count: number): void;
}): ReactNode {
	const locale = useLocale();
	const registry = useExtensionRegistry(rpc);
	const [contextFiles, setContextFiles] = useState<readonly ContextRuleFile[]>([]);
	const [loading, setLoading] = useState(false);
	const [query, setQuery] = useState("");
	const [filter, setFilter] = useState<RuleFilter>("all");

	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		setLoading(true);
		void rpc
			.request<{ contexts?: ContextRuleFile[] }>("context.list", {})
			.then(res => {
				if (alive) setContextFiles(Array.isArray(res?.contexts) ? res.contexts : []);
			})
			.catch(() => {
				if (alive) setContextFiles([]);
			})
			.finally(() => {
				if (alive) setLoading(false);
			});
		return () => {
			alive = false;
		};
	}, [rpc]);

	const allRules = useMemo<AggregatedRule[]>(() => {
		const out: AggregatedRule[] = [];
		for (const file of contextFiles) {
			out.push({
				key: `context:${file.path}`,
				kind: "context",
				name: file.name,
				subtitle: file.rel && file.rel !== file.name ? file.rel : file.path,
				level: file.level,
				filePath: file.path,
			});
		}
		for (const ext of registry?.extensions ?? []) {
			const pluginName = extensionDisplayName(ext, locale);
			const pluginId = ext.packageName || ext.id || ext.name;
			const details = ext.declared?.ruleDetails ?? [];
			if (details.length > 0) {
				for (const detail of details) {
					out.push({
						key: `plugin:${pluginId}:${detail.name}`,
						kind: "plugin",
						name: detail.name,
						subtitle: detail.filePath ?? pluginName,
						...(detail.description ? { description: detail.description } : {}),
						...(detail.filePath ? { filePath: detail.filePath } : {}),
						pluginId,
						pluginName,
					});
				}
			} else {
				for (const ruleName of ext.declared?.items.rules ?? []) {
					out.push({
						key: `plugin:${pluginId}:${ruleName}`,
						kind: "plugin",
						name: ruleName,
						subtitle: pluginName,
						pluginId,
						pluginName,
					});
				}
			}
		}
		return out;
	}, [contextFiles, registry, locale]);

	useEffect(() => {
		onCountChange?.(allRules.length);
	}, [allRules.length, onCountChange]);

	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		return allRules.filter(rule => {
			if (filter !== "all" && rule.kind !== filter) return false;
			if (!q) return true;
			return [rule.name, rule.subtitle, rule.description, rule.pluginName].some(v => v?.toLowerCase().includes(q));
		});
	}, [allRules, filter, query]);

	const chips: Array<{ id: RuleFilter; label: string }> = [
		{ id: "all", label: t("tools.skillFilterAll") },
		{ id: "context", label: t("tools.rulesFilterContext") },
		{ id: "plugin", label: t("tools.rulesFilterPlugins") },
	];

	return (
		<div className="gui-skill-installed gui-rules-pane">
			<ScrollFloatingHeader>
				<div className="gui-skill-market-bar">
					<SearchField
						className="gui-skill-market-search"
						value={query}
						onChange={setQuery}
						placeholder={t("tools.rulesSearch")}
					/>
				</div>
			</ScrollFloatingHeader>
			<div className="gui-skill-market-chips">
				{chips.map(chip => (
					<button
						key={chip.id}
						type="button"
						className={`gui-skill-market-chip${filter === chip.id ? " gui-skill-market-chip--on" : ""}`}
						onClick={() => setFilter(chip.id)}
					>
						{chip.label}
					</button>
				))}
			</div>
			{loading && allRules.length === 0 ? (
				<div className="gui-cap-empty">{t("general.skillMarketLoading")}</div>
			) : filtered.length === 0 ? (
				<div className="gui-cap-empty">{t("tools.rulesEmpty")}</div>
			) : (
				<div className="gui-rules-list">
					{filtered.map(rule => (
						<RuleRowCard key={rule.key} rule={rule} rpc={rpc} />
					))}
				</div>
			)}
		</div>
	);
}
