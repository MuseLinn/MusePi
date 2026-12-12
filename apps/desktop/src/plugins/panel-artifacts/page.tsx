/**
 * ArtifactsPage — the left-rail 产物 page: the workspace artifact library at
 * page width. The right panel's ArtifactsPanel is its compact twin; both
 * read the one daemon scan (`artifact.list` via useArtifactScan) and render
 * entries through the one ArtifactEntryView, so "what is an artifact" has a
 * single answer on both surfaces.
 *
 * Layout: gallery column (search + kind chips + cards; invalid manifests
 * included with their errors, identified as such) beside the viewer column
 * for the selected artifact. A `jumpDir` (the panel's browse-all / the
 * file pane's manifest badge) preselects that artifact once the scan lands.
 */

import type { RpcClient } from "@musepi/client-core";
import { SearchField, t } from "@musepi/client-core";
import { type ArtifactRow, useArtifactContent, useArtifactScan } from "@musepi/client-core/src/lib/artifact-index";
import { WorkspacePageHeader } from "@musepi/client-ui-layout/src/client/WorkspacePageHeader";
import { Icon } from "@musepi/client-ui-primitives";
import { FileWarning, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useMemo, useState } from "react";
import type { ArtifactsPageNavigation, SlotComponentProps } from "../../lib/slot-host";
import { ArtifactEntryView } from "./panel";

function kindLabel(kind: string): string {
	return kind || "—";
}

