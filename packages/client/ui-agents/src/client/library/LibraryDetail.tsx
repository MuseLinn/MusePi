import type { RpcClient, TranslationKey } from "@musepi/client-core";
import { Markdown, t } from "@musepi/client-core";
import { AppDocumentView } from "@musepi/client-core/src/components/app-document-view";
import { useConfirm, usePrompt } from "@musepi/client-core/src/lib/prompt-dialog";
import { Icon } from "@musepi/client-ui-primitives";
import { MenuPopup } from "@musepi/client-ui-primitives/client";
import type {
	LibraryApp,
	LibraryAppRevisionMeta,
	LibraryItem,
	LibraryReadFileResult,
	LibraryReadResult,
} from "@musepi/library";
import { Check } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import {
	type AppInstallBridge,
	type AppInstallController,
	appInstallErrorKey,
	useAppInstallController,
} from "./app-install";
import {
	libraryAppRemove,
	libraryAppRename,
	libraryAppSave,
	libraryAppSetPinnedRev,
	libraryAppUpdate,
	libraryRead,
} from "./library-api";
import "../library.css";
import {
	libraryCategoryLabelKey,
	libraryFileExt,
	libraryFormatBytes,
	libraryItemIcon,
	libraryItemTime,
	libraryOwnerColor,
	libraryOwnerInitial,
	libraryOwnerLabel,
	libraryTimeAgo,
} from "./library-meta";

/**
 * `LibraryDetail` — the one viewer for every resource-library item: apps
 * (version history, pinning, update/rename/delete, install + desktop bridge),
 * workbench artifacts (save/update as app), files (text/markdown/image/audio/
 * video), boards (summary + open) and skills (approval state).
 *
 * Shared by the global Library page (W476) and the bot surfaces (W477). The
 * component owns reading (`library.read`) and its item-level actions; the
 * host owns the list, selection and post-mutation refresh via `onChanged`.
 * Notes about the renderer: the app/artifact document view lives in
 * `LibraryDocumentView` below with the W474 `AppDocumentView` semantics
 * (html/deck-html → sandboxed iframe srcdoc, markdown → Markdown, source →
 * pre); when the shared `AppDocumentView` lands, this internal view can swap
 * to it without changing the detail API.
 */
export interface LibraryDetailProps {
	rpc: RpcClient;
	item: LibraryItem;
	/** Linked app for an artifact's source (from the host's list), when one exists. */
	linkedApp?: LibraryItem | null;
	/** Called after any mutation so the host reloads the list and counts. */
	onChanged?(): void | Promise<void>;
	/** Called after the app is removed so the host clears its selection. */
	onRemoved?(id: string): void;
	/** Open another app by id (after save / open linked app). Defaults to the global event. */
	onOpenApp?(appId: string): void;
	/** Open a board; defaults to dispatching `musepi-open-board`. */
	onOpenBoard?(boardId: string, title: string): void;
	/** Show a back button to the host's list (bot panel / dialog hosts). */
	onBack?(): void;
	/** bot id recorded when saving this artifact as an app (bot-scoped hosts). */
	saveBotId?: string;
	/** Desktop install/desktop bridge override (tests); defaults to window.electronAPI?.appInstall. */
	appInstall?: AppInstallBridge | null;
	/** Shared install controller from the host (keeps card badges and the viewer in sync). */
	install?: AppInstallController;
	/** Routing for the item's own notices; when omitted the detail shows a local notice bar. */
	onNotice?(tone: "ok" | "err", text: string): void;
	/** Extra trailing actions (host-specific). */
	extraActions?: ReactNode;
	className?: string;
}

const zeroApp = (): LibraryApp | null => null;

function errorText(error: unknown): string {
	if (error instanceof Error) return error.message;
	if (typeof error === "string") return error;
	return error == null ? "" : String(error);
}

async function attempt<T>(fn: () => Promise<T>): Promise<{ value?: T; error?: string }> {
	try {
		return { value: await fn() };
	} catch (error) {
		return { error: errorText(error) };
	}
}

function bridgeErrorKey(code: string): TranslationKey | null {
	return appInstallErrorKey(code);
}

