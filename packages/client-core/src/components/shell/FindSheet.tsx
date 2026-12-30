/**
 * Find in this conversation.
 *
 * The desktop has had this for a while (`ChatFind` + `ChatView`'s `session.search`
 * wiring); the phone had no way to search inside a thread at all, which made a
 * long conversation effectively unreadable on the one surface where scrolling is
 * expensive. The daemon route was already there and already answered for a
 * session-scoped query, so this is the missing client half rather than new
 * server work.
 *
 * Why a sheet and not an inline bar: the transcript's header already carries the
 * title, the connection dot and up to three actions at a phone width, and a
 * find bar inserted above the scroller would either push the reading column down
 * (jumping every row) or overlay the first lines it is meant to help find. A
 * sheet keeps the transcript still while the person types, and the hit list is
 * the thing being read at that moment.
 *
 * Results are tapped, not stepped through with arrows: on a phone a list is
 * easier to aim at than a next/previous pair, and it shows WHERE in the thread
 * each match lives before committing to a jump.
 */

import { SearchField } from "@musepi/client-ui-primitives/client";
import { Search, X } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "../../i18n/index.js";
import { useBackLayer } from "../../lib/back-stack";
import type { SessionClient } from "../../lib/client";
import { haptic } from "../../lib/haptics";
import { useModalFocus } from "../../lib/modal-focus";

/** One match, already reduced to what the row shows. */
export interface FindHit {
	timestampMs: number;
	snippet: string;
}

/** How long typing settles before a query goes out. */
const QUERY_DEBOUNCE_MS = 220;
/**
 * Hits requested. `session.search` is a LIKE scan over the session's stored
 * rows; 100 is enough that the answer to "is this in here" is settled without
 * moving a large payload over the LAN on every keystroke.
 */
const HIT_LIMIT = 100;

/**
 * When a match happened, as a date rather than "N days ago".
 *
 * Every other timestamp in this shell is relative, because they describe a
 * conversation the reader is already in. A search result is the opposite: the
 * point is to find something from *when*, and "1119 days ago" tells nobody
 * which message it is. So: today and yesterday keep a clock time (that is how
 * a person refers to them), anything older shows its calendar date.
 */
export function findHitTime(timestampMs: number, now = Date.now()): string {
	if (!Number.isFinite(timestampMs)) return "";
	const at = new Date(timestampMs);
	const today = new Date(now);
	const sameDay =
		at.getFullYear() === today.getFullYear() &&
		at.getMonth() === today.getMonth() &&
		at.getDate() === today.getDate();
	const clock = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
	if (sameDay) return clock;
	// Same year: the date alone locates it. A different year needs the year too,
	// or two hits a year apart read as the same day.
	if (at.getFullYear() === today.getFullYear()) return `${at.getMonth() + 1}/${at.getDate()} ${clock}`;
	return `${at.getFullYear()}/${at.getMonth() + 1}/${at.getDate()}`;
}

/**
 * Split a snippet around the query so the matched part can be marked.
 *
 * Case-insensitive and literal: the daemon's search is a case-insensitive LIKE,
 * so a case-sensitive highlighter would fail to mark exactly the text the search
 * says it matched. Returns `null` when nothing matches (the caller then renders
 * the plain string rather than paying for a one-element array).
 */
export function splitSnippet(snippet: string, query: string): Array<{ text: string; match: boolean }> | null {
	const needle = query.trim();
	if (needle === "" || snippet === "") return null;
	const lowerSnippet = snippet.toLowerCase();
	const lowerNeedle = needle.toLowerCase();
	const parts: Array<{ text: string; match: boolean }> = [];
	let cursor = 0;
	for (;;) {
		const at = lowerSnippet.indexOf(lowerNeedle, cursor);
		if (at < 0) break;
		if (at > cursor) parts.push({ text: snippet.slice(cursor, at), match: false });
		parts.push({ text: snippet.slice(at, at + needle.length), match: true });
		cursor = at + needle.length;
	}
	if (parts.length === 0) return null;
	if (cursor < snippet.length) parts.push({ text: snippet.slice(cursor), match: false });
	return parts;
}

/**
 * Map a hit's timestamp onto the entry that owns it.
 *
 * `session.search` answers with message timestamps, not entry ids, because the
 * searchable projection is the message table. The transcript is addressed by
 * entry id, so the jump needs this translation — and it has to be forgiving:
 * timestamps are compared with a tolerance because a stored message timestamp
 * and the entry's own are written by different layers and can differ by a few
 * milliseconds.
 */
export function findEntryIdForHit(
	entries: readonly { id: string; timestamp?: string; message?: { timestamp?: number } }[],
	timestampMs: number,
): string | null {
	let best: { id: string; delta: number } | null = null;
	for (const entry of entries) {
		const raw = entry.message?.timestamp;
		const at = typeof raw === "number" ? raw : Date.parse(entry.timestamp ?? "");
		if (!Number.isFinite(at)) continue;
		const delta = Math.abs(at - timestampMs);
		if (best === null || delta < best.delta) best = { id: entry.id, delta };
	}
	// A minute of slack: enough to absorb two clocks disagreeing, small enough
	// that a hit never lands on a neighbouring message.
	return best !== null && best.delta <= 60_000 ? best.id : null;
}

