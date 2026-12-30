import {
	closestCenter,
	DndContext,
	type DragEndEvent,
	KeyboardSensor,
	PointerSensor,
	TouchSensor,
	useSensor,
	useSensors,
} from "@dnd-kit/core";
import {
	arrayMove,
	rectSortingStrategy,
	SortableContext,
	sortableKeyboardCoordinates,
	useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { t } from "@musepi/client-core";
import { useScrollShadow } from "@musepi/client-core/src/lib/use-scroll-shadow";
import {
	bindingLabel,
	DialogFrame,
	getEntry,
	Icon,
	type ShortcutEntry,
	SHORTCUTS,
	SHORTCUTS_CHANGED_EVENT,
} from "@musepi/client-ui-primitives";
import { ScrollEdgeBlur } from "@musepi/client-ui-primitives/src/client/ScrollEdgeBlur";
import { useEffect, useMemo, useRef, useState } from "react";

/**
 * Keyboard-shortcuts reference (openchamber `HelpDialog` parity).
 *
 * Deliberately NOT a hand-maintained list. openchamber's dialog carries a
 * 167-line literal of sections because its layout decisions (which column,
 * which rows) live in that array; we derive every row from the shortcut
 * registry instead, so the dialog cannot disagree with what the keydown
 * handlers actually do — the failure mode of a duplicated table is a dialog
 * that confidently lists a binding which was rebound months ago.
 *
 * Two properties fall out of that:
 *
 *   - `bindingLabel` is platform-aware (⌘→Ctrl off macOS, ↩→Enter, ⎋→Esc) and
 *     reads the effective binding, so a user's rebind shows up here.
 *   - The registry fires `SHORTCUTS_CHANGED_EVENT`, so a dialog left open
 *     while the user rebinds in Settings updates rather than going stale.
 *
 * Layout: two explicit columns split near the balance point by row weight
 * (auto-arranged, recomputed on reorder) — not CSS multicol, which spawns
 * implicit overflow columns inside a height-capped scroller instead of
 * scrolling. Groups can be drag-reordered by their heading grip (the
 * standardized @dnd-kit sortable); the order persists locally. Rebinding
 * itself lives in 设置 → 快捷键; the footer button there is the way in.
 */

interface ShortcutSection {
	groupKey: string;
	entries: ShortcutEntry[];
}

/** Drag-sort identity of a section (the ungrouped bucket needs a token). */
const sectionIdOf = (section: ShortcutSection): string => section.groupKey || "__ungrouped";

/** Persisted group order (drag-reorder). Unknown keys are dropped on read;
 *  missing groups append in registry order. */
const GROUP_ORDER_KEY = "musepi.shortcuts-group-order.v1";

function loadGroupOrder(): string[] {
	try {
		const raw = localStorage.getItem(GROUP_ORDER_KEY);
		if (!raw) return [];
		const parsed = JSON.parse(raw) as unknown;
		return Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === "string") : [];
	} catch {
		return [];
	}
}

/** One registry group as a sortable section: the grip on its heading is the
 *  sole drag activator (magnetic snap via closestCenter + transform
 *  transitions, the standardized @dnd-kit sortable used by the rail, queue
 *  and favorites), so rows and chips stay clickable underneath. */
function SortableShortcutSection({ section }: { section: ShortcutSection }): React.ReactNode {
	const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
		id: sectionIdOf(section),
	});
	return (
		<section
			ref={setNodeRef}
			style={transform ? { transform: CSS.Transform.toString(transform), transition } : undefined}
			className={`gui-shortcut-section flex flex-col gap-1.5${isDragging ? " gui-shortcut-section--dragging" : ""}`}
		>
			<div className="gui-shortcut-group-head">
				<button
					type="button"
					ref={setActivatorNodeRef}
					className="gui-shortcut-grip"
					title={t("general.dragReorder")}
					aria-label={t("general.dragReorder")}
					{...attributes}
					{...listeners}
				>
					<Icon name="draggable" className="h-3.5 w-3.5" />
				</button>
				{section.groupKey && (
					<h4 className="gui-shortcut-group">{t(section.groupKey as Parameters<typeof t>[0])}</h4>
				)}
			</div>
			{section.entries.map(entry => (
				<div key={entry.id} className="gui-shortcut-row">
					<span className="gui-shortcut-label">{t(entry.labelKey as Parameters<typeof t>[0])}</span>
					<kbd className="gui-shortcut-key">{bindingLabel(entry.id)}</kbd>
				</div>
			))}
		</section>
	);
}