/**
 * App / artifact document surface: the shared W474 `AppDocumentView`
 * (html/deck-html → sandboxed iframe srcdoc, markdown → Markdown, source →
 * pre) seated in the library's framed surface. `data-library-renderer`
 * stays on the wrapper for probes/tests.
 */
function LibraryDocumentView({
	renderer,
	content,
	title,
	truncated,
}: {
	renderer: string;
	content: string;
	title: string;
	truncated?: boolean;
}): ReactNode {
	const live = renderer === "html" || renderer === "deck-html";
	return (
		<div className="gui-lib-doc" data-library-renderer={renderer}>
			{truncated && <div className="gui-lib-note">{t("tools.libraryTruncated")}</div>}
			<div className={`gui-lib-doc-surface${live ? " gui-lib-doc-surface--live" : ""}`}>
				<AppDocumentView renderer={renderer} content={content} title={title} />
			</div>
		</div>
	);
}

function LibraryLoading(): ReactNode {
	return (
		<div className="gui-lib-skeleton" aria-hidden="true">
			<span className="gui-lib-skeleton-line gui-lib-skeleton-line--wide" />
			<span className="gui-lib-skeleton-line" />
			<span className="gui-lib-skeleton-block" />
		</div>
	);
}

function LibraryErrorBlock({ message, onRetry }: { message: string; onRetry(): void }): ReactNode {
	return (
		<div className="gui-lib-detail-state gui-lib-detail-state--error" role="alert">
			<Icon name="error-warning" className="gui-lib-detail-state-icon" aria-hidden="true" />
			<p className="gui-lib-detail-state-text">{message}</p>
			<button type="button" className="gui-lib-act" onClick={onRetry}>
				{t("tools.libraryRetry")}
			</button>
		</div>
	);
}

function LibraryErrorList({ errors }: { errors: string[] }): ReactNode {
	return (
		<div className="gui-lib-errors" role="alert">
			<div className="gui-lib-errors-head">
				<Icon name="error-warning" aria-hidden="true" />
				<span>{t("tools.libraryBadgeInvalid")}</span>
			</div>
			<ul className="gui-lib-errors-list">
				{errors.map((error, index) => (
					<li key={`${index}-${error}`}>{error}</li>
				))}
			</ul>
		</div>
	);
}

function LibraryFileBody({ item, read }: { item: LibraryItem; read: LibraryReadFileResult }): ReactNode {
	if (read.error) {
		return (
			<div className="gui-lib-detail-state">
				<Icon name="error-warning" className="gui-lib-detail-state-icon" aria-hidden="true" />
				<p className="gui-lib-detail-state-text">{read.error}</p>
			</div>
		);
	}
	if (read.tooLarge) {
		return (
			<div className="gui-lib-detail-state" data-library-file-state="too-large">
				<Icon name="file-search" className="gui-lib-detail-state-icon" aria-hidden="true" />
				<p className="gui-lib-detail-state-text">{t("tools.libraryFileTooLarge")}</p>
			</div>
		);
	}
	if (read.dataUrl) {
		if (item.category === "image") {
			return (
				<div className="gui-lib-media">
					<img className="gui-lib-media-img" src={read.dataUrl} alt={item.title} />
				</div>
			);
		}
		if (item.category === "video") {
			return (
				<div className="gui-lib-media" data-library-file-state="video">
					<video className="gui-lib-media-video" controls src={read.dataUrl} />
				</div>
			);
		}
		if (item.category === "audio") {
			return (
				<div className="gui-lib-audio" data-library-file-state="audio">
					<span className="gui-lib-audio-icon" aria-hidden="true">
						<Icon name="file-music" />
					</span>
					<audio className="gui-lib-audio-player" controls src={read.dataUrl} />
				</div>
			);
		}
	}
	if (read.text !== undefined) {
		const ext = libraryFileExt(item);
		if (ext === "md" || ext === "markdown") {
			return (
				<div className="gui-lib-markdown" data-library-file-state="markdown">
					<Markdown text={read.text} />
				</div>
			);
		}
		return (
			<pre className="gui-lib-source" data-library-file-state="text">
				{read.text}
			</pre>
		);
	}
	return (
		<div className="gui-lib-detail-state" data-library-file-state="none">
			<Icon name="file-copy-2" className="gui-lib-detail-state-icon" aria-hidden="true" />
			<p className="gui-lib-detail-state-text">{t("tools.libraryFileNoPreview")}</p>
		</div>
	);
}

