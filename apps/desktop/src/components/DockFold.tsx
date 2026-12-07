import { type ReactNode, useState } from "react";
import { Icon } from "@musepi/client-ui-primitives";

/**
 * Fold state for one waiting card in the composer dock.
 *
 * The dock can hold several cards at once, so each keeps its own fold: a card
 * the person is not acting on collapses to its header instead of covering the
 * transcript. Pending cards start open, and folding is only the person's
 * choice — the card never hides its controls while expanded.
 *
 * The badge is the card's position among waiting cards of the same kind
 * ("2 / 3"), shown only when that kind has more than one waiting: approvals
 * count among approvals, secrets among secrets, asks among asks.
 */
export function DockFold({
	index,
	count,
	children,
}: {
	index: number;
	count: number;
	children(fold: { collapsed: boolean; onToggleCollapsed(): void; badge?: string }): ReactNode;
}): ReactNode {
	const [collapsed, setCollapsed] = useState(false);
	return children({
		collapsed,
		onToggleCollapsed: () => setCollapsed(current => !current),
		badge: count > 1 ? `${index + 1} / ${count}` : undefined,
	});
}

/**
 * The one header row every docked card folds behind: title, queue badge,
 * chevron. Mirroring the ask card's header here keeps the dock one family as
 * approval and secret cards gain the same fold, instead of three hand-copied
 * toggle rows drifting apart.
 *
 * Without `onToggleCollapsed` the row is a plain header: no role, no keyboard
 * handling, no chevron. With it, the row is a keyboard-operable toggle and
 * clicks on controls inside it (a trailing cancel button) do not fold.
 */
export function FoldHead({
	collapsed,
	onToggleCollapsed,
	badge,
	leading,
	children,
	trailing,
}: {
	collapsed: boolean;
	/** Present when the header folds/unfolds the body. */
	onToggleCollapsed?(): void;
	badge?: string;
	/** Leading glyph identifying the card kind. */
	leading?: ReactNode;
	/** The title area — a title span, or an identity block. */
	children: ReactNode;
	/** Trailing control (the cancel button), kept out of the toggle. */
	trailing?: ReactNode;
}): ReactNode {
	return (
		<div
			className={`gui-ask-card-head${onToggleCollapsed ? " gui-ask-card-head--toggle" : ""}`}
			onClick={
				onToggleCollapsed
					? e => {
							// Fold/unfold from the header, but never swallow a click on the
							// controls that live there (the cancel button).
							if ((e.target as HTMLElement).closest("button")) return;
							onToggleCollapsed();
						}
					: undefined
			}
			role={onToggleCollapsed ? "button" : undefined}
			tabIndex={onToggleCollapsed ? 0 : undefined}
			onKeyDown={
				onToggleCollapsed
					? e => {
							if (e.key === "Enter" || e.key === " ") {
								e.preventDefault();
								onToggleCollapsed();
							}
						}
					: undefined
			}
			aria-expanded={onToggleCollapsed ? !collapsed : undefined}
		>
			{leading}
			{children}
			{badge ? <span className="gui-ask-card-badge">{badge}</span> : null}
			{onToggleCollapsed ? (
				<Icon
					name="arrow-down-s"
					className={`gui-ask-card-chevron${collapsed ? "" : " gui-ask-card-chevron--open"}`}
				/>
			) : null}
			{trailing}
		</div>
	);
}
