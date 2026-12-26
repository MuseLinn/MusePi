import { Segmented } from "@musepi/client-core";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { useFloatingMenu } from "./use-floating-menu";

/**
 * GuiSelect — frosted dropdown replacing the native <select> (whose option
 * list is system chrome, "毛坯" next to the glass menus). Thin adapter
 * over {@link useFloatingMenu}, the single floating-menu implementation:
 * portal + positioning + two-phase transform-only enter + outside-click /
 * Escape close + the global menu mutex. The trigger keeps the
 * settings-select look; keyboard: Enter/↑/↓ open, ↑/↓ move, Enter
 * commits, Escape closes. Two options render as a segmented toggle (the
 * shared sliding-thumb Segmented — every binary setting in the app slides
 * the same way).
 */
export interface SelectOption<T extends string> {
	value: T;
	label: string;
	/** Optional leading visual (color dot, icon); repeated in the trigger. */
	leading?: ReactNode;
	/** Section header rendered above the first row of each run of options
	 *  sharing this group (catalog pickers group by provider). Headers are
	 *  not options: keyboard navigation still walks options only. */
	group?: string;
}

export function GuiSelect<T extends string>({
	value,
	onChange,
	options,
	className,
	ariaLabel,
	disabled,
}: {
	value: T;
	onChange(v: T): void;
	options: SelectOption<T>[];
	className?: string;
	ariaLabel?: string;
	disabled?: boolean;
}): ReactNode {
	const [open, setOpen] = useState(false);
	const [highlight, setHighlight] = useState(0);
	const btnRef = useRef<HTMLButtonElement>(null);
	const listRef = useRef<HTMLDivElement>(null);
	const { renderMenu } = useFloatingMenu(open, setOpen, {
		className: "gui-select-menu",
		anchor: btnRef.current,
		// Shared picker scroll contract: the clamped wrapper never scrolls; the
		// option list is the only scroller (W441).
		scroll: "inner",
	});

	const selected = options.find(o => o.value === value);
	const label = selected?.label ?? String(value);

	// Keyboard navigation on the open listbox: ↑/↓ move the highlight,
	// Enter commits the highlighted option. Opening happens on the trigger
	// (Enter/↑/↓ via its onKeyDown); Escape closes via useFloatingMenu.
	// Declared before the segmented-toggle early return below: hooks must
	// run unconditionally, and this selector's option count legitimately
	// flips 2↔N at runtime (role thinking ladder loads) — a conditional
	// hook here was crashing React #300 on the roles tab.
	const commit = (opt: SelectOption<T>): void => {
		if (!disabled) onChange(opt.value);
		setOpen(false);
	};

	useEffect(() => {
		if (disabled) setOpen(false);
	}, [disabled]);

	useEffect(() => {
		if (!open || disabled) return;
		const onKey = (e: KeyboardEvent): void => {
			const t = e.target as Node | null;
			// Navigation applies while focus is on the trigger OR inside the
			// listbox (opening via keyboard leaves focus on the trigger).
			if (t && !listRef.current?.contains(t) && !btnRef.current?.contains(t)) return;
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				setOpen(false);
				btnRef.current?.focus();
			} else if (e.key === "ArrowDown") {
				e.preventDefault();
				setHighlight(h => (h + 1) % options.length);
			} else if (e.key === "ArrowUp") {
				e.preventDefault();
				setHighlight(h => (h - 1 + options.length) % options.length);
			} else if (e.key === "Enter") {
				e.preventDefault();
				const opt = options[highlight];
				if (opt) commit(opt);
			}
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [open, highlight, options, disabled]);

	// Two options → a segmented toggle instead of a dropdown (the listbox
	// chrome is overkill for a binary choice; the trigger width was the
	// only constraint — inline segments read fine beside the label). Three
	// or more options keep the list. Renders the shared sliding-thumb
	// Segmented, so every binary setting in the app slides identically.
	if (options.length === 2) {
		const segClassName =
			className
				?.split(/\s+/)
				.filter(c => c && c !== "gui-settings-select")
				.join(" ") || undefined;
		return (
			<Segmented
				className={segClassName}
				ariaLabel={ariaLabel}
				value={value}
				options={options}
				onChange={onChange}
				disabled={disabled}
			/>
		);
	}

	return (
		<>
			<button
				ref={btnRef}
				type="button"
				disabled={disabled}
				className={`gui-select-trigger${className ? ` ${className}` : ""}`}
				aria-label={ariaLabel}
				aria-haspopup="listbox"
				aria-expanded={!disabled && open}
				onClick={() => {
					if (!disabled) setOpen(v => !v);
				}}
				onKeyDown={e => {
					if (disabled) return;
					if (open && e.key === "Escape") {
						e.preventDefault();
						e.stopPropagation();
						setOpen(false);
						btnRef.current?.focus();
						return;
					}
					if (!open && (e.key === "Enter" || e.key === " " || e.key === "ArrowDown" || e.key === "ArrowUp")) {
						e.preventDefault();
						setOpen(true);
					}
				}}
			>
				{selected?.leading ? <span className="gui-select-leading">{selected.leading}</span> : null}
				<span className="min-w-0 flex-1 truncate text-left">{label}</span>
				<svg viewBox="0 0 16 16" className="gui-select-chev" aria-hidden="true">
					<path
						d="M4.5 6.5 8 10l3.5-3.5"
						fill="none"
						stroke="currentColor"
						strokeWidth="1.6"
						strokeLinecap="round"
						strokeLinejoin="round"
					/>
				</svg>
			</button>
			{renderMenu(
				<div className="gui-picker-body">
					<div
						ref={listRef}
						role="listbox"
						aria-label={ariaLabel}
						aria-disabled={disabled || undefined}
						className="gui-picker-list gui-select-list"
						style={{ minWidth: `${Math.max(btnRef.current?.getBoundingClientRect().width ?? 190, 190)}px` }}
					>
						{options.flatMap((opt, i) => {
							const header =
								opt.group !== undefined && opt.group !== options[i - 1]?.group ? (
									<div key={`group:${i}:${opt.group}`} className="gui-select-group-header" aria-hidden="true">
										{opt.group}
									</div>
								) : null;
							return [
								header,
								<button
									type="button"
									key={opt.value}
									role="option"
									aria-selected={opt.value === value}
									disabled={disabled}
									className={`gui-select-opt${opt.value === value ? " gui-select-opt--sel" : ""}${i === highlight ? " gui-select-opt--hl" : ""}`}
									onMouseEnter={() => {
										if (!disabled) setHighlight(i);
									}}
									onClick={() => commit(opt)}
								>
									{opt.leading ? <span className="gui-select-leading">{opt.leading}</span> : null}
									<span className="min-w-0 flex-1 truncate">{opt.label}</span>
									{opt.value === value && (
										<svg viewBox="0 0 16 16" className="gui-select-check" aria-hidden="true">
											<path
												d="m3.5 8.5 3 3 6-7"
												fill="none"
												stroke="currentColor"
												strokeWidth="1.8"
												strokeLinecap="round"
												strokeLinejoin="round"
											/>
										</svg>
									)}
								</button>,
							];
						})}
					</div>
				</div>,
			)}
		</>
	);
}
