/**
 * A bot identity's two catalog-backed fields — the model it runs on and the
 * preset that shapes it — as searchable pickers rather than free text.
 *
 * Why a picker and not an `<input list>`: the values are identities the daemon
 * has already named. A datalist suggests but does not restrict, so the field
 * accepted `mock/new-model` typed by hand while the catalog spelled it
 * `mock/new-model`, and the form read as a config file. The list here is the
 * catalog, grouped so a person scans providers instead of a flat alphabet.
 *
 * What stays possible: a stored value the catalog no longer lists. Deleting a
 * preset or renaming a provider must not make an existing bot look unconfigured
 * or silently rewrite it on the next save, so a value with no row is shown as
 * itself, selected, and written back untouched unless the person picks another.
 *
 * The popup is `useFloatingMenu`, the one floating implementation: portal,
 * flip/shift, outside-click and Escape. Escape is claimed at `window` capture —
 * `DialogFrame` listens on `document` capture and would otherwise close the
 * whole dialog before the list it sits over.
 */

import { matchesFuzzyQuery } from "@musepi/client-core/src/lib/fuzzy-model-match";
import { ThinkingSection } from "@musepi/client-ui-composer/src/composer/ThinkingSelector";
import { useFloatingMenu } from "@musepi/client-ui-primitives";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { BotThinkingSuffix } from "./bot-model-level";
import type { ModelLadder } from "./use-model-ladder";

/** One selectable identity and how the list presents it. */
export interface BotChoiceOption {
	/** Exactly what choosing this row writes into the identity. */
	value: string;
	label: string;
	/** One-line consequence under the label (fixed-enum pickers only). */
	description?: string;
	/** Section header above the row, e.g. a provider's display name. */
	group?: string;
	/** Greyed placeholder (undetected engine): shown, not selectable. */
	disabled?: boolean;
	/** Inline state dot beside the label (login state on local rows). */
	dot?: "ok" | "warn" | "off";
	/** When set, the row is a CLI group header: clicking expands its model
	 *  sub-rows instead of committing. Children render indented under it. */
	children?: readonly BotChoiceOption[];
}

export interface BotChoicePickerProps {
	/** The stored identity value; `""` means "inherit the default". */
	value: string;
	options: readonly BotChoiceOption[];
	onChange(value: string): void;
	/** Label of the row that clears the field. */
	inheritLabel: string;
	/** One-line consequence under the inherit row's label. */
	inheritDescription?: string;
	/** Trigger text when the field is empty and there is no row for it. */
	placeholder: string;
	searchPlaceholder: string;
	emptyLabel: string;
	ariaLabel: string;
	/** Stable hook for the probe and the tests: which catalog this picker lists. */
	field: "model" | "preset" | "template" | "permission" | "codeMode" | "computerLevel" | "engine";
	disabled?: boolean;
	/** Marks rendered after the trigger's text — the model field's level
	 *  readout, so the closed trigger says what the bot will run at. */
	trailing?: ReactNode;
	/** Thinking ladder of the highlighted MODEL, seated under the list — the
	 *  same place the composer's model menu puts it. Only meaningful on the
	 *  model field: the level is part of a bot's model selector
	 *  (`provider/id:level`), so choosing it here is choosing how the bot
	 *  thinks on the model it runs. */
	thinking?: {
		level: BotThinkingSuffix | null;
		/** `null` = the highlighted model has no controllable ladder. */
		ladder: ModelLadder | null;
		/** Rungs above this one are capped (the model's own top). */
		onCommit(level: BotThinkingSuffix | null): void;
	};
	/** Optional dual-tab header rendererd at the top of the popup (model/local
	 *  engine picker). The caller owns tab state; the picker just renders. */
	tabs?: ReactNode;
	/** Optional footer rendered under the list (Refresh / Sign-in actions). */
	footer?: ReactNode;
}

interface VisibleRow {
	key: string;
	kind: "inherit" | "current" | "option" | "group" | "child";
	value: string;
	label: string;
	description?: string;
	group?: string;
	selected: boolean;
	disabled?: boolean;
	dot?: "ok" | "warn" | "off";
	/** Depth in the visible list (group=0, its model children=1). */
	depth: number;
}

