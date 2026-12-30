/**
 * Widget card — the visualization rendered in the transcript flow (and
 * mirrored into the GUI right-panel widget tab).
 *
 * A widget call IS the artifact. With the standalone display on
 * (`musepi-gui-widget-standalone`, default ON) the tool card renders this
 * card **in place of** its row, so the payload is drawn exactly once; with
 * it off the call keeps its inline card and this file only supplies the
 * shared `WidgetCard` chrome.
 *
 * `WidgetCard` + `WidgetFullscreen` are host-agnostic (used by the collab
 * transcript and the GUI sidebar tab alike).
 */

import { useFloatingMenu } from "@musepi/client-ui-primitives/src/client/use-floating-menu";
import type { ToolResultMessage } from "@musepi/pi-wire";
import { Check as CheckIconData, Code2 as Code2IconData, Copy as CopyIconData, Eye as EyeIconData } from "lucide";
import {
	Check,
	ChevronDown,
	ChevronRight,
	Download,
	History,
	ImageDown,
	Images,
	LoaderCircle,
	Maximize2,
	MoreHorizontal,
	X,
} from "lucide-react";
import { MorphIcon } from "morphicons/react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "../../i18n/index.js";
import { downloadBlob } from "../../lib/download";
import { InlineWidget } from "../../tool-render/tools/widget";
import type { ToolRenderHost } from "../../tool-render/types";
import { useWidgetRegistryVersion, widgetDef } from "../../widgets/registry";
import { type WidgetSource, widgetSource } from "../../widgets/source";
import { flyFrame, type MorphRect, motionDisabled } from "../image-morph";
import type { WidgetRevisionInfo } from "./artifact-revisions";

/** localStorage key for the standalone widget display. */
export const WIDGET_STANDALONE_KEY = "musepi-gui-widget-standalone";

/** True when the standalone widget display is enabled (default ON). */
export function widgetStandaloneEnabled(): boolean {
	try {
		return (localStorage.getItem(WIDGET_STANDALONE_KEY) ?? "1") !== "0";
	} catch {
		return true;
	}
}

export interface WidgetPayload {
	type: string;
	data: Record<string, unknown>;
	id?: string;
	title?: string;
}

/** A successful widget tool result as the card payload, or null when there is
 *  nothing renderable (error, no details, stale type). */
export function widgetPayloadFromResult(result: ToolResultMessage | undefined): WidgetPayload | null {
	if (!result || result.isError === true) return null;
	const details = result.details;
	if (typeof details !== "object" || details === null) return null;
	const rec = details as Record<string, unknown>;
	const type = typeof rec.type === "string" ? rec.type : "";
	if (!type || typeof rec.data !== "object" || rec.data === null) return null;
	return {
		type,
		data: rec.data as Record<string, unknown>,
		...(typeof rec.id === "string" && rec.id.length > 0 ? { id: rec.id } : {}),
		...(typeof rec.title === "string" && rec.title.length > 0 ? { title: rec.title } : {}),
	};
}

/**
 * Latest successful widget payload across session entries — the GUI right
 * panel's persistent widget tab mirrors the most recent visualization.
 */
