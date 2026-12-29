import { ChevronLeft, FileCode2, GitCompareArrows, PanelLeft } from "lucide-react";
import type { ReactNode } from "react";
import { lazy, Suspense, useCallback, useEffect } from "react";
import { t } from "../../i18n/index.js";
import { useBackLayer } from "../../lib/back-stack";
import type { SessionClient } from "../../lib/client";
import { shortenPath } from "../../lib/format";
import { projectBasename } from "./MobileSplitSidebar";
import "../../styles/mobile-split.css";

const WorkspacePanel = lazy(() => import("../panels/WorkspacePanel").then(m => ({ default: m.WorkspacePanel })));

export type InspectorTab = "files" | "changes";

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
}

/**
 * Right-side split inspector for foldable/tablet (`Chat | Files & Changes`),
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

	const title = activeTab === "changes" ? t("shell.inspectorChanges") : t("shell.inspectorFiles");
	const subtitle = cwd ? projectBasename(cwd) || shortenPath(cwd) : t("tools.workspace");

	return (
		<aside
			className={mode === "split" ? "mi-pane mi-pane--split" : "mi-pane mi-pane--sheet"}
			data-mobile-inspector={mode}
			data-inspector-tab={activeTab}
			aria-label={title}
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
						onClick={() => onTabChange("files")}
					>
						<FileCode2 size={13} aria-hidden="true" />
						<span>{t("shell.inspectorFiles")}</span>
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={activeTab === "changes"}
						className={activeTab === "changes" ? "mi-tab-btn mi-tab-btn--active" : "mi-tab-btn"}
						data-inspector-switch="changes"
						onClick={() => onTabChange("changes")}
					>
						<GitCompareArrows size={13} aria-hidden="true" />
						<span>{t("shell.inspectorChanges")}</span>
					</button>
				</div>
			</div>
			<div className="mi-body">
				<Suspense fallback={null}>
					<WorkspacePanel
						client={client}
						cwd={cwd}
						readOnly={readOnly}
						initialTab={activeTab}
						tabs={["files", "changes"]}
						initialFile={initialFile}
					/>
				</Suspense>
			</div>
		</aside>
	);
}
