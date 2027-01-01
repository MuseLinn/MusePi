import { ScrollEdgeBlur, useBackdropDismiss, useScrollShadow } from "@musepi/client-ui-primitives/client";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "../../i18n/index.js";
import { useBackLayer } from "../../lib/back-stack";
import { isTopModal, useModalFocus } from "../../lib/modal-focus";
import "../../styles/mobile-split.css";

export interface AdaptiveModalSheetProps {
	open: boolean;
	onClose(): void;
	/** Visible and accessible dialog title. */
	title: string;
	/** Optional compact subtitle beneath the title. */
	subtitle?: string;
	/** Header title alignment: "center" (e.g. DevicesSheet) or "left" (utility panels). */
	titleAlign?: "left" | "center";
	/** Optional actions placed to the left of the circular close button. */
	headerActions?: ReactNode;
	/** Optional non-scrolling sub-header (e.g. search bar) rendered above the scrolling body. */
	subHeader?: ReactNode;
	/** Max-width preset on >= 600px viewports. */
	size?: "sm" | "md" | "lg";
	/** Android/HarmonyOS back-stack layer priority (default 85). */
	backPriority?: number;
	/** Semantic kind marker (`data-adaptive-sheet`). */
	sheetKind?: string;
	/** Optional extra classes on the backdrop and sheet card. */
	backdropClassName?: string;
	sheetClassName?: string;
	/** Optional legacy data-attribute markers for callers (e.g. DevicesSheet). */
	backdropDataAttr?: string;
	sheetDataAttr?: string;
	/** Content rendered inside the scrollable sheet body (either `children` or `body`). */
	children?: ReactNode;
	body?: ReactNode;
}

/**
 * Adaptive modal sheet primitive:
 * - Portrait phone (< 600px): floating bottom sheet with grabber handle,
 *   safe-area + IME clearance, and rounded top/card geometry.
 * - Foldable / tablet (>= 600px): centred floating card with backdrop blur,
 *   grabber handle, header title, and circular × close button.
 *
 * Centralises portal mounting, exit transition staging, `useBackLayer`,
 * `useModalFocus`, Escape dismissal (top-modal only), and backdrop dismissal.
 */
export function AdaptiveModalSheet({
	open,
	onClose,
	title,
	subtitle,
	titleAlign = "left",
	headerActions,
	subHeader,
	size = "md",
	backPriority = 85,
	sheetKind = "modal",
	backdropClassName = "",
	sheetClassName = "",
	backdropDataAttr,
	sheetDataAttr,
	children,
	body,
}: AdaptiveModalSheetProps): ReactNode {
	const [stage, setStage] = useState<"hidden" | "open" | "closing">(open ? "open" : "hidden");
	const dialogRef = useModalFocus<HTMLDivElement>(stage !== "hidden");
	const bodyRef = useRef<HTMLDivElement | null>(null);
	useScrollShadow(bodyRef);

	useEffect(() => {
		setStage(prev => (open ? "open" : prev === "open" ? "closing" : "hidden"));
	}, [open]);

	useEffect(() => {
		if (stage !== "closing") return;
		const timer = setTimeout(() => setStage("hidden"), 200);
		return () => clearTimeout(timer);
	}, [stage]);

	const close = useCallback((): void => onClose(), [onClose]);
	const backdropDismiss = useBackdropDismiss(close);

	useBackLayer(
		backPriority,
		open,
		useCallback(() => {
			close();
			return true;
		}, [close]),
	);

	useEffect(() => {
		if (!open) return;
		const onKey = (event: KeyboardEvent): void => {
			const dialog = dialogRef.current;
			if (event.key !== "Escape" || !dialog || !isTopModal(dialog)) return;
			event.preventDefault();
			event.stopPropagation();
			close();
		};
		document.addEventListener("keydown", onKey, true);
		return () => document.removeEventListener("keydown", onKey, true);
	}, [open, close, dialogRef]);

	if (stage === "hidden") return null;

	const closing = stage === "closing";
	const backdropClasses = ["ams-backdrop", closing ? "ams-backdrop--closing" : "", backdropClassName]
		.filter(Boolean)
		.join(" ");
	const sheetClasses = ["ams-sheet", `ams-sheet--${size}`, closing ? "ams-sheet--closing" : "", sheetClassName]
		.filter(Boolean)
		.join(" ");

	const backdropExtra = backdropDataAttr ? { [backdropDataAttr]: "" } : undefined;
	const sheetExtra = sheetDataAttr ? { [sheetDataAttr]: "" } : undefined;

	return createPortal(
		<div className={backdropClasses} data-adaptive-sheet-backdrop="" {...backdropExtra} {...backdropDismiss}>
			<div
				ref={dialogRef}
				className={sheetClasses}
				role="dialog"
				aria-modal="true"
				aria-label={title}
				data-adaptive-sheet={sheetKind}
				{...sheetExtra}
				onClick={event => event.stopPropagation()}
				onAnimationEnd={() => {
					if (closing) setStage("hidden");
				}}
			>
				<div className="ams-grabber" aria-hidden="true" />
				<div className={`ams-header ams-header--${titleAlign}`}>
					<div className="ams-title-wrap">
						<h2 className="ams-title">{title}</h2>
						{subtitle && <p className="ams-subtitle">{subtitle}</p>}
					</div>
					<div className="ams-header-actions">
						{headerActions}
						<button
							type="button"
							className="ams-close"
							data-adaptive-sheet-close=""
							onClick={close}
							aria-label={t("shell.close")}
							title={t("shell.close")}
						>
							<X size={16} aria-hidden="true" />
						</button>
					</div>
				</div>
				{subHeader && <div className="ams-subheader">{subHeader}</div>}
				<div className="ams-body-frame gui-scroll-frame">
					<div ref={bodyRef} className="ams-body">
						{body ?? children}
					</div>
					<ScrollEdgeBlur edge="top" />
					<ScrollEdgeBlur edge="end" />
				</div>
			</div>
		</div>,
		document.body,
	);
}
