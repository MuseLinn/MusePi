import { Check, Copy, Download, MoreVertical, PanelRightOpen } from "lucide-react";
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "../i18n/index.js";
import {
	canOpenImageInTab,
	copyImageItem,
	downloadImageItem,
	type ImageActionItem,
	openImageItemInTab,
} from "./image-actions.js";
import "./image-actions-menu.css";

/** Host-level handler allowing any inline image menu or fullscreen lightbox to
 *  open an image (including inline `data:`/`blob:` images) in the right panel. */
export const ImageSideOpenContext = createContext<((item: ImageActionItem) => void) | null>(null);

export function useImageSideOpen(): ((item: ImageActionItem) => void) | null {
	return useContext(ImageSideOpenContext);
}

export interface ImageActionsMenuProps {
	item: ImageActionItem;
	className?: string;
	style?: React.CSSProperties;
	/** Called when the menu opens or closes so floating anchors stay pinned while open. */
	onOpenChange?(open: boolean): void;
	/** Optional host callback when "Open in tab" runs. Defaults to `openImageItemInTab`. */
	onOpenInTab?(item: ImageActionItem): void;
}

/**
 * Shared top-right overflow (`⋮`) menu for inline transcript images and image
 * card stacks: Open in tab (when a local path is known or the host provides a
 * side-panel opener), Copy image, and Save image.
 */
export function ImageActionsMenu({
	item,
	className,
	style,
	onOpenChange,
	onOpenInTab,
}: ImageActionsMenuProps): ReactNode {
	const [open, setOpen] = useState(false);
	const [copyState, setCopyState] = useState<"idle" | "copied" | "error">("idle");
	const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
	const btnRef = useRef<HTMLButtonElement | null>(null);
	const menuRef = useRef<HTMLDivElement | null>(null);
	const resetTimerRef = useRef<number | null>(null);
	const openInSideFromCtx = useImageSideOpen();
	const effectiveOpenInTab = onOpenInTab ?? openInSideFromCtx ?? undefined;

	const showOpenInTab = Boolean(effectiveOpenInTab) || canOpenImageInTab(item);

	const setMenuOpen = (next: boolean): void => {
		setOpen(next);
		onOpenChange?.(next);
	};

	useEffect(() => {
		return () => {
			if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current);
		};
	}, []);

	useEffect(() => {
		if (!open) return;
		const rect = btnRef.current?.getBoundingClientRect();
		if (rect) {
			const menuWidth = 172;
			const left = Math.max(8, Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 8));
			const top = Math.min(rect.bottom + 6, window.innerHeight - 140);
			setPos({ top, left });
		}
		const onPointerDown = (e: PointerEvent): void => {
			const target = e.target as Node | null;
			if (target && (btnRef.current?.contains(target) || menuRef.current?.contains(target))) return;
			setMenuOpen(false);
		};
		const onKeyDown = (e: KeyboardEvent): void => {
			if (e.key === "Escape") {
				e.stopPropagation();
				setMenuOpen(false);
			}
		};
		document.addEventListener("pointerdown", onPointerDown, true);
		document.addEventListener("keydown", onKeyDown, true);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown, true);
			document.removeEventListener("keydown", onKeyDown, true);
		};
	}, [open]);

	const handleCopy = (): void => {
		void copyImageItem(item).then(ok => {
			setCopyState(ok ? "copied" : "error");
			if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current);
			resetTimerRef.current = window.setTimeout(() => {
				setCopyState("idle");
				setMenuOpen(false);
			}, 750);
		});
	};

	const handleSave = (): void => {
		downloadImageItem(item);
		setMenuOpen(false);
	};

	const handleOpenInTab = (): void => {
		if (effectiveOpenInTab) {
			effectiveOpenInTab(item);
		} else {
			void openImageItemInTab(item);
		}
		setMenuOpen(false);
	};

	return (
		<>
			<button
				ref={btnRef}
				type="button"
				className={`tr-img-more-btn${open ? " tr-img-more-btn--open" : ""}${className ? ` ${className}` : ""}`}
				style={style}
				aria-label={t("settings.imageActions")}
				title={t("settings.imageActions")}
				aria-haspopup="menu"
				aria-expanded={open}
				onPointerDown={e => e.stopPropagation()}
				onClick={e => {
					e.preventDefault();
					e.stopPropagation();
					setMenuOpen(!open);
				}}
			>
				<MoreVertical size={15} />
			</button>
			{open &&
				pos &&
				typeof document !== "undefined" &&
				createPortal(
					<div
						ref={menuRef}
						className="tr-img-more-menu"
						role="menu"
						aria-label={t("settings.imageActions")}
						style={{ top: pos.top, left: pos.left }}
						onPointerDown={e => e.stopPropagation()}
						onClick={e => e.stopPropagation()}
					>
						{showOpenInTab && (
							<button type="button" role="menuitem" className="tr-img-more-item" onClick={handleOpenInTab}>
								<PanelRightOpen size={14} />
								<span>{t("settings.openImageInTab")}</span>
							</button>
						)}
						<button type="button" role="menuitem" className="tr-img-more-item" onClick={handleCopy}>
							{copyState === "copied" ? <Check size={14} /> : <Copy size={14} />}
							<span>
								{copyState === "copied"
									? t("settings.imageCopied")
									: copyState === "error"
										? t("settings.copyImageFailed")
										: t("settings.copyImage")}
							</span>
						</button>
						<button type="button" role="menuitem" className="tr-img-more-item" onClick={handleSave}>
							<Download size={14} />
							<span>{t("settings.saveImage")}</span>
						</button>
					</div>,
					document.body,
				)}
		</>
	);
}
