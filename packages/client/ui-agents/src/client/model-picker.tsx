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

import { t } from "@musepi/client-core";
import { ModelBrandIcon } from "@musepi/client-core/src/components/model-brand-icon";
import { matchesFuzzyQuery } from "@musepi/client-core/src/lib/fuzzy-model-match";
import { tapFeedback } from "@musepi/client-core/src/lib/haptic";
import { getLocalAgentsController, type LocalAgentsSnapshot } from "@musepi/client-core/src/lib/local-agents-store";
import { useSlidingThumb } from "@musepi/client-core/src/lib/use-sliding-thumb";
import { ThinkingSection } from "@musepi/client-ui-composer/src/composer/ThinkingSelector";
import { Icon, useFloatingMenu } from "@musepi/client-ui-primitives";
import { useScrollShadow } from "@musepi/client-ui-primitives/client";
import { thinkingLabel } from "@musepi/client-ui-settings-form";
import {
	Fragment,
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { BotEngineBadge } from "./bot-engine-badge";
import type { ModelLadder } from "./use-model-ladder";

/** One selectable identity and how the list presents it. */
export interface BotChoiceOption {
	/** Exactly what choosing this row writes into the identity. */
	value: string;
	label: string;
	/** Optional closed-trigger text override (e.g. engine + detected default model). */
	triggerLabel?: string;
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
	/** The catalog-default row (daemon-marked via pickDefaultAvailableModel). */
	isDefault?: boolean;
}

/** One left-rail category of the model picker: the built-in engine, one
 *  detected local agent engine, or the empty local placeholder. */
export interface BotChoiceCategory {
	id: string;
	kind: "builtin" | "local";
	label: string;
	/** Right-pane heading; defaults to `label`. */
	heading?: string;
	/** One-line status / engine state under the heading. */
	description?: string;
	/** Optional status dot on the rail item (login/detected state). */
	dot?: "ok" | "warn" | "off";
	/** Rail glyph (built-in icon or engine badge). */
	icon?: ReactNode;
	options: readonly BotChoiceOption[];
	/** Whether the inherit/default row applies to this category (built-in only). */
	allowInherit?: boolean;
	/** Empty-list copy override (e.g. "no local agents detected yet"). */
	emptyLabel?: string;
}

export interface BotChoicePickerProps {
	/** The stored identity value; `""` means "inherit the default". */
	value: string;
	options?: readonly BotChoiceOption[];
	/** Rail categories (model picker): renders the left category rail and
	 *  filters the right list to the active category instead of `options`. */
	categories?: readonly BotChoiceCategory[];
	/** Controlled active category id (rail mode). */
	category?: string;
	onCategoryChange?(category: string): void;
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
	field: "model" | "preset" | "template" | "permission" | "codeMode" | "computerLevel" | "workSurface" | "engine";
	disabled?: boolean;
	/** Marks rendered after the trigger's text — the model field's level
	 *  readout, so the closed trigger says what the bot will run at. */
	trailing?: ReactNode;
	/** Optional footer rendered under the list (the local agent categories'
	 *  door to Settings → Models → Local agents). */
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

/** CLI prompt glyph (`>_`): the local-agent tab's one footer door names the
 *  CLI world without borrowing an action button's icon. */
function TerminalGlyph(): ReactNode {
	return (
		<svg viewBox="0 0 16 16" className="gui-bot-picker-manage-icon" aria-hidden="true">
			<path
				d="M3 4.5 6.4 8 3 11.5M8.2 11.5h4.6"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.4"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}

function ArrowRight(): ReactNode {
	return (
		<svg viewBox="0 0 16 16" className="gui-bot-picker-manage-go" aria-hidden="true">
			<path
				d="m6 3.5 4.5 4.5L6 12.5"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}

const EMPTY_PICKER_OPTIONS: readonly BotChoiceOption[] = [];

/** The provider-filter radio meaning "every provider in the built-in list". */
export const ALL_MODEL_PROVIDERS = "__all__";

export interface ModelProviderFilter {
	id: string;
	label: string;
	sampleModelId: string;
	count: number;
}

/** Built-in model values are `provider/modelId` (the same identity grammar
 *  as the workbench model menu); the built-in list is grouped by provider. */
function optionProvider(option: BotChoiceOption): { id: string; label: string; modelId: string } {
	const slash = option.value.indexOf("/");
	const hasProvider = slash > 0;
	const id = hasProvider ? option.value.slice(0, slash) : option.group?.trim() || option.value;
	const modelId = hasProvider ? option.value.slice(slash + 1) : option.value;
	return { id, label: option.group?.trim() || id, modelId };
}

/** Providers present in the built-in catalog, in first-appearance order
 *  (matches the list's provider grouping): one chip per provider id, labelled
 *  with the caller's provider display label. */
export function modelProviderFilters(options: readonly BotChoiceOption[]): ModelProviderFilter[] {
	const byProvider = new Map<string, ModelProviderFilter>();
	for (const option of options) {
		const provider = optionProvider(option);
		if (!provider.id) continue;
		const existing = byProvider.get(provider.id);
		if (existing) existing.count += 1;
		else {
			byProvider.set(provider.id, {
				id: provider.id,
				label: provider.label,
				sampleModelId: provider.modelId,
				count: 1,
			});
		}
	}
	return [...byProvider.values()];
}

export function BotChoicePicker({
	value,
	options = EMPTY_PICKER_OPTIONS,
	categories,
	category,
	onCategoryChange,
	onChange,
	inheritLabel,
	inheritDescription,
	placeholder,
	searchPlaceholder,
	emptyLabel,
	ariaLabel,
	field,
	disabled = false,
	trailing,
	footer,
}: BotChoicePickerProps): ReactNode {
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [highlight, setHighlight] = useState(0);
	const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<string>>(new Set());
	const [providerFilter, setProviderFilter] = useState<string>(ALL_MODEL_PROVIDERS);
	const [internalCategory, setInternalCategory] = useState<string>(() => categories?.[0]?.id ?? "");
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
		// Shared picker scroll contract: the clamped menu wrapper never scrolls;
		// search/footer stay fixed and `.gui-picker-list` is the only scroller.
		scroll: "inner",
	});

	const attachTrigger = (node: HTMLButtonElement | null): void => {
		triggerRef.current = node;
		anchorRef(node);
	};

	// Rail mode (model picker): the built-in engine and every local agent
	// engine are sibling categories. The rail reuses the workbench model menu's
	// shared `.gui-model-rail*` CSS contract + `useSlidingThumb` + scroll shadow
	// and the same data-rail-key / arrow key / hover tip behaviour, so the two
	// surfaces cannot drift visually. Non-rail pickers keep the flat list.
	const railMode = categories !== undefined && categories.length > 0;
	const requestedCategory = category ?? internalCategory;
	// A local-bound bot whose engine list is still loading (or is empty) keeps
	// its local world: show the empty local placeholder rather than jumping to
	// the built-in category until the real engine category arrives.
	const activeCategory = railMode
		? (categories.find(item => item.id === requestedCategory) ??
			(requestedCategory.startsWith("local:")
				? categories.find(item => item.id === "local:__empty__")
				: undefined) ??
			categories[0])
		: undefined;
	const activeCategoryId = activeCategory?.id ?? "";
	const sourceOptions = activeCategory ? activeCategory.options : options;
	const builtinProviderMode = railMode && activeCategory?.kind === "builtin";
	const providerFilters = useMemo(
		() => (builtinProviderMode ? modelProviderFilters(sourceOptions) : []),
		[builtinProviderMode, sourceOptions],
	);
	const activeProviderId =
		builtinProviderMode && providerFilters.some(item => item.id === providerFilter)
			? providerFilter
			: ALL_MODEL_PROVIDERS;
	const scopedOptions =
		activeProviderId === ALL_MODEL_PROVIDERS
			? sourceOptions
			: sourceOptions.filter(option => optionProvider(option).id === activeProviderId);
	const providerKey = providerFilters.map(item => item.id).join("|");

	const railRef = useRef<HTMLDivElement | null>(null);
	const railScrollRef = useRef<HTMLDivElement | null>(null);
	const providerScrollRef = useRef<HTMLDivElement | null>(null);
	const {
		setRoot: setThumbRoot,
		thumbRef,
		place: placeThumb,
		onScroll: placeThumbOnScroll,
	} = useSlidingThumb(railMode ? activeCategoryId : null);
	useScrollShadow(railScrollRef);
	useScrollShadow(providerScrollRef);
	const setRail = useCallback(
		(el: HTMLDivElement | null): void => {
			railRef.current = el;
			railScrollRef.current = el;
			setThumbRoot(el);
		},
		[setThumbRoot],
	);
	const [railTip, setRailTip] = useState<{ text: string; left: number; top: number; flip: boolean } | null>(null);
	const railTipTimer = useRef(0);
	const railTipShownAt = useRef(0);
	const hideRailTip = useCallback((): void => {
		window.clearTimeout(railTipTimer.current);
		setRailTip(null);
		railTipShownAt.current = performance.now();
	}, []);
	const onRailScroll = useCallback((): void => {
		hideRailTip();
		placeThumb();
	}, [hideRailTip, placeThumb]);
	const showRailTip = useCallback((el: HTMLElement, immediate: boolean): void => {
		window.clearTimeout(railTipTimer.current);
		const warm = performance.now() - railTipShownAt.current < 400;
		const show = (): void => {
			if (!el.isConnected) return;
			const label = el.getAttribute("aria-label") ?? "";
			if (!label) return;
			const box = el.getBoundingClientRect();
			const flip = box.right + 16 + 240 > window.innerWidth;
			setRailTip({ text: label, left: flip ? box.left - 8 : box.right + 8, top: box.top + box.height / 2, flip });
			railTipShownAt.current = performance.now();
		};
		if (immediate || warm) show();
		else railTipTimer.current = window.setTimeout(show, 450);
	}, []);
	useEffect(() => () => window.clearTimeout(railTipTimer.current), []);

	// Switching category is a fresh view: the old query/provider must not hide
	// the new category's rows, and nested profile groups start folded.
	useEffect(() => {
		setQuery("");
		setHighlight(0);
		setExpandedGroups(new Set());
		setProviderFilter(ALL_MODEL_PROVIDERS);
	}, [activeCategoryId]);

	// A catalog refresh can remove the provider that was filtering the built-in
	// list; fall back to "all" instead of leaving an empty filtered list.
	useEffect(() => {
		if (providerFilter === ALL_MODEL_PROVIDERS) return;
		if (providerKey.split("|").includes(providerFilter)) return;
		setProviderFilter(ALL_MODEL_PROVIDERS);
	}, [providerFilter, providerKey]);

	const storedLabel = useMemo(() => {
		if (railMode && categories) {
			for (const item of categories) {
				// A local CLI-default binding shows `Engine · DefaultModel` when
				// the default model is known, else the engine name (category label).
				if (item.kind === "local" && item.id === value) {
					const matched = item.options.find(opt => opt.value === value);
					return matched?.triggerLabel ?? item.label;
				}
				for (const option of item.options) {
					if (option.value === value) return option.triggerLabel ?? option.label;
					const child = option.children?.find(candidate => candidate.value === value);
					if (child) {
						if (child.triggerLabel) return child.triggerLabel;
						return child.value === `local:${option.value}` ? option.label : child.label;
					}
				}
			}
			return value;
		}
		const direct = options.find(option => option.value === value);
		if (direct) return direct.triggerLabel ?? direct.label;
		// An enumerated model child (`local:<engine>/<model>`) names the trigger
		// by the model's own label, not the raw stored route. The CLI-default
		// fallback child (`local:<engine>` with no model) names it by the
		// engine (plus detected default model when known).
		for (const option of options) {
			const child = option.children?.find(candidate => candidate.value === value);
			if (child) {
				if (child.triggerLabel) return child.triggerLabel;
				return child.value === `local:${option.value}` ? option.label : child.label;
			}
		}
		return value;
	}, [categories, options, railMode, value]);

	const rows = useMemo((): VisibleRow[] => {
		const searching = query.trim().length > 0;
		const matched = searching
			? scopedOptions.filter(
					option =>
						matchesFuzzyQuery(query, `${option.group ?? ""} ${option.label} ${option.value}`) ||
						option.children?.some(child => matchesFuzzyQuery(query, `${child.label} ${child.value}`)),
				)
			: scopedOptions;
		const visible: VisibleRow[] = [];
		const allowInherit = railMode ? activeCategory?.allowInherit === true : true;
		if (allowInherit && matchesFuzzyQuery(query, inheritLabel)) {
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
		// A stored value with no row (a deleted preset, a role alias, a model
		// removed from the catalog) is pinned above the catalog inside the
		// category that owns it: dropping it would show the field as unset and
		// let the next save erase it. Pinning checks the FULL category catalog,
		// not the provider-filtered slice: a built-in model that exists under
		// another provider is not "missing" just because the chip filter hides
		// it, while a genuinely removed value stays pinned in the built-in
		// category even while another provider is selected.
		const selectsChild = (option: BotChoiceOption): boolean =>
			option.children?.some(child => child.value === value) === true;
		const needsPin = value !== "" && !sourceOptions.some(option => option.value === value || selectsChild(option));
		if (needsPin && matchesFuzzyQuery(query, value)) {
			let belongsHere = true;
			if (railMode && activeCategory && categories) {
				const owner = modelCategoryForRoute(value);
				const ownerExists = categories.some(item => item.id === owner);
				belongsHere = ownerExists ? owner === activeCategory.id : true;
			}
			if (belongsHere) {
				visible.push({ key: "\u0000current", kind: "current", value, label: value, selected: true, depth: 0 });
			}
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
				selected: option.value === value || selectsChild(option),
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
	}, [
		activeCategory,
		categories,
		expandedGroups,
		inheritDescription,
		inheritLabel,
		query,
		railMode,
		scopedOptions,
		sourceOptions,
		value,
	]);

	const switchCategory = useCallback(
		(nextId: string): void => {
			if (!railMode || !categories) return;
			if (nextId === activeCategoryId) return;
			if (!categories.some(item => item.id === nextId)) return;
			tapFeedback(1);
			if (onCategoryChange) onCategoryChange(nextId);
			else setInternalCategory(nextId);
			setQuery("");
			setHighlight(0);
			setExpandedGroups(new Set());
			window.requestAnimationFrame(() => searchRef.current?.focus());
		},
		[railMode, categories, activeCategoryId, onCategoryChange],
	);
	const switchCategoryBy = useCallback(
		(delta: number, fromId?: string): void => {
			if (!railMode || !categories) return;
			const baseId = fromId ?? activeCategoryId;
			const index = categories.findIndex(item => item.id === baseId);
			if (index < 0) return;
			const next = categories[(index + delta + categories.length) % categories.length];
			if (next) switchCategory(next.id);
		},
		[railMode, categories, activeCategoryId, switchCategory],
	);

	// Provider chip selection filters the built-in catalog only; the search
	// query composes with it (it is NOT cleared here) while the list highlight
	// and group folds reset to the new filtered view.
	const selectProvider = useCallback((nextId: string): void => {
		setProviderFilter(nextId);
		setHighlight(0);
		setExpandedGroups(new Set());
	}, []);

	const onProviderKeyDown = useCallback(
		(event: React.KeyboardEvent<HTMLDivElement>): void => {
			const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
			if (!keys.includes(event.key)) return;
			const items = [
				...(providerScrollRef.current?.querySelectorAll<HTMLElement>("[data-bot-picker-provider]") ?? []),
			];
			if (items.length === 0) return;
			event.preventDefault();
			event.stopPropagation();
			const focusedIndex = items.indexOf(document.activeElement as HTMLElement);
			const currentId =
				focusedIndex >= 0 ? (items[focusedIndex]?.dataset.botPickerProvider ?? activeProviderId) : activeProviderId;
			const currentIndex = Math.max(
				0,
				items.findIndex(item => item.dataset.botPickerProvider === currentId),
			);
			let nextIndex = currentIndex;
			if (event.key === "ArrowLeft") nextIndex = (currentIndex - 1 + items.length) % items.length;
			else if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % items.length;
			else if (event.key === "Home") nextIndex = 0;
			else nextIndex = items.length - 1;
			const next = items[nextIndex];
			const nextId = next?.dataset.botPickerProvider;
			if (!next || !nextId) return;
			selectProvider(nextId);
			window.requestAnimationFrame(() => next.focus());
		},
		[activeProviderId, selectProvider],
	);

	useEffect(() => {
		if (!open) return;
		setQuery("");
		setHighlight(0);
		setProviderFilter(ALL_MODEL_PROVIDERS);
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

	// The rail owns ↑↓ while it holds focus: its rows are one axis. ←→ switch
	// categories from either the rail or the search field (documented shortcut),
	// keeping ⌘/Ctrl-free keys consistent with the workbench menu's arrow nav.
	const onRailKeyDown = useCallback(
		(event: React.KeyboardEvent): void => {
			if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
				event.preventDefault();
				event.stopPropagation();
				// Relative to the focused rail item, so walking the rail with ↑↓
				// then stepping sideways selects the neighbour of the item under
				// focus rather than of a distant active category.
				const rail = railRef.current;
				const focused = document.activeElement as HTMLElement | null;
				const fromId = focused && rail?.contains(focused) ? focused.dataset.railKey : undefined;
				switchCategoryBy(event.key === "ArrowRight" ? 1 : -1, fromId);
				return;
			}
			if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
			const rail = railRef.current;
			if (!rail) return;
			const items = [...rail.querySelectorAll<HTMLElement>("[data-rail-key]")];
			const index = items.indexOf(document.activeElement as HTMLElement);
			if (index < 0) return;
			event.preventDefault();
			event.stopPropagation();
			const delta = event.key === "ArrowDown" ? 1 : -1;
			items[(index + delta + items.length) % items.length]?.focus();
		},
		[switchCategoryBy],
	);

	const onSearchKeyDown = (event: React.KeyboardEvent): void => {
		if (railMode && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
			event.preventDefault();
			event.stopPropagation();
			switchCategoryBy(event.key === "ArrowRight" ? 1 : -1);
			return;
		}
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
	const providerVisible = railMode && activeCategory?.kind === "builtin" && providerFilters.length > 0;
	const providerRow = providerVisible ? (
		<div
			ref={providerScrollRef}
			className="gui-fade-scroll gui-bot-picker-provider-scroll"
			role="radiogroup"
			aria-label={t("agents.botModelProviderFilter")}
			aria-controls={listId}
			data-bot-picker-providers=""
			onKeyDown={onProviderKeyDown}
		>
			<button
				type="button"
				role="radio"
				aria-checked={activeProviderId === ALL_MODEL_PROVIDERS}
				tabIndex={activeProviderId === ALL_MODEL_PROVIDERS ? 0 : -1}
				className={`gui-bot-picker-provider-chip${
					activeProviderId === ALL_MODEL_PROVIDERS ? " gui-bot-picker-provider-chip--on" : ""
				}`}
				data-bot-picker-provider={ALL_MODEL_PROVIDERS}
				data-bot-picker-provider-count={sourceOptions.length}
				title={t("agents.botModelProviderAll")}
				onClick={() => selectProvider(ALL_MODEL_PROVIDERS)}
			>
				<span className="gui-bot-picker-provider-icon" aria-hidden="true">
					<Icon name="apps-2-ai" className="h-3.5 w-3.5" />
				</span>
				<span className="gui-bot-picker-provider-label">{t("agents.botModelProviderAll")}</span>
			</button>
			{providerFilters.map(item => {
				const on = activeProviderId === item.id;
				return (
					<button
						key={item.id}
						type="button"
						role="radio"
						aria-checked={on}
						tabIndex={on ? 0 : -1}
						className={`gui-bot-picker-provider-chip${on ? " gui-bot-picker-provider-chip--on" : ""}`}
						data-bot-picker-provider={item.id}
						data-bot-picker-provider-count={item.count}
						title={item.label}
						onClick={() => selectProvider(item.id)}
					>
						<span className="gui-bot-picker-provider-icon" aria-hidden="true">
							<ModelBrandIcon provider={item.id} modelId={item.sampleModelId} size={14} />
						</span>
						<span className="gui-bot-picker-provider-label">{item.label}</span>
					</button>
				);
			})}
		</div>
	) : null;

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

	const searchBox = (
		<div className="gui-picker-search gui-bot-picker-search">
			{/* Focus stays in this field while ↑/↓ move the highlight, so it
			 *  is the combobox and the highlighted option is announced
			 *  through aria-activedescendant — a listbox whose options are
			 *  never focused needs that link or the choice is invisible to
			 *  a screen reader. ←/→ switch rail categories in rail mode. */}
			<input
				ref={searchRef}
				className="gui-bot-picker-input"
				role="combobox"
				aria-expanded
				aria-controls={listId}
				aria-activedescendant={rows[highlight] ? optionId(highlight) : undefined}
				aria-keyshortcuts={railMode ? "ArrowLeft ArrowRight" : undefined}
				value={query}
				onChange={event => setQuery(event.target.value)}
				onKeyDown={onSearchKeyDown}
				placeholder={searchPlaceholder}
				aria-label={searchPlaceholder}
			/>
		</div>
	);

	const listBox = (
		<div className="gui-picker-list gui-bot-picker-list" role="listbox" aria-label={ariaLabel} ref={listRef}>
			{rows.length === 0 ? (
				<div className="gui-bot-picker-empty">{activeCategory?.emptyLabel ?? emptyLabel}</div>
			) : (
				listRows
			)}
		</div>
	);

	const footerSlot =
		footer && (!railMode || activeCategory?.kind === "local") ? (
			<div
				className="gui-bot-picker-footer-slot"
				onClick={event => {
					// The footer's door leaves the picker for Settings: close this
					// list on the same click so its portal cannot float above the
					// page it just opened.
					if ((event.target as HTMLElement | null)?.closest("[data-bot-engine-manage]")) setOpen(false);
				}}
			>
				{footer}
			</div>
		) : null;

	const rail =
		railMode && activeCategory && categories ? (
			<div
				ref={setRail}
				className="gui-model-rail gui-bot-picker-rail gui-fade-scroll"
				role="listbox"
				aria-label={t("agents.botEngineRailLabel")}
				aria-orientation="vertical"
				onKeyDown={onRailKeyDown}
				onScroll={onRailScroll}
			>
				<span className="gui-slide-thumb gui-model-rail-thumb" ref={thumbRef} aria-hidden="true" />
				{categories.map((item, index) => {
					const on = item.id === activeCategory.id;
					return (
						<Fragment key={item.id}>
							{index === 1 ? <span className="gui-model-rail-sep" role="separator" aria-hidden="true" /> : null}
							<button
								type="button"
								role="option"
								aria-selected={on}
								aria-label={item.label}
								data-bot-picker-category={item.id}
								data-bot-picker-category-kind={item.kind}
								data-bot-picker-category-dot={item.dot}
								data-rail-key={item.id}
								data-rail-active={on ? "" : undefined}
								data-thumb-active={on ? "" : undefined}
								className={`gui-model-rail-item gui-bot-picker-rail-item${on ? " gui-model-rail-item--on" : ""}`}
								onPointerEnter={event => showRailTip(event.currentTarget, false)}
								onPointerLeave={hideRailTip}
								onFocus={event => {
									if (event.currentTarget.matches(":focus-visible")) showRailTip(event.currentTarget, true);
								}}
								onBlur={hideRailTip}
								onClick={() => switchCategory(item.id)}
							>
								<span className="gui-bot-picker-rail-glyph" aria-hidden="true">
									{item.icon ?? <Icon name="apps-2-ai" className="h-4 w-4" />}
								</span>
								{item.dot ? (
									<span
										className={`gui-bot-picker-dot gui-bot-picker-dot--${item.dot} gui-bot-picker-rail-dot`}
										data-bot-picker-category-dot={item.dot}
										aria-hidden="true"
									/>
								) : null}
							</button>
						</Fragment>
					);
				})}
			</div>
		) : null;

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
				<div className={`gui-picker-body gui-bot-picker-body${railMode ? " gui-bot-picker-body--rail" : ""}`}>
					{railMode && activeCategory ? (
						<div className="gui-bot-picker-rail-row">
							{railTip
								? createPortal(
										<span
											role="tooltip"
											className="gui-model-rail-tip gui-model-rail-tip--on"
											data-flip={railTip.flip ? "" : undefined}
											style={{ left: railTip.left, top: railTip.top }}
										>
											{railTip.text}
										</span>,
										document.getElementById("root") ?? document.body,
									)
								: null}
							{rail}
							<div className="gui-bot-picker-rail-main">
								<div className="gui-bot-picker-rail-head" data-bot-picker-category-head={activeCategory.id}>
									<span className="gui-bot-picker-rail-headtext">
										<span className="gui-bot-picker-rail-heading" title={activeCategory.label}>
											{activeCategory.heading ?? activeCategory.label}
										</span>
										{activeCategory.description ? (
											<span className="gui-bot-picker-rail-desc">{activeCategory.description}</span>
										) : null}
									</span>
									<span
										className="gui-bot-picker-rail-keys"
										title={t("agents.botEngineRailKeys")}
										aria-hidden="true"
									>
										← →
									</span>
								</div>
								{providerRow}
								{searchBox}
								{listBox}
								{footerSlot}
							</div>
						</div>
					) : (
						<>
							{searchBox}
							{listBox}
							{footerSlot}
						</>
					)}
				</div>,
			)}
		</div>
	);
}

// ── Engine (model/local dual-tab) shared surface ─────────────────────────
// One implementation for the settings dialog and the right-panel manage
// pane: rows hook, option construction, tab header, switch confirmation
// notes, and the part roll after a confirmed switch. Callers keep their
// own save writes; the switch sequence itself lives only here.

/** One local-agent row as `localAgents.list` reports it (picker view). */
export interface LocalEngineRowView {
	id: string;
	name: string;
	kind: string;
	command?: string;
	detected: boolean;
	loginState: boolean | null;
	/** Enumerated models: wire id + display label (catalog display names
	 *  for codex routing groups); plain strings from older daemons read
	 *  as id==label. */
	models?: Array<string | { id: string; label?: string }>;
	/** Default model configured or advertised by this CLI, when detectable. */
	defaultModel?: { id: string; label?: string };
	modelsSource?: string;
	/** The engine declares a listing source (command or config) whose probe
	 *  may still be retried when a cached row arrived with no models. */
	modelsCapable?: boolean;
	/** Daemon-computed: a driver exists for this row (kind + attribution). */
	drivable?: boolean;
	driver?: string;
	badge?: { glyph: string; ink: string };
	/** Copyable sign-in command (daemon-generated from the registry entry);
	 *  absent rows render no Sign-in button (fail-closed). */
	signIn?: string;
	/** Guided login flow kind when the daemon offers one on this platform;
	 *  absent rows keep the manual copy path only. */
	loginFlow?: string;
	/** Guided logout available for this engine. */
	logoutGuided?: boolean;
	/** Named-account profile this row belongs to (id `claude@work`); absent
	 *  on the global account row. */
	profileId?: string;
	profileName?: string;
}

/** The minimal RPC surface the engine surface needs. */
export interface EngineRowsRpc {
	request<T>(method: string, params?: unknown): Promise<T>;
}

const EMPTY_LOCAL_AGENTS_SNAPSHOT: LocalAgentsSnapshot = {
	rows: [],
	loaded: false,
	loading: false,
	refreshing: false,
	error: null,
	fromPersistence: false,
};

const NOOP_LOCAL_AGENTS_SUBSCRIBE = (): (() => void) => () => {};

/** Load local engine rows via the shared headless local-agents catalog store. */
export function useLocalEngineRows(
	rpc: EngineRowsRpc | null,
	enabled: boolean,
): { rows: LocalEngineRowView[]; reload(refresh?: boolean): void } {
	const controller = rpc ? getLocalAgentsController(rpc) : null;
	const subscribe = useCallback(
		(listener: () => void) => (controller ? controller.subscribe(listener) : NOOP_LOCAL_AGENTS_SUBSCRIBE()),
		[controller],
	);
	const getSnapshot = useCallback(
		() => (controller ? controller.getSnapshot() : EMPTY_LOCAL_AGENTS_SNAPSHOT),
		[controller],
	);
	const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

	const reload = useCallback(
		(refresh = false): void => {
			if (!controller) return;
			void controller.load({ refresh, retryEmptyModels: !refresh });
		},
		[controller],
	);

	useEffect(() => {
		if (!controller || !enabled) return;
		controller.resetModelRetry();
		void controller.load({ refresh: false, retryEmptyModels: true });
	}, [controller, enabled]);

	return { rows: snap.rows, reload };
}

export interface EngineOptionLabels {
	notDetected: string;
	signedIn: string;
	signInNeeded: string;
	loginUnknown: string;
	noDriver: string;
	defaultSource: string;
	/** Label for the always-present CLI-default row (localized; callers that
	 *  omit it keep the historical "CLI default"). */
	defaultModel?: string;
	/** Optional guidance under the rail category heading for non-ready states. */
	signInHint?: string;
	notDetectedHint?: string;
	loginUnknownHint?: string;
}

/** Localized engine labels shared by both model pickers (rail categories and
 *  the legacy local options list) so their copy cannot drift. */
export function engineOptionLabels(): EngineOptionLabels {
	return {
		notDetected: t("agents.botEngineNotDetected"),
		signedIn: t("agents.botEngineSignedIn"),
		signInNeeded: t("agents.botEngineSignInNeeded"),
		loginUnknown: t("agents.botEngineLoginUnknown"),
		noDriver: t("agents.botEngineNoDriver"),
		defaultSource: t("agents.botEngineDefaultSource"),
		defaultModel: t("agents.botEngineCliDefault"),
		signInHint: t("agents.botEngineSignInNeededHint"),
		notDetectedHint: t("agents.botEngineNotDetectedHint"),
		loginUnknownHint: t("agents.botEngineLoginUnknownHint"),
	};
}

/** Local-tab options: one expandable group per base engine. Named-account
 *  profile rows (W338) nest as children of their base CLI group first
 *  (each with its own login dot/state and model sub-rows), then the
 *  global account's enumerated models (or the labelled CLI-default
 *  fallback). Greyed when undetected or undriven; undetected engines
 *  stay visible as placeholders. */
export function localEngineOptions(rows: readonly LocalEngineRowView[], labels: EngineOptionLabels): BotChoiceOption[] {
	const stateOf = (row: LocalEngineRowView): { dot: BotChoiceOption["dot"]; word: string; drivable: boolean } => {
		const drivable = row.drivable ?? (row.kind === "acp" || row.kind === "codex" || row.kind === "claude");
		return {
			drivable,
			dot: (!row.detected
				? "off"
				: row.loginState
					? "ok"
					: row.loginState === false
						? "warn"
						: "off") as BotChoiceOption["dot"],
			word: !row.detected
				? labels.notDetected
				: row.loginState === true
					? labels.signedIn
					: row.loginState === false
						? labels.signInNeeded
						: labels.loginUnknown,
		};
	};
	const defaultChild = (row: LocalEngineRowView, hasModels: boolean): BotChoiceOption => {
		const baseLabel = labels.defaultModel ?? "Engine default (CLI default)";
		const resolvedDefault = localEngineDefaultModelLabel(row);
		const engineLabel = row.profileName ?? row.name;
		return {
			value: `local:${row.id}`,
			label: inheritLabel(baseLabel, resolvedDefault),
			...(resolvedDefault ? { triggerLabel: `${engineLabel} · ${resolvedDefault}` } : {}),
			...(hasModels ? {} : { description: labels.defaultSource }),
		};
	};
	const modelChildren = (row: LocalEngineRowView, includeDefault: boolean): BotChoiceOption[] => {
		const models = row.models ?? [];
		const children: BotChoiceOption[] = [];
		// The base row's own value is the bare engine id (a group toggle, not a
		// selectable value), so its CLI-default binding (`local:<engine>`) must
		// be a child row even when models were enumerated — otherwise a bot
		// bound to the CLI default shows its raw route and cannot reselect it.
		if (includeDefault || models.length === 0) children.push(defaultChild(row, models.length > 0));
		for (const model of models) {
			const id = typeof model === "string" ? model : model.id;
			const label = typeof model === "string" ? model : (model.label ?? model.id);
			children.push({ value: `local:${row.id}/${id}`, label });
		}
		return children;
	};
	const groups = new Map<string, { base?: LocalEngineRowView; profiles: LocalEngineRowView[] }>();
	for (const row of rows) {
		const baseId = row.id.split("@")[0] ?? row.id;
		const group = groups.get(baseId) ?? { profiles: [] as LocalEngineRowView[] };
		if (row.profileId) group.profiles.push(row);
		else group.base = row;
		groups.set(baseId, group);
	}
	const options: BotChoiceOption[] = [];
	for (const [baseId, group] of groups) {
		const base = group.base;
		if (!base) continue;
		const { dot, word, drivable } = stateOf(base);
		const profileChildren: BotChoiceOption[] = group.profiles.map(profile => {
			const state = stateOf(profile);
			return {
				value: `local:${profile.id}`,
				label: profile.profileName ?? profile.id,
				description: `${state.word}${state.drivable ? "" : ` · ${labels.noDriver}`}`,
				disabled: !profile.detected || !state.drivable,
				dot: state.dot,
				children: modelChildren(profile, false),
			};
		});
		options.push({
			value: baseId,
			label: base.name,
			description: `${word}${drivable ? "" : ` · ${labels.noDriver}`}`,
			disabled: !base.detected || !drivable,
			dot,
			children: [...profileChildren, ...modelChildren(base, true)],
		});
	}
	return options;
}

/** Rail category id of the built-in engine family. */
export const BUILTIN_MODEL_CATEGORY = "builtin";

/** Rail category id for a local engine id (`codex` → `local:codex`). */
export function localEngineCategoryId(engineId: string): string {
	const id =
		engineId
			.trim()
			.replace(/^local:/, "")
			.split("/")[0] ?? "";
	return id ? `local:${id}` : BUILTIN_MODEL_CATEGORY;
}

/** The rail category a stored route belongs to (`local:codex/...` → local:codex;
 *  built-in values, and empty, belong to the built-in engine). */
export function modelCategoryForRoute(route: string | undefined): string {
	const parts = localEngineRouteParts(route);
	return parts ? localEngineCategoryId(parts.engineId) : BUILTIN_MODEL_CATEGORY;
}

/** Built-in engine category: catalog models + the inherit/default row. */
export function builtinModelCategory(
	options: readonly BotChoiceOption[],
	label: string,
	description?: string,
): BotChoiceCategory {
	return {
		id: BUILTIN_MODEL_CATEGORY,
		kind: "builtin",
		label,
		heading: label,
		...(description ? { description } : {}),
		icon: <Icon name="apps-2-ai" className="h-4 w-4" />,
		options,
		allowInherit: true,
	};
}

/** Convert the legacy engine groups into rail categories: one per local agent
 *  engine with its CLI default row, models and profile groups directly in the
 *  right list. Undetected / driver-less engines keep their rail entry (with a
 *  status dot + explanatory state) and disabled rows so the state stays
 *  inspectable instead of vanishing. */
export function localEngineCategories(
	rows: readonly LocalEngineRowView[],
	labels: EngineOptionLabels,
): BotChoiceCategory[] {
	return localEngineOptions(rows, labels).map(option => {
		const baseRow = rows.find(
			row => !row.profileId && (row.id === option.value || row.id.split("@")[0] === option.value),
		);
		let description = option.description;
		if (baseRow) {
			const detected = baseRow.detected !== false;
			const drivable =
				baseRow.drivable ?? (baseRow.kind === "acp" || baseRow.kind === "codex" || baseRow.kind === "claude");
			const word = !detected
				? labels.notDetected
				: baseRow.loginState === true
					? labels.signedIn
					: baseRow.loginState === false
						? labels.signInNeeded
						: labels.loginUnknown;
			const hint = !detected
				? labels.notDetectedHint
				: baseRow.loginState === false
					? labels.signInHint
					: baseRow.loginState == null
						? labels.loginUnknownHint
						: undefined;
			description = [word, drivable ? null : labels.noDriver, hint].filter(Boolean).join(" · ");
		}
		const baseDisabled = option.disabled === true;
		const lockRows = (items: readonly BotChoiceOption[]): BotChoiceOption[] =>
			items.map(item => ({
				...item,
				disabled: item.disabled === true || baseDisabled,
				...(item.children ? { children: lockRows(item.children) } : {}),
			}));
		const categoryId = localEngineCategoryId(option.value);
		return {
			id: categoryId,
			kind: "local" as const,
			label: option.label,
			heading: option.label,
			...(description ? { description } : {}),
			...(option.dot ? { dot: option.dot } : {}),
			icon: <BotEngineBadge engine={categoryId} />,
			options: lockRows(option.children ?? []),
			allowInherit: false,
		};
	});
}

/** Placeholder local category when `localAgents.list` returned no engines yet:
 *  keeps the old empty state and the Local Agent settings door reachable from
 *  the rail instead of hiding the local world entirely. */
export function emptyLocalEngineCategory(label: string, description: string, emptyLabel: string): BotChoiceCategory {
	return {
		id: "local:__empty__",
		kind: "local",
		label,
		heading: label,
		description,
		dot: "off",
		icon: <Icon name="terminal-box" className="h-4 w-4" />,
		options: [],
		allowInherit: false,
		emptyLabel,
	};
}

/** Full model-picker rail: built-in engine first, then each local agent engine
 *  (or the empty local placeholder). Shared by the settings dialog and the Bot
 *  management pane so both entry points stay identical. */
export function botModelCategories(
	models: readonly BotChoiceOption[],
	rows: readonly LocalEngineRowView[],
): BotChoiceCategory[] {
	const builtin = builtinModelCategory(models, t("agents.botEngineTabModel"), t("agents.botEngineBuiltinModels"));
	const local = localEngineCategories(rows, engineOptionLabels());
	return [
		builtin,
		...(local.length > 0
			? local
			: [
					emptyLocalEngineCategory(
						t("agents.botEngineTabLocal"),
						t("agents.botEngineNone"),
						t("agents.botEngineLocalEmpty"),
					),
				]),
	];
}

/**
 * The bot's thinking ladder on the panel, under its model field — the seat
 * DS Bot's inline model menu gives the effort slider. The model list only
 * picks WHAT runs; the level (`provider/id:level`) is the other half of the
 * same decision, so it stays visible without reopening the list and never
 * rides inside the list itself.
 *
 * Shared by the settings dialog and the right-panel manage pane so both
 * surfaces keep one label/value row and one slider (ThinkingSection).
 */
export function BotThinkingRow({
	level,
	ladder,
	offLabel,
	showAuto = true,
	onCommit,
}: {
	level: string | null;
	/** `null` / an empty ladder drops the row: the model has no levels. */
	ladder: ModelLadder | null;
	/** Local engines label the null rung by their own default instead of "off". */
	offLabel?: string;
	/** Built-in ladders carry the per-turn `auto` rung; local engines do not. */
	showAuto?: boolean;
	onCommit(level: string | null): void;
}): ReactNode {
	if (!ladder || ladder.efforts.length === 0) return null;
	const valueText = level
		? ["minimal", "low", "medium", "high", "xhigh", "max", "auto"].includes(level)
			? thinkingLabel(level)
			: level
		: (offLabel ?? thinkingLabel(null));
	return (
		<div className="bm-thinking-row" data-bot-thinking="">
			<span className="bm-thinking-label">{t("general.agentInfoThinking")}</span>
			<span className="bm-thinking-value" data-bot-thinking-value="">
				{valueText}
			</span>
			<ThinkingSection
				value={level}
				efforts={ladder.efforts}
				ceiling={ladder.ceiling}
				hideHead
				offLabel={offLabel}
				showAuto={showAuto}
				onCommit={next => onCommit(next)}
			/>
		</div>
	);
}

/** Settings → Models → Local agents tab: the one surface that owns local
 *  agent install/sign-in/refresh/custom entries. The picker footer links to
 *  it instead of repeating those actions (DS Bot parity). */
export const MODEL_SETTINGS_TAB_EVENT = "musepi-gui-open-model-settings-tab";
export const PENDING_MODEL_SETTINGS_TAB_KEY = "musepi-gui-pending-model-settings-tab";
export const LOCAL_AGENT_SETTINGS_TAB = "local";

/**
 * Land on the Local agents settings tab. The settings page may already be
 * mounted (it takes the event) or still be opening from the section event
 * (it consumes the pending tab key on mount, then drops it). Both channels
 * carry the same one-shot target, so a click works from the dialog and the
 * right panel, with Settings open or closed.
 */
export function openLocalAgentSettings(): void {
	try {
		sessionStorage.setItem(PENDING_MODEL_SETTINGS_TAB_KEY, LOCAL_AGENT_SETTINGS_TAB);
	} catch {
		// Storage denied: the tab event below still reaches a mounted page.
	}
	window.dispatchEvent(new CustomEvent("musepi-gui-open-settings-section", { detail: "model" }));
	window.dispatchEvent(new CustomEvent(MODEL_SETTINGS_TAB_EVENT, { detail: LOCAL_AGENT_SETTINGS_TAB }));
}

/**
 * The local engine tab's single footer door. The old row of five buttons
 * (refresh / add / guided sign-in / sign-out / copy sign-in) is gone: those
 * actions all live on Settings → Models → Local agents, and the picker only
 * routes there.
 */
export function LocalAgentSettingsFooter({
	label,
	onNavigate,
}: {
	label: string;
	/** Runs before the hop — the settings dialog passes its close so the modal
	 *  does not stay over the page it just opened. */
	onNavigate?(): void;
}): ReactNode {
	return (
		<div className="gui-picker-footer gui-bot-picker-footer gui-bot-picker-footer--manage">
			<button
				type="button"
				className="gui-bot-picker-manage"
				data-bot-engine-manage=""
				onClick={() => {
					onNavigate?.();
					openLocalAgentSettings();
				}}
			>
				<TerminalGlyph />
				<span className="gui-bot-picker-manage-label">{label}</span>
				<ArrowRight />
			</button>
		</div>
	);
}

export interface EngineSwitchNotes {
	history: string;
	memory: string;
	rooms: string;
	localMcp: string;
	signIn: string;
	privateSide: string;
	/** Model line template containing `{model}` (e.g. "Model: {model}"). */
	model?: string;
	/** Label for a local route with no model segment ("CLI default"). */
	localDefault?: string;
	/** Display name of the built-in engine family for the structured target block. */
	builtin?: string;
	/** Fallback model label for a built-in target with no explicit model. */
	defaultModel?: string;
}

/** Split `local:<engineId>[/<model>]`; the model keeps every slash it has. */
export function localEngineRouteParts(route: string | undefined): { engineId: string; model?: string } | null {
	const raw = route?.trim() ?? "";
	if (!raw.startsWith("local:")) return null;
	const rest = raw.slice("local:".length);
	if (rest === "") return null;
	const slash = rest.indexOf("/");
	if (slash < 0) return { engineId: rest };
	const model = rest.slice(slash + 1).trim();
	return { engineId: rest.slice(0, slash), ...(model ? { model } : {}) };
}

/** Selector `models.detail` uses for a local engine's thinking ladder. */
export function localEngineEffortSelector(route: string | undefined): string {
	const parts = localEngineRouteParts(route);
	if (!parts) return "";
	return parts.model ? `local:${parts.engineId}/${parts.model}` : `local:${parts.engineId}`;
}

/** Display label for a local engine's detected default model, if any. */
export function localEngineDefaultModelLabel(row: LocalEngineRowView | undefined): string | null {
	const label = row?.defaultModel?.label?.trim() || row?.defaultModel?.id?.trim() || "";
	return label || null;
}

/**
 * Whether changing a bot's `engine` route requires the engine-switch
 * confirmation dialog and rolling a fresh conversation part.
 *
 * Switching between concrete models inside the SAME local runtime
 * (`local:opencode/A` -> `local:opencode/B` or `local:opencode` ->
 * `local:opencode/A`) hot-swaps in place via `updateLocalSessionModel` on the
 * running session without restarting the process or rolling the part.
 */
export function requiresBotEngineSwitch(currentRoute: string | undefined, nextRoute: string | undefined): boolean {
	const cur = currentRoute?.trim() ?? "";
	const next = nextRoute?.trim() ?? "";
	if (cur === next) return false;
	const curParts = localEngineRouteParts(cur);
	const nextParts = localEngineRouteParts(next);
	if (curParts && nextParts && curParts.engineId === nextParts.engineId) {
		return false;
	}
	return true;
}

function effortLabel(effort: string | undefined): string {
	const raw = effort?.trim() ?? "";
	if (!raw) return "";
	if (["auto", "minimal", "low", "medium", "high", "xhigh", "max"].includes(raw)) return thinkingLabel(raw);
	return raw;
}

/** Confirmation notes for an engine switch, from the target row's state. */
export function engineSwitchNotes(
	labels: EngineSwitchNotes,
	rows: readonly LocalEngineRowView[],
	nextRoute: string,
	nextModel?: string,
	nextEffort?: string,
): string[] {
	const local = localEngineRouteParts(nextRoute);
	const targetRow = local ? rows.find(row => row.id === local.engineId) : undefined;
	const localWarnings = local
		? [labels.localMcp, ...(targetRow && targetRow.loginState === false ? [labels.signIn] : []), labels.privateSide]
		: [];
	let modelText: string | undefined;
	if (local) {
		const engineName = targetRow?.name?.trim() || local.engineId;
		const defaultBase = labels.localDefault?.trim() ?? "Engine default (CLI default)";
		const model = local.model ?? inheritLabel(defaultBase, localEngineDefaultModelLabel(targetRow));
		const effort = effortLabel(nextEffort);
		modelText = `${engineName} · ${model}${effort ? ` · ${effort}` : ""}`;
	} else {
		const model = nextModel?.trim();
		if (model) modelText = model;
	}
	const template = labels.model?.trim();
	const modelLine =
		template && modelText
			? [template.includes("{model}") ? template.replace("{model}", modelText) : `${template} ${modelText}`]
			: [];
	return [labels.history, labels.memory, labels.rooms, ...modelLine, ...localWarnings];
}

/** Structured confirmation data (W530): the dialog renders a target block,
 *  a kept group, a changes group and warning rows instead of one text blob. */
export interface EngineSwitchSummary {
	target: {
		engine: string;
		model: string;
		/** True when the model is the engine's own default, not a named model. */
		defaultModel: boolean;
		/** True for a `local:<engine>[/<model>]` route (MCP / privacy caveats). */
		local: boolean;
		effort?: string;
	};
	kept: string[];
	changes: string[];
	warnings: Array<{ kind: "localMcp" | "signIn" | "privateSide"; text: string }>;
}

const ENGINE_SWITCH_FALLBACKS = {
	localDefault: "Engine default (CLI default)",
	builtin: "Built-in engine",
	defaultModel: "Engine default",
};

function cleanSwitchText(value: string | undefined): string {
	return value?.trim() ?? "";
}

/**
 * Structured version of {@link engineSwitchNotes}: same inputs and rules,
 * consumed by the engine-switch dialog in both entry points.
 * - local target: engine name from the detected row (fallback id), model id or
 *   the local CLI default, optional effort; warns about MCP/skills, sign-in
 *   (only when the CLI reports `loginState === false`) and private-bot privacy.
 * - built-in target: built-in engine name + target model (or engine default);
 *   no local warnings.
 * - every target keeps history and memory/persona notes and rolls rooms on the
 *   next part.
 */
export function engineSwitchSummary(
	labels: EngineSwitchNotes,
	rows: readonly LocalEngineRowView[],
	nextRoute: string,
	nextModel?: string,
	nextEffort?: string,
): EngineSwitchSummary {
	const local = localEngineRouteParts(nextRoute);
	const effort = effortLabel(nextEffort) || undefined;
	const kept = [cleanSwitchText(labels.history), cleanSwitchText(labels.memory)].filter(Boolean);
	const changes = [cleanSwitchText(labels.rooms)].filter(Boolean);
	if (local) {
		const targetRow = rows.find(row => row.id === local.engineId);
		const engine = cleanSwitchText(targetRow?.name) || local.engineId;
		const defaultBase = cleanSwitchText(labels.localDefault) || ENGINE_SWITCH_FALLBACKS.localDefault;
		const model = local.model ?? inheritLabel(defaultBase, localEngineDefaultModelLabel(targetRow));
		const warnings: EngineSwitchSummary["warnings"] = [];
		const localMcp = cleanSwitchText(labels.localMcp);
		const signIn = cleanSwitchText(labels.signIn);
		const privateSide = cleanSwitchText(labels.privateSide);
		if (localMcp) warnings.push({ kind: "localMcp", text: localMcp });
		if (targetRow && targetRow.loginState === false && signIn) warnings.push({ kind: "signIn", text: signIn });
		if (privateSide) warnings.push({ kind: "privateSide", text: privateSide });
		return {
			target: { engine, model, defaultModel: local.model === undefined, local: true, ...(effort ? { effort } : {}) },
			kept,
			changes,
			warnings,
		};
	}
	const namedModel = cleanSwitchText(nextModel);
	const model = namedModel || cleanSwitchText(labels.defaultModel) || ENGINE_SWITCH_FALLBACKS.defaultModel;
	return {
		target: {
			engine: cleanSwitchText(labels.builtin) || ENGINE_SWITCH_FALLBACKS.builtin,
			model,
			defaultModel: namedModel === "",
			local: false,
			...(effort ? { effort } : {}),
		},
		kept,
		changes,
		warnings: [],
	};
}

/** Localized labels for the engine-switch summary; both entry points use
 *  this so the dialog and the text notes cannot drift. */
export function engineSwitchLocaleLabels(): EngineSwitchNotes {
	return {
		history: t("agents.botEngineConfirmHistory"),
		memory: t("agents.botEngineConfirmMemory"),
		rooms: t("agents.botEngineConfirmRooms"),
		localMcp: t("agents.botEngineConfirmLocalMcp"),
		signIn: t("agents.botEngineConfirmSignIn"),
		privateSide: t("agents.botEngineConfirmPrivate"),
		model: t("agents.botEngineConfirmModel"),
		localDefault: t("agents.botEngineCliDefault"),
		builtin: t("agents.botEngineConfirmBuiltin"),
		defaultModel: t("agents.botEngineEffortDefault"),
	};
}

/** Roll the bot's next part after a confirmed engine save, so the new
 *  engine takes effect at this boundary instead of a later manual one.
 *  Returns the refusal reason when the daemon declines (busy/pending). */
export async function rollPartForEngineSwitch(
	rpc: EngineRowsRpc,
	botId: string,
): Promise<{ ok: boolean; sessionId?: string; reason?: string }> {
	try {
		return await rpc.request<{ ok: boolean; sessionId?: string; reason?: string }>("bot.newPart", { id: botId });
	} catch {
		return { ok: false, reason: "unavailable" };
	}
}

/** `"Base · resolved"` inherit label (model unset → what it resolves to). */
export function inheritLabel(base: string, resolved: string | null): string {
	const name = resolved?.trim();
	return name ? `${base} · ${name}` : base;
}

/** The resolved default option for an unset field: the role pin when set
 *  (matched against the options), else the catalog-default row
 *  (`isDefault` from the daemon), else the first available row. Undefined
 *  when the catalog is empty — callers spell that out explicitly. */
export function resolvedDefaultOption(
	roleValue: string | null | undefined,
	options: readonly BotChoiceOption[],
): BotChoiceOption | undefined {
	const raw = roleValue?.trim();
	if (raw) {
		const bare = raw.split(":")[0] ?? raw;
		const hit = options.find(option => option.value === bare || option.value === raw);
		if (hit) return hit;
		// A role pin the catalog no longer lists still resolves to its bare ref.
		return { value: bare, label: bare };
	}
	return options.find(option => option.isDefault) ?? options[0];
}

export function resolvedDefaultLabel(
	roleValue: string | null | undefined,
	options: readonly BotChoiceOption[],
): string | null {
	return resolvedDefaultOption(roleValue, options)?.label ?? null;
}

// ── Guided local-agent sign-in (W318) ─────────────────────────────────────
// The daemon owns the login process (`localAgents.login*`); this hook polls
// its sanitized snapshots and merges them append-only (URL/code never
// erased by a later sparse snapshot — the useProviderLogin discipline),
// and the panel renders the challenge. Engines without a guided flow keep
// the manual copy-command path from W317.

export interface GuidedLoginState {
	engineId: string;
	profileId?: string;
	flow: string;
	phase: string;
	url?: string;
	userCode?: string;
	message?: string;
	waitingInput: boolean;
	acceptsCode?: boolean;
	expiresAt?: number;
	cancelFailed?: boolean;
}

interface GuidedLoginSnapshot {
	engineId: string;
	profileId?: string;
	flow?: string;
	state: string;
	url?: string;
	userCode?: string;
	message?: string;
	error?: string;
	acceptsCode?: boolean;
	expiresAt?: number;
	waitingInput?: boolean;
}

const GUIDED_TERMINAL_PHASES = new Set(["complete", "completed", "failed", "cancelled", "expired"]);

function guidedFromSnapshot(snapshot: GuidedLoginSnapshot): GuidedLoginState {
	return {
		engineId: snapshot.engineId,
		...(snapshot.profileId !== undefined ? { profileId: snapshot.profileId } : {}),
		flow: snapshot.flow ?? "browser",
		phase: snapshot.state,
		...(snapshot.url ? { url: snapshot.url } : {}),
		...(snapshot.userCode ? { userCode: snapshot.userCode } : {}),
		...((snapshot.error ?? snapshot.message) ? { message: snapshot.error ?? snapshot.message } : {}),
		waitingInput: snapshot.waitingInput === true,
		...(snapshot.acceptsCode !== undefined ? { acceptsCode: snapshot.acceptsCode } : {}),
		...(snapshot.expiresAt !== undefined ? { expiresAt: snapshot.expiresAt } : {}),
	};
}

function mergeGuidedSnapshot(current: GuidedLoginState, snapshot: GuidedLoginSnapshot): GuidedLoginState {
	return {
		engineId: snapshot.engineId,
		profileId: snapshot.profileId ?? current.profileId,
		flow: snapshot.flow ?? current.flow,
		phase: snapshot.state,
		url: snapshot.url ?? current.url,
		userCode: snapshot.userCode ?? current.userCode,
		message: snapshot.error ?? snapshot.message ?? current.message,
		waitingInput: snapshot.waitingInput ?? current.waitingInput,
		acceptsCode: snapshot.acceptsCode ?? current.acceptsCode,
		expiresAt: snapshot.expiresAt ?? current.expiresAt,
	};
}

export function useLocalAgentLogin(rpc: EngineRowsRpc | null): {
	state: GuidedLoginState | null;
	begin(engineId: string): void;
	submit(value: string): void;
	cancel(): void;
	logout(engineId: string): Promise<boolean>;
	dismiss(): void;
} {
	const [state, setState] = useState<GuidedLoginState | null>(null);
	const engineId = state?.engineId ?? null;
	const profileId = state?.profileId ?? null;
	const phase = state?.phase ?? null;

	useEffect(() => {
		if (!rpc || !engineId || (phase !== null && GUIDED_TERMINAL_PHASES.has(phase))) return;
		const timer = setInterval(() => {
			void rpc
				.request<GuidedLoginSnapshot>("localAgents.loginStatus", {
					id: engineId,
					...(profileId ? { profileId } : {}),
				})
				.then(snapshot => {
					setState(current => (current?.engineId === engineId ? mergeGuidedSnapshot(current, snapshot) : current));
				})
				.catch(() => {});
		}, 2_000);
		return () => clearInterval(timer);
	}, [rpc, engineId, profileId, phase]);

	return {
		state,
		begin: (id: string): void => {
			if (!rpc) return;
			setState({ engineId: id, flow: "browser", phase: "starting", waitingInput: false });
			void rpc
				.request<GuidedLoginSnapshot>("localAgents.loginBegin", { id })
				.then(snapshot => setState(guidedFromSnapshot(snapshot)))
				.catch(error => {
					setState({
						engineId: id,
						flow: "browser",
						phase: "failed",
						message: error instanceof Error ? error.message : String(error),
						waitingInput: false,
					});
				});
		},
		submit: (value: string): void => {
			if (!rpc || !state) return;
			const id = state.engineId;
			const profile = state.profileId;
			void rpc
				.request<GuidedLoginSnapshot>("localAgents.loginSubmit", {
					id,
					value,
					...(profile ? { profileId: profile } : {}),
				})
				.then(snapshot =>
					setState(current => (current?.engineId === id ? mergeGuidedSnapshot(current, snapshot) : current)),
				)
				.catch(error => {
					setState(current =>
						current?.engineId === id
							? { ...current, message: error instanceof Error ? error.message : String(error) }
							: current,
					);
				});
		},
		cancel: (): void => {
			if (!rpc || !state) return;
			const id = state.engineId;
			const profile = state.profileId;
			void rpc
				.request<GuidedLoginSnapshot>("localAgents.loginCancel", {
					id,
					...(profile ? { profileId: profile } : {}),
				})
				.then(snapshot =>
					setState(current =>
						current?.engineId === id ? { ...guidedFromSnapshot(snapshot), cancelFailed: false } : current,
					),
				)
				.catch(() => {
					// The host could not prove the stop: keep the panel open
					// with a retry affordance instead of stranding a live
					// login process behind a closed dialog (dsbot).
					setState(current => (current?.engineId === id ? { ...current, cancelFailed: true } : current));
				});
		},
		logout: async (id: string): Promise<boolean> => {
			if (!rpc) return false;
			try {
				await rpc.request("localAgents.loginLogout", { id });
				return true;
			} catch {
				return false;
			}
		},
		dismiss: (): void => setState(null),
	};
}

function guidedClock(ms: number): string {
	const total = Math.max(0, Math.ceil(ms / 1000));
	return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

export function GuidedLoginPanel({
	state,
	onSubmit,
	onCancel,
	onDismiss,
	onRetry,
}: {
	state: GuidedLoginState;
	onSubmit(value: string): void;
	onCancel(): void;
	onDismiss(): void;
	/** Restart the flow after a terminal failure (dsbot "Try again"). */
	onRetry(engineId: string): void;
}): ReactNode {
	const [value, setValue] = useState("");
	const [now, setNow] = useState(() => Date.now());
	const terminal = GUIDED_TERMINAL_PHASES.has(state.phase);
	const expiredByClock =
		!terminal &&
		state.expiresAt !== undefined &&
		state.expiresAt <= now &&
		(state.phase === "waiting" || state.phase === "starting" || state.phase === "submitting");
	const shown = expiredByClock ? "expired" : state.phase;
	const cancelRequested = useRef(false);
	useEffect(() => {
		if (terminal || state.expiresAt === undefined) return;
		const timer = setInterval(() => setNow(Date.now()), 1_000);
		return () => clearInterval(timer);
	}, [terminal, state.expiresAt]);
	useEffect(() => {
		// Challenge expiry is the host's call too, but the panel must not
		// keep polling a dead challenge: ask the host to stop it once.
		if (expiredByClock && !cancelRequested.current) {
			cancelRequested.current = true;
			onCancel();
		}
	}, [expiredByClock, onCancel]);
	const showCodeForm = !terminal && !expiredByClock && state.acceptsCode === true;
	const safeUrl = state.url && /^https?:\/\//i.test(state.url) ? state.url : undefined;
	return (
		<div
			className="gui-guided-login"
			data-guided-login={state.engineId}
			role="group"
			aria-label={t("agents.localLoginTitle")}
		>
			<div className="gui-guided-login-title">{t("agents.localLoginTitle")}</div>
			{shown === "complete" ? (
				<p className="gui-guided-login-message" role="status">
					{t("agents.localLoginDone")}
				</p>
			) : shown === "expired" ? (
				<p className="gui-guided-login-message" role="alert">
					{t("agents.localLoginExpired")}
				</p>
			) : shown === "cancelled" ? (
				<p className="gui-guided-login-message" role="alert">
					{t("agents.localLoginCancelled")}
				</p>
			) : shown === "failed" ? (
				<p className="gui-guided-login-message" role="alert">
					{state.message ?? t("agents.localLoginFailed")}
				</p>
			) : (
				<>
					<p className="gui-guided-login-hint">
						{state.acceptsCode === true
							? t("agents.localLoginHintCode")
							: state.flow === "device"
								? t("agents.localLoginHintDevice")
								: t("agents.localLoginHintBrowser")}
					</p>
					{safeUrl ? (
						<a className="gui-guided-login-link" href={safeUrl} target="_blank" rel="noreferrer">
							{t("agents.localLoginOpenLink")}
						</a>
					) : null}
					{state.userCode ? (
						<div className="gui-guided-login-code" data-guided-login-code="">
							{state.userCode}
						</div>
					) : null}
					{state.message ? <p className="gui-guided-login-message">{state.message}</p> : null}
					{showCodeForm ? (
						<form
							className="gui-guided-login-form"
							onSubmit={event => {
								event.preventDefault();
								onSubmit(value);
								setValue("");
							}}
						>
							<input
								className="gui-task-input"
								value={value}
								onChange={event => setValue(event.target.value)}
								placeholder={t("agents.localLoginCodeLabel")}
								aria-label={t("agents.localLoginCodeLabel")}
								autoComplete="off"
								spellCheck={false}
							/>
							<button type="submit" className="gui-btn gui-btn--sm" disabled={!value.trim()}>
								{t("agents.localLoginSubmitCode")}
							</button>
						</form>
					) : null}
					<p className="gui-guided-login-message" role="status">
						{state.expiresAt !== undefined && !expiredByClock
							? `${t("agents.localLoginWaiting")} ${t("agents.localLoginExpiresIn", { time: guidedClock(state.expiresAt - now) })}`
							: t("agents.localLoginWaiting")}
					</p>
				</>
			)}
			{state.cancelFailed ? (
				<p className="gui-guided-login-message" role="alert">
					{t("agents.localLoginCancelFailed")}
				</p>
			) : null}
			<div className="gui-guided-login-actions">
				{state.cancelFailed ? (
					<button type="button" className="gui-btn gui-btn--sm" onClick={onCancel}>
						{t("agents.localLoginRetry")}
					</button>
				) : terminal || expiredByClock ? (
					<>
						{(shown === "failed" || shown === "expired" || shown === "cancelled") && (
							<button type="button" className="gui-btn gui-btn--sm" onClick={() => onRetry(state.engineId)}>
								{t("agents.localLoginRetry")}
							</button>
						)}
						<button type="button" className="gui-btn gui-btn--sm" onClick={onDismiss}>
							{t("agents.localLoginDismiss")}
						</button>
					</>
				) : (
					<button type="button" className="gui-btn gui-btn--sm" onClick={onCancel}>
						{t("agents.localLoginCancel")}
					</button>
				)}
			</div>
		</div>
	);
}