export function latestWidgetFromEntries(entries: readonly unknown[]): WidgetPayload | null {
	let found: WidgetPayload | null = null;
	for (const entry of entries) {
		if (typeof entry !== "object" || entry === null) continue;
		const rec = entry as { type?: unknown; message?: unknown };
		if (rec.type !== "message") continue;
		const msg = rec.message as { role?: unknown; toolName?: unknown; details?: unknown; isError?: unknown } | null;
		if (!msg || typeof msg !== "object" || msg.role !== "toolResult") continue;
		if (msg.isError === true) continue;
		const details = msg.details;
		if (typeof details !== "object" || details === null) continue;
		const d = details as Record<string, unknown>;
		if (msg.toolName === "widget") {
			const type = typeof d.type === "string" ? d.type : "";
			if (!type || typeof d.data !== "object" || d.data === null) continue;
			found = {
				type,
				data: d.data as Record<string, unknown>,
				...(typeof d.id === "string" && d.id.length > 0 ? { id: d.id } : {}),
				...(typeof d.title === "string" && d.title.length > 0 ? { title: d.title } : {}),
			};
		} else if (msg.toolName === "run_code") {
			if (Array.isArray(d.widgets)) {
				for (const w of d.widgets) {
					if (typeof w !== "object" || w === null) continue;
					const rec = w as Record<string, unknown>;
					const type = typeof rec.type === "string" ? rec.type : "";
					if (!type || typeof rec.data !== "object" || rec.data === null) continue;
					found = {
						type,
						data: rec.data as Record<string, unknown>,
						...(typeof rec.id === "string" && rec.id.length > 0 ? { id: rec.id } : {}),
						...(typeof rec.title === "string" && rec.title.length > 0 ? { title: rec.title } : {}),
					};
				}
			}
			if (Array.isArray(d.subCalls)) {
				for (const subRaw of d.subCalls) {
					if (typeof subRaw !== "object" || subRaw === null) continue;
					const sub = subRaw as { name?: unknown; result?: unknown };
					if (sub.name !== "widget" || typeof sub.result !== "object" || sub.result === null) continue;
					const subRes = sub.result as { isError?: unknown; details?: unknown };
					if (subRes.isError === true || typeof subRes.details !== "object" || subRes.details === null) continue;
					const sd = subRes.details as Record<string, unknown>;
					const type = typeof sd.type === "string" ? sd.type : "";
					if (!type || typeof sd.data !== "object" || sd.data === null) continue;
					found = {
						type,
						data: sd.data as Record<string, unknown>,
						...(typeof sd.id === "string" && sd.id.length > 0 ? { id: sd.id } : {}),
						...(typeof sd.title === "string" && sd.title.length > 0 ? { title: sd.title } : {}),
					};
				}
			}
		}
	}
	return found;
}