export function LibraryDetail({
	rpc,
	item,
	linkedApp = null,
	onChanged,
	onRemoved,
	onOpenApp,
	onOpenBoard,
	onBack,
	saveBotId,
	appInstall,
	install,
	onNotice,
	extraActions,
	className,
}: LibraryDetailProps): ReactNode {
	const { prompt } = usePrompt();
	const { confirm } = useConfirm();
	const ownInstall = useAppInstallController(install !== undefined ? null : appInstall);
	const controller = install ?? ownInstall;

	const [read, setRead] = useState<LibraryReadResult | null>(null);
	const [loading, setLoading] = useState(item.kind !== "board" && item.kind !== "skill");
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
	const [versionOpen, setVersionOpen] = useState(false);
	const [moreOpen, setMoreOpen] = useState(false);
	const [busy, setBusy] = useState<string | null>(null);
	const [removed, setRemoved] = useState(false);
	const [linkedVersion, setLinkedVersion] = useState<number | null>(null);
	const versionBtnRef = useRef<HTMLButtonElement | null>(null);
	const moreBtnRef = useRef<HTMLButtonElement | null>(null);
	const readSeq = useRef(0);

	const openRevKey = item.kind === "app" ? item.app?.openRev : undefined;
	const loadRead = useCallback(async (): Promise<LibraryReadResult | null> => {
		if (item.kind === "board" || item.kind === "skill") {
			setRead(null);
			setError(null);
			setLoading(false);
			return null;
		}
		const seq = ++readSeq.current;
		setLoading(true);
		setError(null);
		try {
			const result = await libraryRead(rpc, { id: item.id });
			if (seq !== readSeq.current) return null;
			setRead(result);
			setLoading(false);
			return result;
		} catch (err) {
			if (seq !== readSeq.current) return null;
			setRead(null);
			setError(errorText(err));
			setLoading(false);
			return null;
		}
	}, [rpc, item.id, item.kind]);

	useEffect(() => {
		setNotice(null);
		setVersionOpen(false);
		setMoreOpen(false);
		setBusy(null);
		setRemoved(false);
		setLinkedVersion(null);
	}, [item.id, linkedApp?.id]);

	useEffect(() => {
		void loadRead();
		return () => {
			readSeq.current++;
		};
	}, [loadRead, openRevKey]);

	const notify = (tone: "ok" | "err", text: string): void => {
		if (onNotice) onNotice(tone, text);
		else setNotice({ tone, text });
	};
	const fail = (errorCode?: string): void => {
		notify(
			"err",
			errorCode ? t("tools.libraryActionFailed", { error: errorCode }) : t("tools.libraryActionFailedPlain"),
		);
	};
	const failBridge = (code: string): void => {
		const key = bridgeErrorKey(code);
		notify("err", key ? t(key) : t("tools.libraryActionFailed", { error: code }));
	};
	const refreshHost = async (): Promise<void> => {
		try {
			await onChanged?.();
		} catch {
			// The host owns its reload errors; the detail's own read already reflects the change.
		}
	};

	const app: LibraryApp | null = read?.kind === "app" ? read.app : zeroApp();
	const itemNow: LibraryItem = read?.kind === "app" ? read.item : read?.kind === "artifact" ? read.item : item;
	const appId = item.kind === "app" ? (app?.id ?? item.app?.appId ?? item.id.replace(/^app:/, "")) : null;
	const installed = appId ? controller.installed.has(appId) : false;
	const onDesktop = appId ? controller.desktop.has(appId) : false;
	const title = app?.name ?? itemNow.title;
	const latestRev = app?.rev ?? item.app?.rev ?? 0;
	const pinnedRev = app?.pinnedRev ?? item.app?.pinnedRev ?? null;
	const isPinned = pinnedRev !== null && pinnedRev !== undefined;
	const openRev = read?.kind === "app" ? read.rev : (pinnedRev ?? latestRev);
	const revisions: LibraryAppRevisionMeta[] = app?.revisions ?? [];
	const owner = libraryOwnerLabel(itemNow);
	const ownerColor = libraryOwnerColor(itemNow);
	const ownerInitial = libraryOwnerInitial(itemNow);
	const ago = libraryTimeAgo(libraryItemTime(itemNow));
	const icon = libraryItemIcon(itemNow);
	const tileTone = itemNow.kind === "app" ? "app" : itemNow.category;
	const invalid = (itemNow.errors?.length ?? 0) > 0;
	const artifactRef = itemNow.artifact;
	const linkedAppId = linkedApp?.app?.appId ?? (linkedApp?.id?.startsWith("app:") ? linkedApp.id.slice(4) : null);
	const linkedRev = linkedVersion ?? linkedApp?.app?.openRev ?? linkedApp?.app?.rev ?? 0;
	const ext = itemNow.kind === "file" ? libraryFileExt(itemNow) : "";

	const selectVersion = async (rev: number | null): Promise<void> => {
		if (!app || busy) {
			setVersionOpen(false);
			return;
		}
		setVersionOpen(false);
		if ((pinnedRev ?? null) === rev) return;
		setBusy("pin");
		const result = await attempt(() => libraryAppSetPinnedRev(rpc, { id: app.id, rev }));
		if (result.error) {
			setBusy(null);
			fail(result.error);
			return;
		}
		await loadRead();
		setBusy(null);
		await refreshHost();
	};

	const updateApp = async (): Promise<void> => {
		setMoreOpen(false);
		if (!app || busy) return;
		setBusy("update");
		const result = await attempt(() => libraryAppUpdate(rpc, { id: app.id }));
		setBusy(null);
		if (result.error || !result.value) {
			fail(result.error);
			return;
		}
		const next = result.value.app;
		notify("ok", t("tools.libraryUpdatedToVersion", { n: next.rev + 1 }));
		await loadRead();
		await refreshHost();
	};

	const renameApp = async (): Promise<void> => {
		setMoreOpen(false);
		if (!app || busy) return;
		const nextName = await prompt({
			title: t("tools.libraryRenameTitle"),
			defaultValue: app.name,
			placeholder: t("tools.libraryRenamePlaceholder"),
		});
		if (nextName === null) return;
		const name = nextName.trim();
		if (!name || name === app.name) return;
		setBusy("rename");
		const result = await attempt(() => libraryAppRename(rpc, { id: app.id, name }));
		setBusy(null);
		if (result.error) {
			fail(result.error);
			return;
		}
		await loadRead();
		await refreshHost();
	};

	const removeApp = async (): Promise<void> => {
		setMoreOpen(false);
		if (!app || busy) return;
		const ok = await confirm(t("tools.libraryDeleteTitle"), t("tools.libraryDeleteOk"), {
			destructive: true,
			body: t("tools.libraryDeleteBody", { name: app.name }),
		});
		if (!ok) return;
		setBusy("remove");
		const result = await attempt(() => libraryAppRemove(rpc, { id: app.id }));
		setBusy(null);
		if (result.error) {
			fail(result.error);
			return;
		}
		setRemoved(true);
		onRemoved?.(item.id);
		await refreshHost();
	};

	const saveAsApp = async (): Promise<void> => {
		if (item.kind !== "artifact" || !artifactRef || busy || invalid) return;
		setBusy("save");
		const result = await attempt(() =>
			libraryAppSave(rpc, {
				cwd: artifactRef.cwd,
				dir: artifactRef.dir,
				name: item.title,
				...(item.description ? { description: item.description } : {}),
				...(saveBotId ? { botId: saveBotId } : {}),
			}),
		);
		setBusy(null);
		if (result.error || !result.value) {
			fail(result.error);
			return;
		}
		const { app: saved, created } = result.value;
		notify("ok", t(created ? "tools.librarySavedAsVersion" : "tools.libraryUpdatedToVersion", { n: saved.rev + 1 }));
		await refreshHost();
		if (onOpenApp) onOpenApp(saved.id);
	};

	const openLinkedApp = (id: string): void => {
		if (onOpenApp) onOpenApp(id);
		else window.dispatchEvent(new CustomEvent("musepi-open-library", { detail: { id: `app:${id}` } }));
	};

	const updateLinkedApp = async (id: string): Promise<void> => {
		if (busy) return;
		setBusy("update");
		const result = await attempt(() => libraryAppUpdate(rpc, { id }));
		setBusy(null);
		if (result.error || !result.value) {
			fail(result.error);
			return;
		}
		const next = result.value.app;
		setLinkedVersion(next.rev);
		notify("ok", t("tools.libraryUpdatedToVersion", { n: next.rev + 1 }));
		await refreshHost();
	};

	const runInstallAction = async (kind: "install" | "uninstall" | "addDesktop" | "removeDesktop"): Promise<void> => {
		if (!appId || busy) return;
		const appName = app?.name ?? title;
		setBusy(kind);
		const err =
			kind === "install"
				? await controller.install(appId, appName)
				: kind === "uninstall"
					? await controller.uninstall(appId)
					: kind === "addDesktop"
						? await controller.addToDesktop(appId, appName)
						: await controller.removeFromDesktop(appId);
		setBusy(null);
		if (err) {
			failBridge(err);
			return;
		}
		notify(
			"ok",
			t(
				kind === "install"
					? "tools.libraryInstalled"
					: kind === "uninstall"
						? "tools.libraryUninstalled"
						: kind === "addDesktop"
							? "tools.libraryAddedDesktop"
							: "tools.libraryRemovedDesktop",
			),
		);
	};

	const openWindow = async (): Promise<void> => {
		if (!appId || busy || read?.kind !== "app") return;
		setBusy("open-window");
		const err = await controller.openWindow({
			appId,
			name: read.app.name,
			...(read.title ? { title: read.title } : {}),
			renderer: read.renderer,
			...(read.artifactKind ? { artifactKind: read.artifactKind } : {}),
			content: read.content,
			rev: read.rev,
			versionCount: read.app.revisions.length,
		});
		setBusy(null);
		if (err) failBridge(err);
	};

	const openBoard = (): void => {
		const boardId = item.board?.boardId ?? item.id.replace(/^board:/, "");
		if (onOpenBoard) onOpenBoard(boardId, item.title);
		else window.dispatchEvent(new CustomEvent("musepi-open-board", { detail: { id: boardId, title: item.title } }));
	};

	const visibleNotice = onNotice ? null : notice;

	const body = (): ReactNode => {
		if (removed) {
			return (
				<div className="gui-lib-detail-state" data-library-detail-state="removed">
					<Icon name="archive-stack" className="gui-lib-detail-state-icon" aria-hidden="true" />
					<p className="gui-lib-detail-state-text">{t("tools.libraryRemoved", { name: app?.name ?? title })}</p>
				</div>
			);
		}
		if (item.kind === "board") {
			const cards = item.board?.widgetCount ?? 0;
			return (
				<div className="gui-lib-summary" data-library-detail-state="board">
					<div className="gui-lib-stat">
						<span className="gui-lib-stat-value">{cards}</span>
						<span className="gui-lib-stat-label">{t("tools.libraryBoardCardsLabel")}</span>
					</div>
					{item.description && <p className="gui-lib-lead">{item.description}</p>}
				</div>
			);
		}
		if (item.kind === "skill") {
			const state = item.skill?.state === "approved" ? "approved" : "pending";
			return (
				<div className="gui-lib-summary gui-lib-summary--skill" data-library-detail-state="skill">
					<span className={`gui-lib-skill-badge gui-lib-skill-badge--${state}`}>
						<Icon name={state === "approved" ? "shield-check" : "hourglass-fill"} aria-hidden="true" />
						{state === "approved" ? t("tools.librarySkillApproved") : t("tools.librarySkillPending")}
					</span>
				</div>
			);
		}
		if (loading) return <LibraryLoading />;
		if (error)
			return (
				<LibraryErrorBlock
					message={`${t("tools.libraryDetailError")} · ${error}`}
					onRetry={() => void loadRead()}
				/>
			);
		if (read?.kind === "app") {
			return (
				<LibraryDocumentView
					renderer={read.renderer}
					content={read.content}
					title={title}
					truncated={read.truncated}
				/>
			);
		}
		if (read?.kind === "artifact") {
			const errors = [...(item.errors ?? []), ...(read.error ? [read.error] : [])];
			if (errors.length > 0) return <LibraryErrorList errors={errors} />;
			if (read.content !== undefined) {
				return (
					<LibraryDocumentView
						renderer={read.renderer ?? artifactRef?.renderer ?? ""}
						content={read.content}
						title={title}
						truncated={read.truncated}
					/>
				);
			}
			return (
				<div className="gui-lib-detail-state">
					<p className="gui-lib-detail-state-text">{t("tools.libraryFileNoPreview")}</p>
				</div>
			);
		}
		if (read?.kind === "file") return <LibraryFileBody item={item} read={read} />;
		if (read?.kind === "unsupported") {
			return (
				<div className="gui-lib-detail-state">
					<p className="gui-lib-detail-state-text">{t("tools.libraryFileNoPreview")}</p>
				</div>
			);
		}
		return null;
	};

	const showVersionButton = item.kind === "app" && !removed;

	return (
		<div
			className={`gui-lib-detail${className ? ` ${className}` : ""}`}
			data-library-detail={item.id}
			data-library-detail-kind={item.kind}
		>
			<header className="gui-lib-detail-head">
				{onBack && (
					<button
						type="button"
						className="gui-lib-back"
						onClick={onBack}
						aria-label={t("settings.back")}
						title={t("settings.back")}
					>
						<Icon name="arrow-left" aria-hidden="true" />
					</button>
				)}
				<span className={`gui-lib-tile gui-lib-tile--${tileTone}`} aria-hidden="true">
					<Icon name={icon} />
				</span>
				<div className="gui-lib-detail-titles">
					<div className="gui-lib-detail-title-row">
						<h2 className="gui-lib-detail-title">{title}</h2>
						<span className="gui-lib-card-badges">
							<span className="gui-lib-pill gui-lib-pill--accent">
								{t(libraryCategoryLabelKey(itemNow.category))}
							</span>
							{itemNow.kind === "artifact" && !invalid && artifactRef?.kind && (
								<span className="gui-lib-pill">{artifactRef.kind}</span>
							)}
							{itemNow.kind === "artifact" && !invalid && artifactRef?.renderer && (
								<span className="gui-lib-pill gui-lib-pill--muted">{artifactRef.renderer}</span>
							)}
							{invalid && (
								<span className="gui-lib-pill gui-lib-pill--danger">{t("tools.libraryBadgeInvalid")}</span>
							)}
							{itemNow.kind === "file" && itemNow.file?.scope === "memory" && (
								<span className="gui-lib-pill gui-lib-pill--accent">{t("tools.libraryBadgeMemory")}</span>
							)}
							{itemNow.kind === "file" && ext && <span className="gui-lib-pill gui-lib-pill--muted">{ext}</span>}
							{itemNow.kind === "board" && item.board?.builtin && (
								<span className="gui-lib-pill">{t("tools.libraryBoardBuiltin")}</span>
							)}
							{item.kind === "app" && installed && (
								<span className="gui-lib-pill gui-lib-pill--ok">{t("tools.libraryBadgeInstalled")}</span>
							)}
							{item.kind === "app" && onDesktop && (
								<span className="gui-lib-pill gui-lib-pill--desktop">{t("tools.libraryBadgeDesktop")}</span>
							)}
						</span>
					</div>
					<div className="gui-lib-detail-meta">
						{owner && (
							<span className="gui-lib-detail-owner">
								<span
									className="gui-lib-owner-dot"
									aria-hidden="true"
									style={ownerColor ? { background: ownerColor } : undefined}
								>
									{ownerInitial}
								</span>
								<span>{owner}</span>
							</span>
						)}
						{ago && (
							<>
								{owner && (
									<span className="gui-lib-meta-dot" aria-hidden="true">
										·
									</span>
								)}
								<span>{ago}</span>
							</>
						)}
						{itemNow.kind === "file" && itemNow.file?.size !== undefined && (
							<>
								{(owner || ago) && (
									<span className="gui-lib-meta-dot" aria-hidden="true">
										·
									</span>
								)}
								<span>{libraryFormatBytes(itemNow.file.size)}</span>
							</>
						)}
					</div>
				</div>
			</header>

			{!removed && (
				<div className="gui-lib-detail-actions" data-library-actions="">
					{showVersionButton && (
						<button
							ref={versionBtnRef}
							type="button"
							className="gui-lib-act gui-lib-version-btn"
							aria-haspopup="menu"
							aria-expanded={versionOpen}
							aria-label={t("tools.libraryVersions")}
							disabled={!app || busy !== null}
							data-library-version-button=""
							data-library-pinned={isPinned ? "true" : "false"}
							onClick={() => setVersionOpen(o => !o)}
						>
							{isPinned && <Icon name="pushpin-2-fill" className="gui-lib-act-glyph" aria-hidden="true" />}
							<span>
								{isPinned
									? t("tools.libraryVersionPinned", { version: openRev + 1 })
									: t("tools.libraryVersionLatest", { version: openRev + 1 })}
							</span>
							<Icon name="arrow-down-s" className="gui-lib-act-caret" aria-hidden="true" />
						</button>
					)}
					{item.kind === "app" && appId && controller.capabilities.openWindow && (
						<button
							type="button"
							className="gui-lib-act"
							data-library-action="open-window"
							disabled={busy !== null || read?.kind !== "app"}
							onClick={() => void openWindow()}
						>
							<Icon name="picture-in-picture-2" className="gui-lib-act-glyph" aria-hidden="true" />
							<span>{t("tools.libraryOpenWindow")}</span>
						</button>
					)}
					{item.kind === "app" && appId && controller.available && (
						<>
							{(installed ? controller.capabilities.uninstall : controller.capabilities.install) && (
								<button
									type="button"
									className="gui-lib-act"
									data-library-action={installed ? "uninstall" : "install"}
									disabled={busy !== null}
									onClick={() => void runInstallAction(installed ? "uninstall" : "install")}
								>
									<Icon
										name={installed ? "inbox-unarchive" : "download-cloud"}
										className="gui-lib-act-glyph"
										aria-hidden="true"
									/>
									<span>{installed ? t("tools.libraryUninstall") : t("tools.libraryInstall")}</span>
								</button>
							)}
							{controller.canDesktop &&
								(onDesktop
									? controller.capabilities.removeFromDesktop
									: controller.capabilities.addToDesktop) && (
									<button
										type="button"
										className="gui-lib-act"
										data-library-action={onDesktop ? "remove-desktop" : "add-desktop"}
										disabled={busy !== null}
										onClick={() => void runInstallAction(onDesktop ? "removeDesktop" : "addDesktop")}
									>
										<Icon name="home-office" className="gui-lib-act-glyph" aria-hidden="true" />
										<span>{onDesktop ? t("tools.libraryRemoveDesktop") : t("tools.libraryAddDesktop")}</span>
									</button>
								)}
						</>
					)}
					{item.kind === "app" && (
						<button
							ref={moreBtnRef}
							type="button"
							className="gui-lib-act gui-lib-act--icon gui-lib-more-btn"
							aria-haspopup="menu"
							aria-expanded={moreOpen}
							aria-label={t("tools.libraryMore")}
							title={t("tools.libraryMore")}
							data-library-action="more"
							disabled={!app || busy !== null}
							onClick={() => setMoreOpen(o => !o)}
						>
							<Icon name="more-2-fill" className="gui-lib-act-glyph" aria-hidden="true" />
						</button>
					)}
					{item.kind === "artifact" && linkedAppId ? (
						<>
							<span className="gui-lib-linked" data-library-linked-app="">
								<span className="gui-lib-pill gui-lib-pill--ok">
									{t("tools.librarySavedAsApp", { n: linkedRev + 1 })}
								</span>
							</span>
							<button
								type="button"
								className="gui-lib-act"
								data-library-action="open-linked-app"
								onClick={() => openLinkedApp(linkedAppId)}
							>
								<span>{t("tools.libraryOpenApp")}</span>
							</button>
							<button
								type="button"
								className="gui-lib-act"
								data-library-action="update-linked-app"
								disabled={busy !== null}
								onClick={() => void updateLinkedApp(linkedAppId)}
							>
								<span>{t("tools.libraryUpdateVersion")}</span>
							</button>
						</>
					) : item.kind === "artifact" && artifactRef ? (
						<button
							type="button"
							className="gui-lib-act gui-lib-act--primary"
							data-library-action="save-as-app"
							disabled={busy !== null || invalid || loading}
							onClick={() => void saveAsApp()}
						>
							<Icon name="apps-2-ai" className="gui-lib-act-glyph" aria-hidden="true" />
							<span>{t("tools.librarySaveAsApp")}</span>
						</button>
					) : null}
					{item.kind === "board" && (
						<button
							type="button"
							className="gui-lib-act gui-lib-act--primary"
							data-library-action="open-board"
							onClick={openBoard}
						>
							<Icon name="layout-column" className="gui-lib-act-glyph" aria-hidden="true" />
							<span>{t("tools.libraryOpenBoard")}</span>
						</button>
					)}
					{extraActions}
				</div>
			)}

			{visibleNotice && (
				<div
					className={`gui-lib-toast gui-lib-toast--${visibleNotice.tone}`}
					role={visibleNotice.tone === "err" ? "alert" : "status"}
					data-library-notice={visibleNotice.tone}
				>
					<span className="gui-lib-toast-text">{visibleNotice.text}</span>
					<button
						type="button"
						className="gui-lib-toast-close"
						aria-label={t("settings.close")}
						onClick={() => setNotice(null)}
					>
						<Icon name="close" aria-hidden="true" />
					</button>
				</div>
			)}

			<div className="gui-lib-detail-body" data-library-detail-body="">
				{body()}
			</div>

			{item.kind === "app" && (
				<>
					<MenuPopup
						open={versionOpen}
						className="gui-lib-menu"
						material={false}
						flipMode="overflow"
						portal
						anchor={versionBtnRef.current}
						align="left"
						onOpenChange={setVersionOpen}
					>
						<div className="gui-lib-menu-title">{t("tools.libraryVersions")}</div>
						<button
							type="button"
							role="menuitemradio"
							aria-checked={!isPinned}
							className={`gui-lib-menu-item${!isPinned ? " gui-lib-menu-item--on" : ""}`}
							data-library-version="latest"
							onClick={() => void selectVersion(null)}
						>
							<span className="gui-lib-menu-check" aria-hidden="true">
								{!isPinned ? <Check size={13} /> : null}
							</span>
							<span className="gui-lib-menu-label">
								{t("tools.libraryVersionLatest", { version: latestRev + 1 })}
							</span>
						</button>
						{[...revisions]
							.sort((a, b) => b.rev - a.rev)
							.map(rev => {
								const on = pinnedRev === rev.rev;
								return (
									<button
										key={rev.rev}
										type="button"
										role="menuitemradio"
										aria-checked={on}
										className={`gui-lib-menu-item${on ? " gui-lib-menu-item--on" : ""}`}
										data-library-version={rev.rev}
										onClick={() => void selectVersion(rev.rev)}
									>
										<span className="gui-lib-menu-check" aria-hidden="true">
											{on ? <Check size={13} /> : null}
										</span>
										<span className="gui-lib-menu-label">
											{t("tools.libraryVersionN", { n: rev.rev + 1 })}
										</span>
										<span className="gui-lib-menu-time">{libraryTimeAgo(rev.at)}</span>
									</button>
								);
							})}
					</MenuPopup>
					<MenuPopup
						open={moreOpen}
						className="gui-lib-menu gui-lib-menu--more"
						material={false}
						flipMode="overflow"
						portal
						anchor={moreBtnRef.current}
						align="right"
						onOpenChange={setMoreOpen}
					>
						<button
							type="button"
							role="menuitem"
							className="gui-lib-menu-item"
							data-library-action="rename"
							onClick={() => void renameApp()}
						>
							<span className="gui-lib-menu-label">{t("tools.libraryRename")}</span>
						</button>
						<button
							type="button"
							role="menuitem"
							className="gui-lib-menu-item"
							data-library-action="update-version"
							onClick={() => void updateApp()}
						>
							<span className="gui-lib-menu-label">{t("tools.libraryUpdateVersion")}</span>
						</button>
						<div className="gui-lib-menu-sep" role="separator" />
						<button
							type="button"
							role="menuitem"
							className="gui-lib-menu-item gui-lib-menu-item--danger"
							data-library-action="delete"
							onClick={() => void removeApp()}
						>
							<span className="gui-lib-menu-label">{t("tools.libraryDelete")}</span>
						</button>
					</MenuPopup>
				</>
			)}
		</div>
	);
}