function Chevron(): ReactNode {
	return (
		<svg viewBox="0 0 16 16" className="gui-bot-picker-chev" aria-hidden="true">
			<path
				d="M4.5 6.5 8 10l3.5-3.5"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.6"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}

function Check(): ReactNode {
	return (
		<svg viewBox="0 0 16 16" className="gui-bot-picker-check" aria-hidden="true">
			<path
				d="m3.5 8.5 3 3 6-7"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.8"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}

export function BotChoicePicker({
	value,
	options,
	onChange,
	inheritLabel,
	inheritDescription,
	placeholder,
	searchPlaceholder,
	emptyLabel,
	ariaLabel,
	field,
	disabled = false,
	thinking,
	trailing,
	tabs,
	footer,
}: BotChoicePickerProps): ReactNode {
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [highlight, setHighlight] = useState(0);
	const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<string>>(new Set());
	const triggerRef = useRef<HTMLButtonElement | null>(null);
	const searchRef = useRef<HTMLInputElement | null>(null);
	const listRef = useRef<HTMLDivElement | null>(null);
	const { anchorRef, renderMenu } = useFloatingMenu(open, setOpen, {
		className: "gui-bot-picker-panel",
		// A picker is a select, not a context menu: hang below the trigger and
		// flip up only on bottom overflow (mid-dialog fields must not cover the
		// rows above), on our own opaque surface (material off — the panel
		// class below paints the solid fill, since description rows over dense
		// form text read straight through the shared glass).
		flipMode: "overflow",
		material: false,
	});

	const attachTrigger = (node: HTMLButtonElement | null): void => {
		triggerRef.current = node;
		anchorRef(node);
	};

	const storedLabel = useMemo(() => options.find(option => option.value === value)?.label ?? value, [options, value]);

	const rows = useMemo((): VisibleRow[] => {
		const searching = query.trim().length > 0;
		const matched = searching
			? options.filter(
					option =>
						matchesFuzzyQuery(query, `${option.group ?? ""} ${option.label} ${option.value}`) ||
						option.children?.some(child => matchesFuzzyQuery(query, `${child.label} ${child.value}`)),
				)
			: options;
		const visible: VisibleRow[] = [];
		if (matchesFuzzyQuery(query, inheritLabel)) {
			visible.push({
				key: "\u0000inherit",
				kind: "inherit",
				value: "",
				label: inheritLabel,
				description: inheritDescription,
				selected: value === "",
				depth: 0,
			});
		}
		// A stored value with no row (a deleted preset, a role alias) is pinned
		// above the catalog: dropping it from the list would show the field as
		// unset and let the next save erase it.
		if (value !== "" && !options.some(option => option.value === value) && matchesFuzzyQuery(query, value)) {
			visible.push({ key: "\u0000current", kind: "current", value, label: value, selected: true, depth: 0 });
		}
		for (const option of matched) {
			const isGroup = option.children !== undefined;
			visible.push({
				key: option.value,
				kind: isGroup ? "group" : "option",
				value: option.value,
				label: option.label,
				description: option.description,
				group: option.group,
				selected: option.value === value,
				disabled: option.disabled === true,
				dot: option.dot,
				depth: 0,
			});
			if (isGroup && (searching || expandedGroups.has(option.value))) {
				for (const child of option.children ?? []) {
					// While searching, only matching sub-rows show — a group whose
					// name misses but a model hits still surfaces that model.
					if (searching && !matchesFuzzyQuery(query, `${child.label} ${child.value}`)) continue;
					visible.push({
						key: `${option.value}\u0000${child.value}`,
						kind: "child",
						value: child.value,
						label: child.label,
						description: child.description,
						selected: child.value === value,
						disabled: child.disabled === true,
						dot: child.dot,
						depth: 1,
					});
				}
			}
		}
		return visible;
	}, [options, query, value, inheritLabel, inheritDescription, expandedGroups]);

	useEffect(() => {
		if (!open) return;
		setQuery("");
		setHighlight(0);
		// The search field takes focus so the keyboard can narrow and pick
		// without reaching for the pointer first.
		const id = requestAnimationFrame(() => searchRef.current?.focus());
		return () => cancelAnimationFrame(id);
	}, [open]);

	// Escape belongs to the open list, not to the dialog behind it.
	useEffect(() => {
		if (!open) return;
		const onKey = (event: KeyboardEvent): void => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			event.stopPropagation();
			setOpen(false);
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [open]);

	useEffect(() => {
		setHighlight(current => (current >= rows.length ? Math.max(0, rows.length - 1) : current));
	}, [rows.length]);

	const commit = (next: string): void => {
		setOpen(false);
		if (next !== value) onChange(next);
		triggerRef.current?.focus();
	};

	const toggleGroup = (groupValue: string): void => {
		setExpandedGroups(previous => {
			const next = new Set(previous);
			if (next.has(groupValue)) next.delete(groupValue);
			else next.add(groupValue);
			return next;
		});
	};

	const onSearchKeyDown = (event: React.KeyboardEvent): void => {
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			if (rows.length === 0) return;
			const delta = event.key === "ArrowDown" ? 1 : -1;
			setHighlight(current => (current + delta + rows.length) % rows.length);
			return;
		}
		if (event.key === "Enter") {
			event.preventDefault();
			const row = rows[highlight];
			if (!row || row.disabled) return;
			if (row.kind === "group") toggleGroup(row.value);
			else commit(row.value);
		}
	};

	useEffect(() => {
		if (!open) return;
		listRef.current?.querySelector<HTMLElement>(`[data-bot-picker-row="${highlight}"]`)?.scrollIntoView({
			block: "nearest",
		});
	}, [open, highlight]);

	let lastGroup: string | undefined;
	const listId = `gui-bot-picker-${field}-list`;
	const optionId = (index: number): string => `gui-bot-picker-${field}-option-${index}`;
	const listRows = rows.map((row, index) => {
		const header = row.group !== undefined && row.group !== lastGroup ? row.group : undefined;
		lastGroup = row.group ?? lastGroup;
		const isGroup = row.kind === "group";
		const expanded = expandedGroups.has(row.value);
		return (
			<div key={row.key}>
				{header !== undefined ? <div className="gui-bot-picker-group">{header}</div> : null}
				<button
					type="button"
					role={isGroup ? undefined : "option"}
					id={optionId(index)}
					aria-selected={isGroup ? undefined : row.selected}
					aria-expanded={isGroup ? expanded : undefined}
					disabled={row.disabled}
					data-bot-picker-row={index}
					data-bot-picker-value={row.value}
					data-bot-picker-kind={row.kind}
					data-bot-picker-depth={row.depth}
					className={`gui-bot-picker-option${row.selected ? " gui-bot-picker-option--selected" : ""}${
						index === highlight ? " gui-bot-picker-option--hl" : ""
					}${row.disabled ? " gui-bot-picker-option--disabled" : ""}${
						isGroup ? " gui-bot-picker-option--group" : ""
					}`}
					onMouseEnter={() => setHighlight(index)}
					onClick={() => {
						if (isGroup) {
							toggleGroup(row.value);
							return;
						}
						if (!row.disabled) commit(row.value);
					}}
				>
					<span className="gui-bot-picker-copy">
						<span className="gui-bot-picker-label">
							{row.dot ? (
								<span
									className={`gui-bot-picker-dot gui-bot-picker-dot--${row.dot}`}
									data-bot-picker-dot={row.dot}
									aria-hidden="true"
								/>
							) : null}
							{isGroup ? <span aria-hidden="true">{expanded ? "▾ " : "▸ "}</span> : null}
							{row.label}
						</span>
						{row.description ? <span className="gui-bot-picker-desc">{row.description}</span> : null}
					</span>
					{row.selected ? <Check /> : null}
				</button>
			</div>
		);
	});

	return (
		<div className="gui-bot-picker">
			<button
				ref={attachTrigger}
				type="button"
				className="gui-bot-picker-trigger"
				data-bot-picker={field}
				data-bot-picker-value={value}
				aria-label={ariaLabel}
				aria-haspopup="listbox"
				aria-expanded={!disabled && open}
				disabled={disabled}
				onClick={() => {
					if (!disabled) setOpen(previous => !previous);
				}}
			>
				<span className={`gui-bot-picker-text${value === "" ? " gui-bot-picker-text--empty" : ""}`}>
					{value === "" ? placeholder : storedLabel}
				</span>
				{trailing}
				<Chevron />
			</button>
			{renderMenu(
				<div className="gui-bot-picker-body">
					{tabs}
					<div className="gui-bot-picker-search">
						{/* Focus stays in this field while ↑/↓ move the highlight, so it
						 *  is the combobox and the highlighted option is announced
						 *  through aria-activedescendant — a listbox whose options are
						 *  never focused needs that link or the choice is invisible to
						 *  a screen reader. */}
						<input
							ref={searchRef}
							className="gui-bot-picker-input"
							role="combobox"
							aria-expanded
							aria-controls={listId}
							aria-activedescendant={rows[highlight] ? optionId(highlight) : undefined}
							value={query}
							onChange={event => setQuery(event.target.value)}
							onKeyDown={onSearchKeyDown}
							placeholder={searchPlaceholder}
							aria-label={searchPlaceholder}
						/>
					</div>
					<div className="gui-bot-picker-list" role="listbox" aria-label={ariaLabel} ref={listRef}>
						{rows.length === 0 ? <div className="gui-bot-picker-empty">{emptyLabel}</div> : listRows}
					</div>
					{/* The ladder closes the panel, the same seat it takes in the
					 *  composer's model menu. It belongs to the HIGHLIGHTED model
					 *  rather than the committed one: a model change re-reads the
					 *  ladder, and offering rungs of the previous model while a new
					 *  row is highlighted would commit a level that model may not
					 *  have. */}
					{footer}
					{thinking?.ladder ? (
						<div className="gui-bot-picker-think">
							<ThinkingSection
								value={thinking.level}
								efforts={thinking.ladder.efforts}
								ceiling={thinking.ladder.ceiling}
								onCommit={level => thinking.onCommit(level as BotThinkingSuffix | null)}
							/>
						</div>
					) : null}
				</div>,
			)}
		</div>
	);
}
