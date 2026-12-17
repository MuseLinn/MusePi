import { Check, Minus } from "lucide-react";
import type { ReactNode } from "react";
import "./Checkbox.css";

/**
 * The one checkbox (`gui-checkbox`): a `button[role="checkbox"]` drawn with
 * the shared control tokens instead of the browser's native box. It follows
 * the same geometry family as `Switch` and the settings fields — an 18px
 * rounded square, accent fill with an ink glyph, a full-row label hit target
 * and a visible `:focus-visible` ring. Space/Enter toggle it for free because
 * it is a real button.
 *
 * Controlled: the caller owns `checked` and `indeterminate`. An indeterminate
 * box announces `aria-checked="mixed"` and resolves to checked on activation
 * (the standard tri-state transition); a disabled box neither clicks nor
 * paints hover feedback.
 */
export interface CheckboxProps {
	checked: boolean;
	onChange(next: boolean): void;
	indeterminate?: boolean;
	disabled?: boolean;
	/** Visible label; it is also the accessible name when `ariaLabel` is absent. */
	label?: ReactNode;
	/** Accessible name for an unlabelled box (icon-only use). */
	ariaLabel?: string;
	className?: string;
	title?: string;
	/** For boxes nested inside a clickable row: swallow the click so the row
	 *  does not also activate. */
	stopPropagation?: boolean;
	/** data-* attributes for probes/tests that address the checkbox. */
	dataAttrs?: Record<string, string>;
}

export function Checkbox({
	checked,
	onChange,
	indeterminate = false,
	disabled = false,
	label,
	ariaLabel,
	className,
	title,
	stopPropagation = false,
	dataAttrs,
}: CheckboxProps): ReactNode {
	const labelled = label !== undefined && label !== null && label !== false && label !== "";
	const stateClass = indeterminate ? " gui-checkbox--mixed" : checked ? " gui-checkbox--on" : "";
	return (
		<button
			type="button"
			role="checkbox"
			aria-checked={indeterminate ? "mixed" : checked}
			aria-label={labelled ? undefined : ariaLabel}
			title={title}
			disabled={disabled}
			{...dataAttrs}
			className={`gui-checkbox${labelled ? " gui-checkbox--labelled" : ""}${stateClass}${className ? ` ${className}` : ""}`}
			onClick={event => {
				if (stopPropagation) event.stopPropagation();
				if (disabled) return;
				onChange(indeterminate ? true : !checked);
			}}
		>
			<span className="gui-checkbox-box" aria-hidden="true">
				{indeterminate ? (
					<Minus className="gui-checkbox-glyph" strokeWidth={3} />
				) : checked ? (
					<Check className="gui-checkbox-glyph" strokeWidth={3} />
				) : null}
			</span>
			{labelled ? <span className="gui-checkbox-label">{label}</span> : null}
		</button>
	);
}