export function FindSheet({
	client,
	sessionId,
	open,
	onClose,
	onJump,
}: {
	client: SessionClient;
	sessionId: string | null;
	open: boolean;
	onClose(): void;
	/** Hand the matched timestamp to the transcript so it can land the row. */
	onJump(timestampMs: number): void;
}): ReactNode {
	const [query, setQuery] = useState("");
	const [hits, setHits] = useState<FindHit[] | null>(null);
	const [searching, setSearching] = useState(false);
	const [failed, setFailed] = useState(false);
	const [retryNonce, setRetryNonce] = useState(0);
	const sheetRef = useModalFocus<HTMLDivElement>(open);
	/** Guards against a slow answer for an older query overwriting a newer one. */
	const tokenRef = useRef(0);

	useBackLayer(
		86,
		open,
		useCallback(() => {
			onClose();
			return true;
		}, [onClose]),
	);

	// A fresh find each time the sheet opens: keeping the previous query would
	// show hits for a thread the person is no longer reading.
	useEffect(() => {
		if (!open) return;
		setQuery("");
		setHits(null);
		setFailed(false);
		setSearching(false);
		tokenRef.current += 1;
	}, [open]);

	useEffect(() => {
		if (!open || sessionId === null) return;
		const text = query.trim();
		if (text === "") {
			setHits(null);
			setSearching(false);
			return;
		}
		const token = ++tokenRef.current;
		setSearching(true);
		const timer = setTimeout(() => {
			void client
				.rpc<{ matches?: Array<{ timestamp?: unknown; content?: unknown }> }>("session.search", {
					query: text,
					sessionId,
					limit: HIT_LIMIT,
				})
				.then(res => {
					if (token !== tokenRef.current) return;
					const rows = Array.isArray(res?.matches) ? res.matches : [];
					setHits(
						rows
							.filter(row => typeof row?.timestamp === "number" && Number.isFinite(row.timestamp))
							.map(row => ({
								timestampMs: row.timestamp as number,
								snippet: String(row.content ?? "")
									.trim()
									.slice(0, 160),
							})),
					);
					setFailed(false);
				})
				.catch(() => {
					if (token !== tokenRef.current) return;
					setHits([]);
					setFailed(true);
				})
				.finally(() => {
					if (token === tokenRef.current) setSearching(false);
				});
		}, QUERY_DEBOUNCE_MS);
		return () => clearTimeout(timer);
	}, [client, open, query, sessionId, retryNonce]);

	useEffect(() => {
		if (!open) return;
		const onKey = (event: KeyboardEvent): void => {
			if (event.key === "Escape") onClose();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onClose, open]);

	if (!open) return null;

	const count = hits?.length ?? 0;

	return createPortal(
		<div className="ss-backdrop" role="presentation" onClick={onClose}>
			<div
				ref={sheetRef}
				className="ss-card sh-find-card"
				role="dialog"
				aria-modal="true"
				aria-label={t("transcript.findInConversation")}
				onClick={event => event.stopPropagation()}
			>
				<div className="ss-grabber" aria-hidden />
				<div className="ss-card-head">
					<h2 className="ss-card-title">{t("transcript.findInConversation")}</h2>
					<button type="button" className="ss-close" onClick={onClose} title={t("settings.close")}>
						<X size={16} />
					</button>
				</div>
				<div className="sh-find-body">
					<SearchField
						className="sh-find-field"
						size="touch"
						value={query}
						onChange={setQuery}
						placeholder={t("transcript.findPlaceholder")}
						ariaLabel={t("transcript.findInConversation")}
						enterKeyHint="search"
						autoFocus
						trailing={
							query.length > 0 ? (
								<button
									type="button"
									className="sh-find-clear"
									onClick={() => setQuery("")}
									aria-label={t("settings.clear")}
								>
									<X size={13} />
								</button>
							) : null
						}
					/>
					{/* The status line is the quiet part of the sheet: it says how
					 * many matched, or why nothing did. It never sits where the list
					 * is about to be, so the list does not jump when a count changes. */}
					<p className="sh-find-status" role="status" aria-live="polite">
						{query.trim() === ""
							? t("transcript.findHint")
							: searching
								? t("transcript.findingMatches")
								: failed
									? t("transcript.findFailed")
									: count === 0
										? t("transcript.findNoMatches")
										: count === 1
											? t("transcript.findOneMatch")
											: t("transcript.findMatchCount", { count: String(count) })}
					</p>
					{count > 0 ? (
						<ul className="sh-find-list">
							{(hits ?? []).map((hit, index) => (
								<li key={`${hit.timestampMs}:${index}`}>
									<button
										type="button"
										className="sh-find-row"
										data-find-hit={hit.timestampMs}
										onClick={() => {
											onJump(hit.timestampMs);
											haptic(10);
										}}
									>
										<span className="sh-find-row-text">
											{(() => {
												const parts = splitSnippet(hit.snippet, query);
												if (parts === null) return hit.snippet || t("transcript.findEmptySnippet");
												// Index keys: the parts are a positional decomposition of one
												// immutable string, never reordered.
												return parts.map((part, partIndex) =>
													part.match ? (
														<mark key={partIndex} className="sh-find-mark">
															{part.text}
														</mark>
													) : (
														<span key={partIndex}>{part.text}</span>
													),
												);
											})()}
										</span>
										<span className="sh-find-row-time">{findHitTime(hit.timestampMs)}</span>
									</button>
								</li>
							))}
						</ul>
					) : failed ? (
						<div className="sh-find-empty">
							<button type="button" className="sh-btn" onClick={() => setRetryNonce(n => n + 1)}>
								{t("settings.retry")}
							</button>
						</div>
					) : (
						<div className="sh-find-empty" aria-hidden>
							<Search size={20} className="sh-find-empty-icon" />
						</div>
					)}
				</div>
			</div>
		</div>,
		document.body,
	);
}