export function ArtifactsPage({
	rpc,
	cwd,
	onBack,
	jumpDir,
	onJumpConsumed,
}: {
	rpc: RpcClient | null;
	cwd?: string;
	onBack(): void;
	/** Artifact directory to preselect when the scan lands (panel browse-all). */
	jumpDir?: string | null;
	onJumpConsumed?(): void;
}): ReactNode {
	const { scan, loading, error, reload } = useArtifactScan(rpc, cwd);
	const { content, contentError, open, clear } = useArtifactContent(rpc, cwd);
	const [selected, setSelected] = useState<ArtifactRow | null>(null);
	const [query, setQuery] = useState("");
	const [kindFilter, setKindFilter] = useState<string | null>(null);

	useEffect(() => {
		setSelected(null);
		clear();
	}, [cwd, clear]);

	// Preselect the jumped-to artifact once its scan row exists.
	useEffect(() => {
		if (!jumpDir || !scan) return;
		const hit = scan.artifacts.find(a => a.dir === jumpDir && !a.errors);
		onJumpConsumed?.();
		if (hit) {
			setSelected(hit);
			open(hit);
		}
	}, [jumpDir, scan, open, onJumpConsumed]);

	const kinds = useMemo(() => {
		const counts = new Map<string, number>();
		for (const a of scan?.artifacts ?? []) {
			if (a.errors) continue;
			const kind = a.kind || "—";
			counts.set(kind, (counts.get(kind) ?? 0) + 1);
		}
		return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
	}, [scan]);

	const needle = query.trim().toLowerCase();
	const visible = useMemo(() => {
		const all = scan?.artifacts ?? [];
		const byKind = kindFilter === null ? all : all.filter(a => (a.kind || "—") === kindFilter);
		return needle
			? byKind.filter(a => `${a.title} ${a.dir} ${a.kind} ${a.renderer}`.toLowerCase().includes(needle))
			: byKind;
	}, [scan, kindFilter, needle]);

	const select = (a: ArtifactRow): void => {
		if (a.errors) return;
		setSelected(a);
		open(a);
	};

	return (
		<div className="flex h-full min-h-0 flex-col">
			<WorkspacePageHeader
				icon="stack"
				title={t("tools.artifacts")}
				description={t("tools.artifactsPageDescription")}
				onBack={onBack}
				backLabel={t("settings.backWorkspace")}
				meta={scan ? <span className="gui-art-section-count">{scan.artifacts.length}</span> : undefined}
				actions={
					<button
						type="button"
						className="gui-btn gui-btn-icon"
						title={t("settings.refresh")}
						aria-label={t("settings.refresh")}
						onClick={reload}
					>
						<RefreshCw size={14} className={loading ? "gui-art-spinning" : undefined} />
					</button>
				}
			/>
			{!cwd ? (
				<div className="gui-pane-tab-empty">
					<span className="gui-pane-tab-empty-icon">
						<Icon name="stack" />
					</span>
					<p className="gui-pane-tab-empty-title">{t("settings.selectSession")}</p>
					<p className="gui-pane-tab-empty-hint">{t("tools.artifactsLibraryEmptyHint")}</p>
				</div>
			) : (
				<div className="gui-art-page-body">
					<div className="gui-art-page-list">
						<SearchField
							size="compact"
							value={query}
							onChange={setQuery}
							placeholder={t("tools.artifactsSearchPlaceholder")}
							ariaLabel={t("tools.artifactsSearchPlaceholder")}
						/>
						{error ? (
							<div className="gui-art-note gui-art-note--error">{error}</div>
						) : !scan ? (
							<div className="gui-art-note">{t("settings.loading")}</div>
						) : scan.artifacts.length === 0 ? (
							<div className="gui-pane-tab-empty gui-art-session-empty">
								<span className="gui-pane-tab-empty-icon">
									<Icon name="stack" />
								</span>
								<p className="gui-pane-tab-empty-title">{t("tools.artifactsEmpty")}</p>
								<p className="gui-pane-tab-empty-hint">{t("tools.artifactsLibraryEmptyHint")}</p>
							</div>
						) : (
							<>
								{scan.truncated && <div className="gui-art-note">{t("tools.artifactsScanTruncated")}</div>}
								{kinds.length > 1 && (
									<div className="gui-art-filters" role="tablist" aria-label={t("tools.artifacts")}>
										<button
											type="button"
											role="tab"
											aria-selected={kindFilter === null}
											className={`gui-art-filter${kindFilter === null ? " gui-art-filter--on" : ""}`}
											onClick={() => setKindFilter(null)}
										>
											{t("tools.all")}
										</button>
										{kinds.map(([kind, count]) => (
											<button
												key={kind}
												type="button"
												role="tab"
												aria-selected={kindFilter === kind}
												className={`gui-art-filter${kindFilter === kind ? " gui-art-filter--on" : ""}`}
												onClick={() => setKindFilter(kind)}
											>
												{kindLabel(kind)}
												<span className="gui-art-filter-count">{count}</span>
											</button>
										))}
									</div>
								)}
								{visible.length === 0 ? (
									<p className="gui-art-note">
										{needle ? t("general.knowledgeNoResults") : t("tools.artifactsFilterEmpty")}
									</p>
								) : (
									<div className="gui-art-page-cards">
										{visible.map(a => (
											<button
												type="button"
												key={a.dir}
												className={`gui-art-card${a.errors ? " gui-art-card--invalid" : ""}${selected?.dir === a.dir ? " gui-art-card--selected" : ""}`}
												aria-disabled={a.errors ? true : undefined}
												title={a.errors ? a.errors.join("\n") : a.title}
												onClick={() => select(a)}
											>
												<div className="gui-art-card-top">
													<span className="gui-art-card-name" title={a.dir}>
														{a.title}
													</span>
													{a.errors ? (
														<span className="gui-art-badge gui-art-badge--danger">
															<FileWarning size={11} />
															{t("tools.artifactManifestInvalid")}
														</span>
													) : (
														<span className="gui-art-badge">{kindLabel(a.kind)}</span>
													)}
												</div>
												{a.description && <p className="gui-art-card-desc">{a.description}</p>}
												<div className="gui-art-card-meta">
													<span title={a.dir}>{a.dirName}</span>
													{!a.errors && a.renderer && (
														<span className="gui-art-badge gui-art-badge--muted">{a.renderer}</span>
													)}
												</div>
												{a.errors && (
													<ul className="gui-art-card-errors">
														{a.errors.map(e => (
															<li key={e}>{e}</li>
														))}
													</ul>
												)}
											</button>
										))}
									</div>
								)}
							</>
						)}
					</div>
					<div className="gui-art-page-detail">
						{selected ? (
							<div className="gui-art-viewer">
								<div className="gui-art-viewer-bar">
									<div className="gui-art-viewer-heading">
										<span className="gui-art-viewer-title" title={selected.entry}>
											{selected.title}
										</span>
										<span className="gui-art-badge">{kindLabel(selected.kind)}</span>
										<span className="gui-art-badge gui-art-badge--muted">{selected.renderer}</span>
									</div>
									{selected.exports && selected.exports.length > 0 && (
										<span className="gui-art-exports" title={t("tools.exportsLabel")}>
											{selected.exports.join(" · ")}
										</span>
									)}
								</div>
								<div className="gui-art-viewer-meta">
									<span title={selected.dir}>
										{t("tools.artifactDirLabel")}: {selected.dir || selected.dirName}
									</span>
									<span title={selected.entry}>
										{t("tools.artifactEntryLabel")}: {selected.entry}
									</span>
									<span>{t("tools.artifactSourceWorkspace")}</span>
								</div>
								<ArtifactEntryView artifact={selected} content={content} contentError={contentError} />
							</div>
						) : (
							<div className="gui-art-page-empty">
								<span className="gui-pane-tab-empty-icon">
									<Icon name="stack" />
								</span>
								<p>{t("tools.artifactsSelectHint")}</p>
							</div>
						)}
					</div>
				</div>
			)}
		</div>
	);
}

/** Slot adapter: the keyed main artifacts destination → ArtifactsPage with
 *  the shell's page navigation (back + preselected artifact). */
export default function ArtifactsPageSlot({ rpc, cwd, page }: SlotComponentProps): ReactNode {
	const nav = page as ArtifactsPageNavigation | undefined;
	return (
		<ArtifactsPage
			rpc={rpc ?? null}
			cwd={cwd}
			onBack={nav?.onBack ?? (() => {})}
			jumpDir={nav?.jumpDir ?? null}
			onJumpConsumed={nav?.onJumpConsumed}
		/>
	);
}
