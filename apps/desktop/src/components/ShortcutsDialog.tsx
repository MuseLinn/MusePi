import { t } from "@musepi/client-core";
import {
	bindingLabel,
	DialogFrame,
	getEntry,
	Icon,
	SHORTCUTS,
	SHORTCUTS_CHANGED_EVENT,
	type ShortcutEntry,
} from "@musepi/client-ui-primitives";
import { useEffect, useMemo, useRef, useState } from "react";
import { useScrollShadow } from "../lib/use-scroll-shadow";
import { ScrollEdgeBlur } from "./ScrollEdgeBlur";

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
 * Divergence: openchamber hand-assigns each section to a column and says so.
 * We do too, for the same reason — greedy packing keeps the columns balanced
 * but scrambles reading order (a reader would meet 会话 next to 布局), and
 * reading order is the point of grouping. The assignment lives on the
 * registry entries (`column`), so this dialog only partitions; registry
 * order is preserved within a column. Rebinding itself lives in
 * 设置 → 快捷键; the footer button there is the way in.
 */

interface ShortcutSection {
	groupKey: string;
	entries: ShortcutEntry[];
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

	const gridRef = useRef<HTMLDivElement>(null);
	useScrollShadow(gridRef);

	const columns = useMemo<ShortcutSection[][]>(() => {
		const byColumn = [new Map<string, ShortcutEntry[]>(), new Map<string, ShortcutEntry[]>()];
		for (const entry of SHORTCUTS) {
			// Entries without a group still belong in the dialog; park them
			// under an untitled bucket rather than dropping them.
			const byGroup = byColumn[entry.column ?? 1];
			const key = entry.groupKey ?? "";
			const bucket = byGroup.get(key);
			if (bucket) bucket.push(entry);
			else byGroup.set(key, [entry]);
		}
		return byColumn.map(byGroup => [...byGroup].map(([groupKey, entries]) => ({ groupKey, entries })));
	}, []);

	const left = columns[0];
	const right = columns[1];
	const paletteBinding = getEntry("search") ? bindingLabel("search") : "";

	const renderColumn = (column: ShortcutSection[], withTips: boolean) => (
		<div className="gui-shortcuts-body flex min-w-0 flex-col">
			{column.map(section => (
				<section key={section.groupKey || "ungrouped"} className="flex flex-col gap-1.5">
					{section.groupKey && (
						<h4 className="gui-shortcut-group">{t(section.groupKey as Parameters<typeof t>[0])}</h4>
					)}
					{section.entries.map(entry => (
						<div key={entry.id} className="gui-shortcut-row">
							<span className="gui-shortcut-label">{t(entry.labelKey as Parameters<typeof t>[0])}</span>
							<kbd className="gui-shortcut-key">{bindingLabel(entry.id)}</kbd>
						</div>
					))}
				</section>
			))}
			{/* Pro tips ride the tail of the second column: the left one runs
			    longer here, so a full-width block below both would leave a
			    visible gap. They are emitted once, not per column — two columns
			    each carried the pair and the dialog showed both. */}
			{withTips && (
				<ul className="gui-shortcut-tips">
					<li>{t("general.shortcutTipsPalette", { shortcut: paletteBinding })}</li>
					<li>{t("general.shortcutTipsRebind")}</li>
				</ul>
			)}
		</div>
	);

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
			<div className="gui-scroll-frame gui-shortcuts-frame">
				<div ref={gridRef} className="gui-shortcuts-grid">
					{renderColumn(left, false)}
					{renderColumn(right, true)}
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
