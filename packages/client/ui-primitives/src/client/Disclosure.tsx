import type { ReactNode } from "react";
import { useState } from "react";
import "./Disclosure.css";
import { Reveal } from "./Reveal";

/**
 * The one animated disclosure (summary button + body) for static folds:
 * failure details, run history, technical blocks, diffs. Replaces native
 * `<details>` — its toggle is instant, with no height motion; this rides
 * the shared Reveal track (240ms height, 160ms fade, closed = inert).
 *
 * The wrapper carries the caller's class plus `data-open` while open, so
 * chevron CSS written against `details[open]` migrates to
 * `[data-open="true"]` selectors. The summary button takes the caller's
 * summary class so existing summary skins keep applying.
 *
 * Not for details-as-menu (pickers/dropdowns): those own open/close
 * semantics (outside press, escape) and stay on the menu primitives.
 */
export function Disclosure({
	summary,
	children,
	className = "",
	summaryClassName = "",
	defaultOpen = false,
	open: controlledOpen,
	onOpenChange,
}: {
	summary: ReactNode;
	children: ReactNode;
	className?: string;
	summaryClassName?: string;
	defaultOpen?: boolean;
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
}): ReactNode {
	const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
	const open = controlledOpen ?? uncontrolledOpen;
	const toggle = (): void => {
		const next = !open;
		if (controlledOpen === undefined) setUncontrolledOpen(next);
		onOpenChange?.(next);
	};
	return (
		<div className={`gui-disclosure${className ? ` ${className}` : ""}`} data-open={open ? "true" : undefined}>
			<button
				type="button"
				className={`gui-disclosure-summary${summaryClassName ? ` ${summaryClassName}` : ""}`}
				aria-expanded={open}
				onClick={toggle}
			>
				{summary}
			</button>
			<Reveal open={open}>{children}</Reveal>
		</div>
	);
}
