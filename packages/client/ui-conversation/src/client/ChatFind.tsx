import { t } from "@musepi/client-core";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import type { KeyboardEvent, ReactNode } from "react";
import { useEffect, useRef } from "react";

/** One ⌘F hit: the daemon's epoch-ms stamp for the matched row, plus the
 *  matched message text. NOTE the type — the daemon's `messages.timestamp`
 *  column is numeric while transcript entries carry ISO strings;
 *  resolveJumpEntryId normalizes across that gap. */
export interface FindHit {
	timestampMs: number;
	snippet: string;
}

/**
 * In-conversation find bar (openchamber ⌘F parity).
 *
 * Deliberately presentational: ChatView owns the query, the debounced
 * `session.search` and the selected index, and hands jumps back through
 * `onJumpTo` — the same resolver the TurnNavigator and the message-tree canvas
 * use, which pages older chunks until the target row materializes before
 * calling `virtualizer.scrollToIndex`. Keeping transcript geometry in one
 * owner is why this bar never touches the virtualizer itself.
 */
export function ChatFind({
	hits,
	index,
	query,
	searching,
	failed = false,
	onQuery,
	onPrev,
	onNext,
	onClose,
	onJumpTo,
	onRetry,
}: {
	hits: readonly FindHit[];
	/** Index into `hits` of the selected hit, -1 when nothing is selected. */
	index: number;
	query: string;
	searching: boolean;
	failed?: boolean;
	onQuery(next: string): void;
	onPrev(): void;
	onNext(): void;
	onClose(): void;
	onJumpTo(hit: FindHit): void;
	onRetry?(): void;
}): ReactNode {
	const inputRef = useRef<HTMLInputElement | null>(null);

	// ⌘F → type works without a click: select so typing replaces the seed.
	useEffect(() => {
		const el = inputRef.current;
		if (!el) return;
		el.focus();
		el.select();
	}, []);

	const current = hits[index];

	const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
		// Claim the keys: the window-level handler treats an unclaimed Escape
		// as "interrupt the running turn" (lib/escape-stop).
		e.stopPropagation();
		if (e.key === "Escape") {
			e.preventDefault();
			onClose();
		} else if (e.key === "Enter") {
			e.preventDefault();
			if (e.shiftKey) onPrev();
			else onNext();
		}
	};

	// A click on the preview row is the "take me there" affordance — the same
	// reveal a keyboard Enter performs.
	// Hand over the whole hit: the daemon's search rows carry no entry id,
	// so the resolver needs the text to disambiguate a same-millisecond
	// collision (P1-17).
	const reveal = (): void => {
		if (current) onJumpTo(current);
	};

	const counter = searching
		? "…"
		: !query.trim()
			? ""
			: failed
				? t("general.searchFailed")
				: hits.length === 0
					? t("general.noResults")
					: `${index + 1}/${hits.length}`;

	return (
		<div className="gui-find" role="search" aria-label={t("general.findChat")}>
			<div className="gui-find-field">
				<input
					ref={inputRef}
					className="gui-find-input"
					value={query}
					placeholder={t("general.findChat")}
					spellCheck={false}
					autoComplete="off"
					onChange={e => onQuery(e.target.value)}
					onKeyDown={onKeyDown}
				/>
				<span className="gui-find-count" aria-live="polite">
					{counter}
				</span>
				<button
					type="button"
					className="gui-find-btn"
					onClick={onPrev}
					disabled={hits.length === 0}
					title={t("general.previousMatch")}
					aria-label={t("general.previousMatch")}
				>
					<ChevronUp size={13} />
				</button>
				<button
					type="button"
					className="gui-find-btn"
					onClick={onNext}
					disabled={hits.length === 0}
					title={t("general.nextMatch")}
					aria-label={t("general.nextMatch")}
				>
					<ChevronDown size={13} />
				</button>
				<button
					type="button"
					className="gui-find-btn"
					onClick={onClose}
					title={t("general.closeFindBar")}
					aria-label={t("general.closeFindBar")}
				>
					<X size={13} />
				</button>
			</div>
			{failed && onRetry ? (
				<button type="button" className="gui-find-preview" onClick={onRetry}>
					{t("settings.retry")}
				</button>
			) : current ? (
				<button type="button" className="gui-find-preview" onClick={reveal} title={t("general.jumpMatch")}>
					{current.snippet}
				</button>
			) : null}
		</div>
	);
}
