import type { HTMLAttributes, ReactNode } from "react";
import { Button } from "./Button";
import { Icon } from "./oc-icons";

/** Matches `.gui-update-toast--closing` exit animation duration in `gui-widgets.css`. */
export const FLOATING_NOTICE_EXIT_MS = 180;

export interface FloatingNoticeCardProps {
	title: ReactNode;
	meta?: ReactNode;
	closing?: boolean;
	className?: string;
	closeLabel?: string;
	onClose?: () => void;
	role?: "status" | "alert" | "complementary";
	dataAttrs?: Record<string, string>;
	children: ReactNode;
}

/**
 * Shared floating liquid-glass notice card (OTA updates, CLI updates).
 *
 * Wrapper/pane split contract:
 * - Outer `.gui-update-toast` wrapper owns positioning, entrance/exit motion,
 *   `inert` during exit, and scoped Escape handling (never paints radius or
 *   background so backdrop sampling stays intact).
 * - Direct child `.gui-update-toast-pane.gui-liquid-glass` owns the rounded
 *   frosted surface and clipping.
 */
export function FloatingNoticeCard({
	title,
	meta,
	closing = false,
	className = "",
	closeLabel,
	onClose,
	role = "status",
	dataAttrs,
	children,
}: FloatingNoticeCardProps): ReactNode {
	const wrapperClass = ["gui-update-toast", closing ? "gui-update-toast--closing" : "", className]
		.filter(Boolean)
		.join(" ");
	const handleKeyDown: HTMLAttributes<HTMLDivElement>["onKeyDown"] = event => {
		if (event.key !== "Escape" || !onClose || closing) return;
		event.preventDefault();
		event.stopPropagation();
		onClose();
	};
	return (
		<div
			className={wrapperClass}
			role={role}
			inert={closing ? true : undefined}
			onKeyDown={onClose ? handleKeyDown : undefined}
			{...dataAttrs}
		>
			<div className="gui-update-toast-pane gui-liquid-glass">
				<div className="gui-update-toast-head">
					<span className="gui-update-toast-title">{title}</span>
					{meta !== undefined ? <span className="gui-update-toast-versions">{meta}</span> : null}
					{onClose ? (
						<Button
							variant="ghost"
							size="icon"
							className="gui-update-toast-close"
							onClick={onClose}
							title={closeLabel}
							aria-label={closeLabel}
						>
							<Icon name="close" className="h-3.5 w-3.5" />
						</Button>
					) : null}
				</div>
				{children}
			</div>
		</div>
	);
}