export function ShortcutsDialog({
	open,
	onClose,
	onOpenSettings,
}: {
	open: boolean;
	onClose(): void;
	/** Opens Settings → Shortcuts (the rebind surface). Optional so hosts
	 *  without a settings shell simply omit the footer entry point. */
	onOpenSettings?(): void;
}): React.ReactNode {
	// Re-read on the registry's change event: a rebind in Settings must be
	// visible here immediately, not on the next open.
	const [, bump] = useState(0);
	useEffect(() => {
		if (!open) return;
		const onChanged = (): void => bump(n => n + 1);
		window.addEventListener(SHORTCUTS_CHANGED_EVENT, onChanged);
		return () => window.removeEventListener(SHORTCUTS_CHANGED_EVENT, onChanged);
	}, [open]);

	const scrollRef = useRef<HTMLDivElement>(null);
	useScrollShadow(scrollRef);

	const [groupOrder, setGroupOrder] = useState<string[]>(loadGroupOrder);
	const sections = useMemo<ShortcutSection[]>(() => {
		const byGroup = new Map<string, ShortcutEntry[]>();
		for (const entry of SHORTCUTS) {
			// Entries without a group still belong in the dialog; park them
			// under an untitled bucket rather than dropping them.
			const key = entry.groupKey ?? "";
			const bucket = byGroup.get(key);
			if (bucket) bucket.push(entry);
			else byGroup.set(key, [entry]);
		}
		const all = [...byGroup].map(([groupKey, entries]) => ({ groupKey, entries }));
		const rank = new Map(groupOrder.map((key, index) => [key, index]));
		const rankOf = (s: ShortcutSection): number => rank.get(sectionIdOf(s)) ?? Number.POSITIVE_INFINITY;
		return all.sort((a, b) => rankOf(a) - rankOf(b));
	}, [groupOrder]);

	const sensors = useSensors(
		useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
		useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
		useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
	);
	const onDragEnd = (event: DragEndEvent): void => {
		const { active, over } = event;
		if (!over || active.id === over.id) return;
		const keys = sections.map(sectionIdOf);
		const next = arrayMove(keys, keys.indexOf(String(active.id)), keys.indexOf(String(over.id)));
		setGroupOrder(next);
		try {
			localStorage.setItem(GROUP_ORDER_KEY, JSON.stringify(next));
		} catch {
			// Storage unavailable: the reorder still holds for this open.
		}
	};

	const paletteBinding = getEntry("search") ? bindingLabel("search") : "";

	// Auto-balance split: sections keep registry (or dragged) order and fill
	// the left column first; the split point minimizes the height difference
	// (row count + heading allowance). Two explicit columns — not CSS
	// multicol, which spawns implicit overflow columns inside a height-
	// constrained scroller instead of overflowing vertically.
	const splitAt = useMemo(() => {
		const weight = (s: ShortcutSection): number => s.entries.length + 1.25;
		const total = sections.reduce((sum, s) => sum + weight(s), 0);
		let acc = 0;
		let best = sections.length;
		let bestDiff = Number.POSITIVE_INFINITY;
		for (let i = 0; i <= sections.length; i++) {
			const diff = Math.abs(total - acc * 2);
			if (diff < bestDiff) {
				bestDiff = diff;
				best = i;
			}
			if (i < sections.length) acc += weight(sections[i]);
		}
		return best;
	}, [sections]);

	return (
		<DialogFrame
			open={open}
			onClose={onClose}
			label={t("general.keyboardShortcuts")}
			className="gui-dialog--shortcuts"
		>
			<div className="gui-dialog-head">
				<div className="flex items-center gap-2.5">
					<Icon name="command" className="h-5 w-5 text-[var(--color-text-muted)]" />
					<h3 className="gui-dialog-title">{t("general.keyboardShortcuts")}</h3>
				</div>
			</div>
			<p className="gui-shortcuts-lede">{t("general.keyboardShortcutsDesc")}</p>
			<div className="gui-scroll-frame gui-scroll-frame--dissolve gui-shortcuts-frame">
				<div ref={scrollRef} className="gui-shortcuts-scroll" data-scroll-dissolve-target="both">
					<div className="gui-shortcuts-cols">
						<DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
							<SortableContext items={sections.map(sectionIdOf)} strategy={rectSortingStrategy}>
								<div className="gui-shortcuts-col">
									{sections.slice(0, splitAt).map(section => (
										<SortableShortcutSection key={sectionIdOf(section)} section={section} />
									))}
								</div>
								<div className="gui-shortcuts-col">
									{sections.slice(splitAt).map(section => (
										<SortableShortcutSection key={sectionIdOf(section)} section={section} />
									))}
									<ul className="gui-shortcut-tips">
										<li>{t("general.shortcutTipsPalette", { shortcut: paletteBinding })}</li>
										<li>{t("general.shortcutTipsRebind")}</li>
									</ul>
								</div>
							</SortableContext>
						</DndContext>
					</div>
				</div>
				<ScrollEdgeBlur edge="top" />
				<ScrollEdgeBlur edge="end" />
			</div>
			{onOpenSettings && (
				<div className="gui-shortcuts-foot">
					<button
						type="button"
						className="gui-btn gui-btn-sm"
						onClick={() => {
							onClose();
							onOpenSettings();
						}}
					>
						<Icon name="settings-3" className="h-3.5 w-3.5" />
						{t("general.shortcutManageInSettings")}
					</button>
				</div>
			)}
		</DialogFrame>
	);
}
