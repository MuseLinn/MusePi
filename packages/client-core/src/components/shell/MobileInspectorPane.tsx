import { ChevronLeft, Eye, FileCode2, GitCompareArrows, PanelLeft, Terminal } from "lucide-react";
import type { ReactNode } from "react";
import { lazy, Suspense, useCallback, useEffect } from "react";
import { t } from "../../i18n/index.js";
import { useBackLayer } from "../../lib/back-stack";
import type { SessionClient } from "../../lib/client";
import { shortenPath } from "../../lib/format";
import type { WorkspaceTab } from "../panels/WorkspacePanel";
import { projectBasename } from "./MobileSplitSidebar";
import "../../styles/mobile-split.css";

const WorkspacePanel = lazy(() => import("../panels/WorkspacePanel").then(m => ({ default: m.WorkspacePanel })));

export type InspectorTab = "files" | "changes" | "terminal" | "preview";

export interface MobileInspectorPaneProps {
	open: boolean;
	/** `"split"` beside Chat on >= 720px mobile/foldable; `"sheet"` full-screen slide-over on portrait phone. */
	mode: "split" | "sheet";
	client: SessionClient;
	cwd: string | null;
	readOnly: boolean;
	activeTab: InspectorTab;
	onTabChange(tab: InspectorTab): void;
	onClose(): void;
	/** Optional left-sidebar toggle button shown in the inspector top bar on split screens. */
	sidebarOpen?: boolean;
	onToggleSidebar?(): void;
	/** Optional initial file path forwarded to WorkspacePanel's Files tab. */
	initialFile?: string | null;
	/** Chat column share (1/3, 1/2, 2/3). Inspector takes the remainder. */
	splitRatio?: number;
}

function workspaceTabOf(tab: InspectorTab): WorkspaceTab {
	if (tab === "changes") return "changes";
	if (tab === "terminal") return "terminal";
	return "files";
}

function inspectorTitle(tab: InspectorTab): string {
	if (tab === "changes") return t("shell.inspectorChanges");
	if (tab === "terminal") return t("shell.inspectorTerminal");
	if (tab === "preview") return t("shell.inspectorPreview");
	return t("shell.inspectorFiles");
}

/**
 * Right-side split inspector for foldable/tablet (`Chat | Files / Terminal / Preview`),
 * degrading gracefully to a full-screen slide-over sheet on portrait phones.
 * Keeps `min-height: 0` throughout so Chat and File/Diff preview stay cleanly
 * side-by-side even when the soft keyboard shrinks the available height.
 */
export function MobileInspectorPane({
	open,
	mode,
	client,
	cwd,
	readOnly,
	activeTab,
	onTabChange,
	onClose,
	sidebarOpen = false,
	onToggleSidebar,
	initialFile,
	splitRatio,
}: MobileInspectorPaneProps): ReactNode {
	const close = useCallback((): void => onClose(), [onClose]);

	useBackLayer(
		70,
		open,
		useCallback(() => {
			close();
			return true;
		}, [close]),
	);

	useEffect(() => {
		if (!open || mode !== "sheet") return;
		const onKey = (event: KeyboardEvent): void => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			close();
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [open, mode, close]);

	if (!open) return null;

	const title = inspectorTitle(activeTab);
	const subtitle = cwd ? projectBasename(cwd) || shortenPath(cwd) : t("tools.workspace");
	const workspaceTab = workspaceTabOf(activeTab);
	const inspectorShare = splitRatio !== undefined ? 1 - splitRatio : undefined;

	return (
		<aside
			className={mode === "split" ? "mi-pane mi-pane--split" : "mi-pane mi-pane--sheet"}
			data-mobile-inspector={mode}
			data-inspector-tab={activeTab}
			aria-label={title}
			style={
				mode === "split" && inspectorShare !== undefined
					? { flex: `0 1 ${Math.round(inspectorShare * 1000) / 10}%`, maxWidth: "none" }
					: undefined
			}
		>
			<div className="mi-header">
				<div className="mi-header-left">
					<button
						type="button"
						className="mi-icon-btn"
						data-inspector-close=""
						onClick={close}
						aria-label={t("shell.closeInspector")}
						title={t("shell.closeInspector")}
					>
						<ChevronLeft size={16} aria-hidden="true" />
					</button>
					{mode === "split" && onToggleSidebar && (
						<button
							type="button"
							className="mi-icon-btn"
							data-inspector-sidebar-toggle=""
							onClick={onToggleSidebar}
							aria-expanded={sidebarOpen}
							aria-label={sidebarOpen ? t("shell.collapseSidebar") : t("shell.expandSidebar")}
							title={sidebarOpen ? t("shell.collapseSidebar") : t("shell.expandSidebar")}
						>
							<PanelLeft size={15} aria-hidden="true" />
						</button>
					)}
					<div className="mi-title-group">
						<span className="mi-title">{title}</span>
						<span className="mi-subtitle" title={cwd ?? undefined}>
							{subtitle}
						</span>
					</div>
				</div>
				<div className="mi-tab-switch" role="tablist" aria-label={t("tools.workspace")}>
					<button
						type="button"
						role="tab"
						aria-selected={activeTab === "files"}
						className={activeTab === "files" ? "mi-tab-btn mi-tab-btn--active" : "mi-tab-btn"}
						data-inspector-switch="files"
						aria-label={t("shell.inspectorFiles")}
						title={t("shell.inspectorFiles")}
						onClick={() => onTabChange("files")}
					>
						<FileCode2 size={13} aria-hidden="true" />
						<span>{t("shell.inspectorFiles")}</span>
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={activeTab === "preview"}
						className={activeTab === "preview" ? "mi-tab-btn mi-tab-btn--active" : "mi-tab-btn"}
						data-inspector-switch="preview"
						aria-label={t("shell.inspectorPreview")}
						title={t("shell.inspectorPreview")}
						onClick={() => onTabChange("preview")}
					>
						<Eye size={13} aria-hidden="true" />
						<span>{t("shell.inspectorPreview")}</span>
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={activeTab === "terminal"}
						className={activeTab === "terminal" ? "mi-tab-btn mi-tab-btn--active" : "mi-tab-btn"}
						data-inspector-switch="terminal"
						aria-label={t("shell.inspectorTerminal")}
						title={t("shell.inspectorTerminal")}
						onClick={() => onTabChange("terminal")}
					>
						<Terminal size={13} aria-hidden="true" />
						<span>{t("shell.inspectorTerminal")}</span>
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={activeTab === "changes"}
						className={activeTab === "changes" ? "mi-tab-btn mi-tab-btn--active" : "mi-tab-btn"}
						data-inspector-switch="changes"
						aria-label={t("shell.inspectorChanges")}
						title={t("shell.inspectorChanges")}
						onClick={() => onTabChange("changes")}
					>
						<GitCompareArrows size={13} aria-hidden="true" />
						<span>{t("shell.inspectorChanges")}</span>
					</button>
				</div>
			</div>
			<div className="mi-body" data-inspector-preview={activeTab === "preview" ? "true" : undefined}>
				<Suspense fallback={null}>
					<WorkspacePanel
						client={client}
						cwd={cwd}
						readOnly={readOnly}
						initialTab={workspaceTab}
						tabs={[workspaceTab]}
						initialFile={initialFile}
					/>
				</Suspense>
			</div>
		</aside>
	);
}
