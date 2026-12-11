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
 * Layout: sections flow through CSS multicol (`columns: 2`, groups kept
 * whole via `break-inside: avoid`), so the browser balances the column
 * heights while reading order stays column-major — the same order a
 * hand assignment would produce, without either column sitting half-empty
 * when the registry grows. Rebinding itself lives in 设置 → 快捷键; the
 * footer button there is the way in.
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

	const scrollRef = useRef<HTMLDivElement>(null);
	useScrollShadow(scrollRef);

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
		return [...byGroup].map(([groupKey, entries]) => ({ groupKey, entries }));
	}, []);

	const paletteBinding = getEntry("search") ? bindingLabel("search") : "";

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
				<div ref={scrollRef} className="gui-shortcuts-scroll">
					<div className="gui-shortcuts-cols">
						{sections.map(section => (
							<section
								key={section.groupKey || "ungrouped"}
								className="gui-shortcut-section flex flex-col gap-1.5"
							>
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
						<ul className="gui-shortcut-tips">
							<li>{t("general.shortcutTipsPalette", { shortcut: paletteBinding })}</li>
							<li>{t("general.shortcutTipsRebind")}</li>
						</ul>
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