/** Fullscreen overlay for a widget (Esc / ✕ closes). */
export function WidgetFullscreen({
	payload,
	host,
	rasterizeCard,
	originRect,
	onClose,
}: {
	payload: WidgetPayload;
	host?: ToolRenderHost;
	/** The host's card capture, threaded so the fullscreen view keeps the same
	 *  annotation entry the inline card has. */
	rasterizeCard?: (element: HTMLElement) => Promise<Blob | null>;
	/** The card's rect at request time: the overlay flies out of it and back
	 *  into it (一镜到底), falling back to a plain mount when it is gone. */
	originRect?(): MorphRect | null;
	onClose(): void;
}): ReactNode {
	const bodyRef = useRef<HTMLDivElement | null>(null);
	const closingRef = useRef(false);
	const openAnimRef = useRef<Animation | null>(null);
	// Latest originRect callback, read through a ref so neither flight depends
	// on its identity: WidgetCard passes a fresh closure every render, and
	// keying the open flight on it restarted the FLIP on every parent
	// re-render — the panel visibly jumped back to the card and re-flew
	// (闪屏) for as long as the transcript kept updating. The image lightbox
	// avoids the same trap by capturing the rect value at open time.
	const originRectRef = useRef(originRect);
	useEffect(() => {
		originRectRef.current = originRect;
	}, [originRect]);
	// True while the panel is flying between the card and the viewport.
	const [flying, setFlying] = useState(false);
	// Whether an open shared-element flight played (drives synchronized
	// backdrop & chrome choreography matching ImageLightbox).
	const [morphActive, setMorphActive] = useState(false);
	// True during the reverse close flight so backdrop and close button fade
	// out smoothly in lockstep with the shrinking card.
	const [closing, setClosing] = useState(false);

	// Open flight: the panel is already laid out at its final size, so fly it
	// FROM the card's rect (FLIP). Layout effect, so the un-morphed panel never
	// paints.
	// Mount-only (empty deps): the ref's initial value is the opening render's
	// callback, i.e. the card rect at request time — later parent re-renders
	// supply fresh closures but must not re-fly the panel.
	useLayoutEffect(() => {
		const body = bodyRef.current;
		const origin = originRectRef.current?.() ?? null;
		if (!body || !origin || motionDisabled()) return;
		const anim = flyFrame(body, origin, body.getBoundingClientRect());
		if (!anim) return;
		openAnimRef.current = anim;
		setMorphActive(true);
		setFlying(true);
		anim.onfinish = () => {
			openAnimRef.current = null;
			if (!closingRef.current) setFlying(false);
		};
		return () => {
			anim.cancel();
			if (openAnimRef.current === anim) openAnimRef.current = null;
		};
	}, []);

	const requestClose = useCallback(() => {
		if (closingRef.current) return;
		const body = bodyRef.current;
		// Fresh read at close time (through the ref): the card may have moved
		// since the open flight captured its rect.
		const origin = originRectRef.current?.() ?? null;
		if (!body || !origin || motionDisabled()) {
			onClose();
			return;
		}
		// If closing mid-flight, capture the current visual rect and cancel the
		// open animation so the return flight reverses smoothly instead of
		// snapping to full size first.
		const currentVisual = body.getBoundingClientRect();
		if (openAnimRef.current) {
			openAnimRef.current.cancel();
			openAnimRef.current = null;
		}
		const layoutRect = body.getBoundingClientRect();
		const anim = flyFrame(body, origin, layoutRect, { reverse: true, fill: "forwards" });
		if (!anim) {
			onClose();
			return;
		}
		// If we reversed mid-flight, start from the visual progress rather than
		// jumping to the full layout rect.
		if (Math.abs(currentVisual.width - layoutRect.width) > 1 || Math.abs(currentVisual.top - layoutRect.top) > 1) {
			const totalSpan = Math.abs(layoutRect.width - origin.width) + Math.abs(layoutRect.height - origin.height);
			const remainingSpan =
				Math.abs(currentVisual.width - origin.width) + Math.abs(currentVisual.height - origin.height);
			if (totalSpan > 1) {
				const fractionDone = Math.max(0, Math.min(0.95, 1 - remainingSpan / totalSpan));
				const duration = Number(anim.effect?.getTiming().duration ?? 0);
				if (duration > 0) anim.currentTime = duration * fractionDone;
			}
		}
		closingRef.current = true;
		setClosing(true);
		setFlying(true);
		anim.onfinish = () => onClose();
	}, [onClose]);

	useEffect(() => {
		const onKey = (e: KeyboardEvent): void => {
			if (e.key === "Escape") requestClose();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [requestClose]);
	return createPortal(
		<div
			className={`tr-widget-fs${morphActive ? " tr-widget-fs--morph" : ""}${closing ? " tr-widget-fs--closing" : ""}`}
			role="dialog"
			aria-modal="true"
			aria-label={payload.title ?? t("settings.widget")}
			data-flying={flying ? "true" : "false"}
			onClick={event => {
				// The blank area around the panel closes it, like the image preview.
				if (event.target === event.currentTarget) requestClose();
			}}
		>
			<div className="tr-widget-fs-backdrop" aria-hidden="true" onClick={requestClose} />
			<button type="button" className="tr-widget-fs-x" aria-label={t("settings.close")} onClick={requestClose}>
				<X size={16} />
			</button>
			<div className="tr-widget-fs-body" ref={bodyRef}>
				<InlineWidget
					type={payload.type}
					data={payload.data}
					title={payload.title ?? ""}
					sendPrompt={host?.sendPrompt}
					rasterizeCard={rasterizeCard}
				/>
			</div>
		</div>,
		document.body,
	);
}

/**
 * Card menu ("⋯"): 下载到本地 / 下载为图片 / 复制为图片 / 复制代码 / 查看代码.
 *
 * Portaled and positioned from the button's viewport rect — the card clips its
 * own overflow, so an in-card popover is cut off on short widgets — flipping
 * above when there is no room below. Scroll/resize re-anchor it (the
 * transcript moves under the card). Actions the host cannot perform are simply
 * absent: "下载为图片"/"复制为图片" need a rasterizer (see ToolRenderHost
 * .saveImage / .copyImage).
 */
function WidgetCardMenu({
	source,
	saveImage,
	copyImage,
	showCode,
	onToggleCode,
}: {
	source: WidgetSource;
	/** Absent when the host has no rasterizer — the item then hides. */
	saveImage?: () => Promise<void>;
	copyImage?: () => Promise<void>;
	showCode: boolean;
	onToggleCode(): void;
}): ReactNode {
	const [menuOpen, setMenuOpen] = useState(false);
	// Shared floating layer replaces the hand-rolled rect anchoring +
	// document listeners (portal, flip/clamp, dismissal, exit animation).
	const widgetMenu = useFloatingMenu(menuOpen, setMenuOpen, { align: "right", material: false });
	const [copied, setCopied] = useState(false);
	/** Which image action is in flight. Rasterizing a card takes a moment
	 *  (shadow re-render + canvas); without this the menu closed on click and
	 *  the user had no sign the action was running. */
	const [busy, setBusy] = useState<"save" | "copy" | null>(null);
	const [imageDone, setImageDone] = useState<"save" | "copy" | null>(null);

	// (Anchoring, flip/clamp, outside-click and Escape dismissal are the
	// floating-menu hook's now — see widgetMenu above.)

	const copySource = (): void => {
		void navigator.clipboard.writeText(source.text).then(() => {
			setCopied(true);
			// Hold the menu open long enough to show the flip, then dismiss.
			window.setTimeout(() => setMenuOpen(false), 1200);
		});
	};

	/** Run one image action in place: the menu stays open, the item shows a
	 *  spinner, and the label flips to the result before the menu dismisses. */
	const runImageAction = (kind: "save" | "copy", action: () => Promise<void>): void => {
		if (busy) return;
		setBusy(kind);
		setImageDone(null);
		void action()
			.then(() => {
				setImageDone(kind);
				window.setTimeout(() => setMenuOpen(false), 900);
			})
			.catch(() => setMenuOpen(false))
			.finally(() => setBusy(null));
	};

	return (
		<span className="tv-widget-menu-wrap">
			<button
				ref={widgetMenu.anchorRef}
				type="button"
				className="tv-widget-fs-btn"
				title={t("settings.widgetActions")}
				aria-label={t("settings.widgetActions")}
				aria-haspopup="menu"
				aria-expanded={menuOpen}
				onClick={() => setMenuOpen(open => !open)}
			>
				<MoreHorizontal size={12} />
			</button>
			{widgetMenu.renderMenu(
				<div className="tv-widget-menu" role="menu">
					<button
						type="button"
						role="menuitem"
						onClick={() => {
							downloadBlob(
								source.filename,
								source.text,
								source.lang === "html" ? "text/html" : "application/json",
							);
							setMenuOpen(false);
						}}
					>
						<Download size={13} />
						{t("settings.download")}
					</button>
					{saveImage && (
						<button
							type="button"
							role="menuitem"
							disabled={busy !== null}
							data-busy={busy === "save" ? "" : undefined}
							onClick={() => runImageAction("save", saveImage)}
						>
							{busy === "save" ? (
								<LoaderCircle size={13} className="tv-widget-menu-spin" />
							) : imageDone === "save" ? (
								<Check size={13} />
							) : (
								<ImageDown size={13} />
							)}
							{imageDone === "save" ? t("settings.savedImage") : t("settings.widgetDownloadImage")}
						</button>
					)}
					{copyImage && (
						<button
							type="button"
							role="menuitem"
							disabled={busy !== null}
							data-busy={busy === "copy" ? "" : undefined}
							onClick={() => runImageAction("copy", copyImage)}
						>
							{busy === "copy" ? (
								<LoaderCircle size={13} className="tv-widget-menu-spin" />
							) : imageDone === "copy" ? (
								<Check size={13} />
							) : (
								<Images size={13} />
							)}
							{imageDone === "copy" ? t("settings.copied") : t("settings.copyImage2")}
						</button>
					)}
					<button type="button" role="menuitem" onClick={copySource}>
						<MorphIcon icon={copied ? CheckIconData : CopyIconData} size={13} spring="snappy" />
						{copied ? t("settings.copied") : t("settings.copy")}
					</button>
					<button
						type="button"
						role="menuitem"
						onClick={() => {
							onToggleCode();
							setMenuOpen(false);
						}}
					>
						<MorphIcon icon={showCode ? EyeIconData : Code2IconData} size={13} spring="snappy" />
						{showCode ? t("settings.widgetViewUi") : t("settings.widgetViewCode")}
					</button>
				</div>,
			)}
		</span>
	);
}
/** Compact version pill (`v2`) that switches between immutable snapshots of
 *  the same artifact right inside the card without stacking extra iframes. */
function WidgetVersionSwitcher({
	revision,
	activeVersion,
	onSelect,
}: {
	revision: WidgetRevisionInfo;
	activeVersion: number;
	onSelect(version: number): void;
}): ReactNode {
	const [open, setOpen] = useState(false);
	const menu = useFloatingMenu(open, setOpen, { align: "right", material: false });
	const isHistory = activeVersion !== revision.latestVersion;
	const label = t("transcript.widgetVersionLabel", { version: String(activeVersion) });
	const aria = t("transcript.widgetVersionSwitchAria", {
		version: String(activeVersion),
		total: String(revision.totalVersions),
	});
	return (
		<span className="tv-widget-version-wrap">
			<button
				ref={menu.anchorRef}
				type="button"
				className={`tv-widget-version-btn${isHistory ? " tv-widget-version-btn--history" : ""}`}
				aria-label={aria}
				title={aria}
				aria-haspopup="menu"
				aria-expanded={open}
				onClick={() => setOpen(v => !v)}
			>
				<History size={11} aria-hidden="true" />
				<span>{label}</span>
			</button>
			{menu.renderMenu(
				<div className="tv-widget-menu tv-widget-version-menu" role="menu">
					{[...revision.versions].reverse().map(entry => {
						const selected = entry.version === activeVersion;
						const latest = entry.version === revision.latestVersion;
						return (
							<button
								key={entry.toolCallId}
								type="button"
								role="menuitemradio"
								aria-checked={selected}
								onClick={() => {
									onSelect(entry.version);
									setOpen(false);
								}}
							>
								<span className="tv-widget-version-item-label">
									{t("transcript.widgetVersionLabel", { version: String(entry.version) })}
									<span className="tv-widget-version-item-tag">
										{t(latest ? "transcript.widgetVersionLatest" : "transcript.widgetVersionHistory")}
									</span>
								</span>
								{selected && <Check size={12} aria-hidden="true" />}
							</button>
						);
					})}
				</div>,
			)}
		</span>
	);
}

/** One-line collapsed placeholder for a widget revision superseded by a later
 *  turn so the transcript keeps one live card while preserving audit access. */
export function SupersededWidgetBar({
	revision,
	payload,
	host,
	className,
}: {
	revision: WidgetRevisionInfo;
	payload: WidgetPayload;
	host?: ToolRenderHost;
	className?: string;
}): ReactNode {
	const [expanded, setExpanded] = useState(false);
	const title = payload.title ?? revision.latestTitle ?? "";
	const status = t(revision.repairedByLater ? "transcript.widgetSupersededRepaired" : "transcript.widgetSuperseded", {
		latest: String(revision.latestVersion),
	});
	const toggleLabel = t(expanded ? "transcript.widgetHidePrevious" : "transcript.widgetShowPrevious", {
		version: String(revision.version || 1),
	});
	return (
		<div className={`tr-widget-superseded${className ? ` ${className}` : ""}`}>
			<button
				type="button"
				className="tr-widget-superseded-bar"
				aria-expanded={expanded}
				onClick={() => setExpanded(v => !v)}
			>
				<span className="tr-widget-superseded-icon" aria-hidden="true">
					{expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
				</span>
				<span className="tr-widget-superseded-status">{status}</span>
				{title && <span className="tr-widget-superseded-title">{title}</span>}
				<span className="tr-widget-superseded-action">{toggleLabel}</span>
			</button>
			{expanded && <WidgetCard payload={payload} host={host} className="tr-widget-superseded-body" />}
		</div>
	);
}

/** One standalone widget card: shell + card menu + fullscreen affordance. */
export function WidgetCard({
	payload,
	host,
	className,
	revision,
	toolCallId,
	allowRepair = false,
	autoRepair = false,
}: {
	payload: WidgetPayload;
	host?: ToolRenderHost;
	className?: string;
	revision?: WidgetRevisionInfo;
	toolCallId?: string;
	allowRepair?: boolean;
	autoRepair?: boolean;
}): ReactNode {
	const hasVersions = Boolean(revision && revision.versions.length > 1);
	const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
	const activeEntry =
		hasVersions && selectedVersion !== null && revision
			? (revision.versions.find(v => v.version === selectedVersion) ?? null)
			: null;
	const activePayload = activeEntry?.payload ?? payload;
	const activeVersion = activeEntry?.version ?? revision?.latestVersion ?? 1;
	const activeToolCallId = activeEntry?.toolCallId ?? toolCallId;
	const isHistoryPreview = Boolean(hasVersions && revision && activeVersion !== revision.latestVersion);
	const [fullscreen, setFullscreen] = useState(false);
	const [reservedHeight, setReservedHeight] = useState<number | null>(null);
	const [showCode, setShowCode] = useState(false);
	/** One-click source copy. The card menu already offers it, but "copy the
	 *  code" is the most frequent action after looking at a widget, and it was
	 *  two clicks deep behind "⋯". */
	const [copied, setCopied] = useState(false);
	const cardRef = useRef<HTMLDivElement | null>(null);
	useWidgetRegistryVersion();
	const def = widgetDef(activePayload.type);
	if (!def) return null;
	const title = activePayload.title ?? def.label ?? t((def.nameKey ?? "widget unknown") as never);
	const source = widgetSource(activePayload);
	// "下载为图片"/"复制为图片" ride host capabilities, so those items are
	// absent in hosts that have no rasterizer (plain browser, HTML export)
	// rather than dead.
	const saveImage = host?.saveImage
		? async () => {
				const element = cardRef.current;
				if (element) await host.saveImage?.(element, source.imageFilename);
			}
		: undefined;
	const copyImage = host?.copyImage
		? async () => {
				const element = cardRef.current;
				if (element) await host.copyImage?.(element);
			}
		: undefined;
	const copySource = (): void => {
		void navigator.clipboard.writeText(source.text).then(() => {
			setCopied(true);
			window.setTimeout(() => setCopied(false), 1400);
		});
	};
	const copyLabel = copied ? t("settings.copied") : t("settings.copyCode");
	// One live face at a time: opening fullscreen unmounts the inline widget
	// (the wrapper keeps its measured height, so the flight geometry, the
	// close flight's origin rect, and the transcript layout stay put). Two
	// animated sandboxed pages behind the overlay backdrop blur repaint the
	// whole viewport — visible as flicker with CSS-animated faces. The inline
	// card remounts on close at its remembered frame height, so it lands
	// without jumping.
	const openFullscreen = (): void => {
		const height = cardRef.current?.getBoundingClientRect().height ?? 0;
		if (height > 0) setReservedHeight(height);
		setFullscreen(true);
	};
	return (
		<div
			ref={cardRef}
			className={className ?? ""}
			style={reservedHeight !== null ? { minHeight: reservedHeight } : undefined}
		>
			{!fullscreen && (
				<InlineWidget
					type={activePayload.type}
					data={activePayload.data}
					title={title}
					sendPrompt={host?.sendPrompt}
					rasterizeCard={host?.rasterizeCard}
					codeView={showCode ? source : null}
					headerBadge={
						hasVersions && revision ? (
							<WidgetVersionSwitcher
								revision={revision}
								activeVersion={activeVersion}
								onSelect={ver => setSelectedVersion(ver === revision.latestVersion ? null : ver)}
							/>
						) : undefined
					}
					allowRepair={allowRepair && !isHistoryPreview}
					autoRepair={autoRepair && !isHistoryPreview}
					widgetId={activePayload.id}
					widgetTitle={activePayload.title ?? title}
					artifactKey={revision?.artifactKey}
					toolCallId={activeToolCallId}
					actions={
						<>
							<button
								type="button"
								className="tv-widget-fs-btn"
								title={copyLabel}
								aria-label={copyLabel}
								onClick={copySource}
							>
								<MorphIcon icon={copied ? CheckIconData : CopyIconData} size={12} spring="snappy" />
							</button>
							<WidgetCardMenu
								source={source}
								saveImage={saveImage}
								copyImage={copyImage}
								showCode={showCode}
								onToggleCode={() => setShowCode(v => !v)}
							/>
							<button
								type="button"
								className="tv-widget-fs-btn"
								title={t("settings.widgetFullscreen")}
								aria-label={t("settings.widgetFullscreen")}
								onClick={openFullscreen}
							>
								<Maximize2 size={12} />
							</button>
						</>
					}
				/>
			)}
			{fullscreen && (
				<WidgetFullscreen
					payload={activePayload}
					host={host}
					rasterizeCard={host?.rasterizeCard}
					originRect={() => cardRef.current?.getBoundingClientRect() ?? null}
					onClose={() => {
						setFullscreen(false);
						setReservedHeight(null);
					}}
				/>
			)}
		</div>
	);
}
