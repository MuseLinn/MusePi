import type { RpcClient } from "@musepi/client-core";
import { Markdown, SearchField, t, type TranslationKey } from "@musepi/client-core";
import { extBadge } from "@musepi/client-core/src/components/transcript/FileCards";
import {
	type ArtifactRow,
	type SessionArtifactFile,
	useArtifactContent,
	useArtifactScan,
} from "@musepi/client-core/src/lib/artifact-index";
import { Icon } from "@musepi/client-ui-primitives";
import { ArrowLeft, ChevronLeft, ChevronRight, FileWarning, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { SlotComponentProps } from "../../lib/slot-host";

/** Event dispatched by Right Panel Empty Home when clicking a workspace artifact
 *  so the opened Artifacts tab jumps straight into the rich viewer. */
export const ARTIFACT_PREVIEW_EVENT = "musepi-open-artifact-preview";

let pendingArtifactDir: string | null = null;

/** Queue a workspace artifact dir to open immediately when ArtifactsPanel mounts. */
export function requestArtifactPreview(dir: string): void {
	pendingArtifactDir = dir;
	if (typeof window !== "undefined") {
		window.dispatchEvent(new CustomEvent(ARTIFACT_PREVIEW_EVENT, { detail: { dir } }));
	}
}

function consumePendingArtifactDir(): string | null {
	const dir = pendingArtifactDir;
	pendingArtifactDir = null;
	return dir;
}

/** Split markdown containing `<!-- slide -->` markers into carousel slides. */
function splitMarkdownSlides(markdown: string): string[] | null {
	if (!markdown.includes("<!-- slide -->")) return null;
	const slides = markdown
		.split(/<!--\s*slide\s*-->/i)
		.map(s => s.trim())
		.filter(Boolean);
	return slides.length > 1 ? slides : null;
}

/**
 * Artifacts panel — the consumer side of the design-preset product contract,
 * in the KiroCrew right-panel shape (two identified sources):
 *
 *   ① 本会话产物 — the files this chat produced (the turn-files aggregation
 *      over the session entries, widest last-write-wins), one compact row
 *      each; opening a row previews it in the files surface. Empty until
 *      the chat actually produces something.
 *   ② 来自你的产物库 — the workspace scan (`artifact.list`): every
 *      `artifact.manifest.json` sidecar the daemon discovered and validated.
 *      Searchable, kind-filtered, invalid manifests listed with their
 *      errors instead of dropped. Opening a row renders its entry file by
 *      renderer (html/deck-html iframe, markdown, react-component source).
 *
 * The library page (left rail 产物) reads the same scan and the same entry
 * viewer ({@link ArtifactEntryView}) at page width; this panel is its
 * compact twin, not a second implementation.
 */

/** Renderers that show a live iframe. */
const IFRAME_RENDERERS = new Set(["html", "deck-html"]);
/** Renderers that show source instead of a live preview. */
const SOURCE_RENDERERS = new Set(["react-component"]);

/** Preview viewport widths (设计板 08 设计板 frame: 桌面/平板/移动). */
const VIEWPORTS = [
	{ id: "desktop", width: 0 },
	{ id: "tablet", width: 768 },
	{ id: "mobile", width: 390 },
] as const;

type ViewportId = (typeof VIEWPORTS)[number]["id"];

/** Viewport labels are keyed per VIEWPORTS id, so the lookup is closed. */
const VIEWPORT_KEY: Record<string, TranslationKey> = {
	desktop: "tools.artifactsViewportDesktop",
	tablet: "tools.artifactsViewportTablet",
	mobile: "tools.artifactsViewportMobile",
};

function kindLabel(kind: string): string {
	// kind/renderer are contract enums (page/component/poster/deck) — shown
	// verbatim like file extensions, not run through i18n.
	return kind || "—";
}

function baseName(path: string): string {
	const idx = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
	return idx >= 0 ? path.slice(idx + 1) : path;
}

/** The entry-file rendering by renderer, shared by the panel viewer and the
 *  library page: live iframe (html/deck-html, viewport-switchable), markdown
 *  through the shared Markdown component, source for code renderers. */
export function ArtifactEntryView({
	artifact,
	content,
	contentError,
}: {
	artifact: ArtifactRow;
	content: { text: string; truncated: boolean } | null;
	contentError: string | null;
}): ReactNode {
	const [viewport, setViewport] = useState<ViewportId>("desktop");
	const [slideIdx, setSlideIdx] = useState(0);
	const live = IFRAME_RENDERERS.has(artifact.renderer);
	const source = SOURCE_RENDERERS.has(artifact.renderer);
	const markdown = artifact.renderer === "markdown";
	const slides = useMemo(() => (markdown && content ? splitMarkdownSlides(content.text) : null), [markdown, content]);
	useEffect(() => {
		setSlideIdx(0);
	}, [artifact.dir, content?.text]);
	if (contentError) return <div className="gui-art-note gui-art-note--error">{contentError}</div>;
	if (!content) return <div className="gui-art-note">{t("settings.loading")}</div>;
	const activeSlide = slides ? Math.min(slideIdx, slides.length - 1) : 0;
	return (
		<>
			{content.truncated && <div className="gui-art-note">{t("tools.artifactTruncated")}</div>}
			{live ? (
				<>
					{/* Viewport switch (设计板 frame: 桌面/平板/移动) — the
					 * iframe clamps to the device width, centered. */}
					<div className="gui-art-viewport-row">
						{VIEWPORTS.map(v => (
							<button
								key={v.id}
								type="button"
								className={`gui-art-viewport${viewport === v.id ? " gui-art-viewport--on" : ""}`}
								title={t(VIEWPORT_KEY[v.id] ?? v.id)}
								onClick={() => setViewport(v.id)}
							>
								{t(VIEWPORT_KEY[v.id] ?? v.id)}
							</button>
						))}
					</div>
					<div className="gui-art-frame-wrap">
						<iframe
							className="gui-art-frame"
							title={artifact.title}
							sandbox="allow-scripts"
							srcDoc={content.text}
							style={
								viewport === "desktop"
									? undefined
									: { width: VIEWPORTS.find(v => v.id === viewport)?.width, maxWidth: "100%" }
							}
						/>
					</div>
				</>
			) : markdown && slides ? (
				<div className="gui-art-carousel" data-artifact-carousel="">
					<div className="gui-art-carousel-bar">
						<button
							type="button"
							className="gui-btn gui-btn-icon"
							aria-label={t("settings.rightPanelSlidePrev")}
							disabled={activeSlide <= 0}
							onClick={() => setSlideIdx(i => Math.max(0, i - 1))}
						>
							<ChevronLeft size={13} />
						</button>
						<span className="gui-art-carousel-counter tabular-nums">
							{activeSlide + 1} / {slides.length}
						</span>
						<button
							type="button"
							className="gui-btn gui-btn-icon"
							aria-label={t("settings.rightPanelSlideNext")}
							disabled={activeSlide >= slides.length - 1}
							onClick={() => setSlideIdx(i => Math.min(slides.length - 1, i + 1))}
						>
							<ChevronRight size={13} />
						</button>
					</div>
					<div className="gui-art-markdown">
						<Markdown text={slides[activeSlide] ?? ""} />
					</div>
				</div>
			) : markdown ? (
				<div className="gui-art-markdown">
					<Markdown text={content.text} />
				</div>
			) : source ? (
				<>
					<div className="gui-art-note">{t("tools.artifactCodeViewHint")}</div>
					<pre className="gui-art-source">{content.text}</pre>
				</>
			) : (
				<pre className="gui-art-source">{content.text}</pre>
			)}
		</>
	);
}

/** Artifacts body for the right panel (`artifacts` surface). */
export function ArtifactsPanel({
	rpc,
	cwd,
	sessionFiles,
	onOpenFile,
	onBrowseFolder,
	onOpenLibrary,
}: {
	rpc: RpcClient | null;
	cwd?: string;
	/** Files the current chat produced, newest first. Absent on surfaces with
	 *  no session (welcome): the 本会话产物 section then reads as empty, which
	 *  is the honest answer there. */
	sessionFiles?: readonly SessionArtifactFile[];
	/** Preview one session file in the files surface. */
	onOpenFile?(path: string): void;
	/** Open the workspace folder surface (the library's home). */
	onBrowseFolder?(): void;
	/** Open the full artifact library page (left rail 产物). */
	onOpenLibrary?(dir?: string): void;
}): ReactNode {
	const { scan, loading, error, reload } = useArtifactScan(rpc, cwd);
	const { content, contentError, open, clear } = useArtifactContent(rpc, cwd);
	const [selected, setSelected] = useState<ArtifactRow | null>(null);
	const [query, setQuery] = useState("");
	/** Kind filter for the library; null = all. Only offered when the scan
	 *  actually holds more than one kind — a single-kind list needs no chrome. */
	const [kindFilter, setKindFilter] = useState<string | null>(null);

	useEffect(() => {
		setSelected(null);
		clear();
	}, [cwd, clear]);

	const openArtifact = useCallback(
		(a: ArtifactRow): void => {
			setSelected(a);
			open(a);
		},
		[open],
	);

	// Auto-open a specific artifact requested by Right Panel Empty Home.
	const [targetDir, setTargetDir] = useState<string | null>(() => consumePendingArtifactDir());
	useEffect(() => {
		if (typeof window === "undefined") return;
		const onPreview = (event: Event): void => {
			const dir = (event as CustomEvent<{ dir?: string }>).detail?.dir;
			if (typeof dir === "string" && dir) {
				pendingArtifactDir = null;
				setTargetDir(dir);
			}
		};
		window.addEventListener(ARTIFACT_PREVIEW_EVENT, onPreview);
		return () => window.removeEventListener(ARTIFACT_PREVIEW_EVENT, onPreview);
	}, []);
	useEffect(() => {
		if (!targetDir || !scan) return;
		const hit = scan.artifacts.find(a => a.dir === targetDir && !a.errors);
		setTargetDir(null);
		if (hit) openArtifact(hit);
	}, [targetDir, scan, openArtifact]);

	const needle = query.trim().toLowerCase();
	const visibleSessionFiles = useMemo(() => {
		const all = sessionFiles ?? [];
		return needle ? all.filter(f => f.path.toLowerCase().includes(needle)) : all;
	}, [sessionFiles, needle]);

	const kinds = useMemo(() => {
		const counts = new Map<string, number>();
		for (const a of scan?.artifacts ?? []) {
			if (a.errors) continue;
			const kind = a.kind || "—";
			counts.set(kind, (counts.get(kind) ?? 0) + 1);
		}
		return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
	}, [scan]);
	const visibleArtifacts = useMemo(() => {
		const all = scan?.artifacts ?? [];
		const byKind = kindFilter === null ? all : all.filter(a => (a.kind || "—") === kindFilter);
		return needle
			? byKind.filter(a => `${a.title} ${a.dir} ${a.kind} ${a.renderer}`.toLowerCase().includes(needle))
			: byKind;
	}, [scan, kindFilter, needle]);

	if (!cwd) {
		return (
			<div className="gui-pane-tab-empty">
				<span className="gui-pane-tab-empty-icon">
					<Icon name="stack" />
				</span>
				<p className="gui-pane-tab-empty-title">{t("settings.selectSession")}</p>
				<p className="gui-pane-tab-empty-hint">{t("tools.artifactsEmptyHint")}</p>
			</div>
		);
	}

	if (selected) {
		return (
			<div className="gui-art-viewer">
				<div className="gui-art-viewer-bar">
					<button
						type="button"
						className="gui-btn gui-btn-icon"
						title={t("tools.backArtifacts")}
						onClick={() => {
							setSelected(null);
							clear();
						}}
					>
						<ArrowLeft size={13} />
					</button>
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
				<div className="gui-art-viewer-body">
					<ArtifactEntryView artifact={selected} content={content} contentError={contentError} />
				</div>
			</div>
		);
	}

	return (
		<div className="gui-art-root">
			<section className="gui-art-section" aria-label={t("tools.artifactsSessionTitle")}>
				<div className="gui-art-section-head">
					<span className="gui-group-label">{t("tools.artifactsSessionTitle")}</span>
					{visibleSessionFiles.length > 0 && (
						<span className="gui-art-section-count">{visibleSessionFiles.length}</span>
					)}
				</div>
				{visibleSessionFiles.length === 0 ? (
					<div className="gui-pane-tab-empty gui-art-session-empty">
						<span className="gui-pane-tab-empty-icon">
							<Icon name="stack" />
						</span>
						<p className="gui-pane-tab-empty-title">{t("tools.artifactsSessionEmpty")}</p>
						<p className="gui-pane-tab-empty-hint">{t("tools.artifactsSessionEmptyHint")}</p>
					</div>
				) : (
					<ul className="gui-art-session-list">
						{visibleSessionFiles.map(file => {
							const badge = extBadge(file.path);
							const row = (
								<>
									<span className="gui-art-session-badge" aria-hidden="true">
										{badge || "•"}
									</span>
									<span className="gui-art-session-main">
										<span className="gui-art-session-name" title={file.path}>
											{baseName(file.path)}
										</span>
										<span className="gui-art-session-path" title={file.path}>
											{file.path}
										</span>
									</span>
									{file.hasDiff && (file.added > 0 || file.removed > 0) && (
										<span className="gui-art-session-stats">
											{file.added > 0 && <span className="gui-art-stat-add">+{file.added}</span>}
											{file.removed > 0 && <span className="gui-art-stat-remove">−{file.removed}</span>}
										</span>
									)}
								</>
							);
							return (
								<li key={file.path}>
									{onOpenFile ? (
										<button
											type="button"
											className="gui-art-session-row"
											onClick={() => onOpenFile(file.path)}
										>
											{row}
										</button>
									) : (
										<div className="gui-art-session-row gui-art-session-row--static">{row}</div>
									)}
								</li>
							);
						})}
					</ul>
				)}
			</section>

			<section className="gui-art-section gui-art-library" aria-label={t("tools.artifactsLibraryTitle")}>
				<div className="gui-art-section-head">
					<span className="gui-group-label">{t("tools.artifactsLibraryTitle")}</span>
					<button
						type="button"
						className="gui-btn gui-btn-icon"
						title={t("settings.refresh")}
						aria-label={t("settings.refresh")}
						onClick={reload}
					>
						<RefreshCw size={13} className={loading ? "gui-art-spinning" : undefined} />
					</button>
				</div>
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
					<div className="gui-art-library-scroll">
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
						{visibleArtifacts.length === 0 ? (
							<p className="gui-art-note">
								{needle ? t("general.knowledgeNoResults") : t("tools.artifactsFilterEmpty")}
							</p>
						) : (
							<div className="gui-art-cards">
								{visibleArtifacts.map(a => (
									<button
										type="button"
										key={a.dir}
										className={`gui-art-card${a.errors ? " gui-art-card--invalid" : ""}`}
										aria-disabled={a.errors ? true : undefined}
										title={a.errors ? a.errors.join("\n") : a.title}
										onClick={() => {
											if (a.errors) return;
											openArtifact(a);
										}}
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
					</div>
				)}
				{(onBrowseFolder || onOpenLibrary) && (
					<div className="gui-art-browse-row">
						{onBrowseFolder && (
							<button type="button" className="gui-link" onClick={onBrowseFolder}>
								{t("tools.artifactsBrowseFolder")}
							</button>
						)}
						{onOpenLibrary && (
							<button type="button" className="gui-link" onClick={() => onOpenLibrary()}>
								{t("tools.artifactsBrowseAll", { count: String(scan?.artifacts.length ?? 0) })}
							</button>
						)}
					</div>
				)}
			</section>
		</div>
	);
}

export type { ArtifactRow } from "@musepi/client-core/src/lib/artifact-index";

/** Slot adapter: the panel.tab.artifacts seat → ArtifactsPanel with the
 *  host's artifacts channel (session files + reveal actions). */
export default function ArtifactsPanelPage({ rpc, cwd, artifacts }: SlotComponentProps): ReactNode {
	return (
		<ArtifactsPanel
			rpc={rpc ?? null}
			cwd={cwd}
			sessionFiles={artifacts?.sessionFiles}
			onOpenFile={artifacts?.onOpenFile}
			onBrowseFolder={artifacts?.onBrowseFolder}
			onOpenLibrary={artifacts?.onOpenLibrary}
		/>
	);
}
