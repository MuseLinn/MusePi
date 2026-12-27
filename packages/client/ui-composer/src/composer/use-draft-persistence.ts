import type { RpcClient } from "@musepi/client-core";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { attachmentDraftPayload, type ComposerAttachment, parseAttachmentDraft } from "./use-attachments";

/** Per-session chip stash, next to the text draft key: separate so a long
 *  text draft can never clobber (or be clobbered by) the base64 payload. */
const ATTACHMENT_DRAFT_PREFIX = "musepi-gui-draft-attachments:";

/**
 * Draft persistence (persistDraft parity) + idle-recap editor-draft guard:
 * restore the per-session draft when the composer mounts or the session
 * switches, save every change, and report the un-sent draft to the daemon
 * (session.setDraft) so a scheduled idle recap is suppressed while the
 * user is composing. The composer stays mounted across session switches
 * (ChatView swaps the store in place), so the box must be RESET to the
 * incoming session's draft — the old restore only FILLED empty boxes and
 * never cleared, so text recalled in one session ("撤回还原") stayed in the
 * box for every later session and the save effect then wrote it under the
 * new session's draft key.
 *
 * The draft is text PLUS attached images: text stays under
 * `musepi-gui-draft:<id>`, chips under ATTACHMENT_DRAFT_PREFIX, and both are
 * restored, saved and cleared together — switching away and back returns the
 * composer as the user left it.
 */
export function useDraftPersistence({
	sessionId,
	rpc,
	text,
	setText,
	attachments,
	setAttachments,
	carryText,
	keepAttachments,
}: {
	sessionId: string;
	rpc: RpcClient | null;
	text: string;
	setText(value: string): void;
	/** Text the other composer skin carried across the welcome ⇄ session flip.
	 *  Used only when this session has no stored draft of its own, so a switch
	 *  can never resurrect text the user already sent here. */
	carryText?: string;
	/** Chips already on the surface when this session mount is a welcome →
	 *  session flip: keep them when the session has no stash of its own, the
	 *  same one-shot rule as `carryText`. */
	keepAttachments?: boolean;
	attachments: ComposerAttachment[];
	setAttachments(next: ComposerAttachment[]): void;
}): void {
	// Stable identity: the draft RESTORE effect keys on draftEnabled, so a
	// fresh closure per render would re-run the restore on EVERY render —
	// deleting the last character (text → "") then resurrects the stale
	// localStorage draft ("最后一个字删不掉"). useCallback keeps the
	// restore scoped to sessionId changes.
	const draftEnabled = useCallback((): boolean => {
		try {
			return localStorage.getItem("musepi-gui-chat-draft") !== "0";
		} catch {
			return true;
		}
	}, []);
	const sessionResetRef = useRef(true);
	// The carry is one-shot: consuming it on the next restore keeps a later
	// session switch from re-seeding the same text into an empty box.
	const carryRef = useRef(carryText ?? "");
	carryRef.current = carryText !== undefined ? carryText : carryRef.current;
	const keepChipsRef = useRef(keepAttachments === true);
	keepChipsRef.current = keepAttachments !== undefined ? keepAttachments : keepChipsRef.current;
	useEffect(() => {
		// Keyed on sessionId only: re-running on draftEnabled toggles would
		// clobber in-progress text when the pref flips.
		sessionResetRef.current = true;
		let next = "";
		let nextAttachments: ComposerAttachment[] = [];
		if (draftEnabled()) {
			try {
				next = localStorage.getItem(`musepi-gui-draft:${sessionId}`) ?? "";
				nextAttachments = parseAttachmentDraft(localStorage.getItem(`${ATTACHMENT_DRAFT_PREFIX}${sessionId}`));
			} catch {
				// localStorage unavailable — start empty
			}
		}
		const carried = next === "" ? carryRef.current : "";
		carryRef.current = "";
		setText(carried === "" ? next : carried);
		// Same one-shot rule for chips: an empty session stash must not wipe the
		// thumbnails the user staged on the welcome surface.
		const keepChips = keepChipsRef.current && nextAttachments.length === 0;
		keepChipsRef.current = false;
		setAttachments(keepChips ? attachments : nextAttachments);
	}, [sessionId, draftEnabled]);
	// Idle-recap editor-draft guard (TUI parity): report the un-sent draft
	// to the daemon (session.setDraft) so a scheduled idle recap is
	// suppressed while the user is composing. `true` is debounced (typing
	// bursts), `false` goes out immediately — a cleared box must not miss
	// the next agent_end's recap scheduling window.
	const lastSentDraftRef = useRef<boolean | null>(null);
	const draftReportTimerRef = useRef<Timer | null>(null);
	useEffect(() => {
		const hasDraft = text.trim().length > 0;
		if (hasDraft === lastSentDraftRef.current) return;
		if (!hasDraft) {
			if (draftReportTimerRef.current) {
				clearTimeout(draftReportTimerRef.current);
				draftReportTimerRef.current = null;
			}
			const wasDirty = lastSentDraftRef.current === true;
			lastSentDraftRef.current = false;
			if (wasDirty && rpc && sessionId) {
				void rpc.request("session.setDraft", { sessionId, draft: false }).catch(() => {});
			}
			return;
		}
		if (draftReportTimerRef.current) return;
		draftReportTimerRef.current = setTimeout(() => {
			draftReportTimerRef.current = null;
			lastSentDraftRef.current = true;
			if (rpc && sessionId) {
				void rpc.request("session.setDraft", { sessionId, draft: true }).catch(() => {});
			}
		}, 300);
	}, [text, sessionId, rpc]);
	useEffect(() => {
		return () => {
			if (draftReportTimerRef.current) {
				clearTimeout(draftReportTimerRef.current);
				draftReportTimerRef.current = null;
			}
			if (lastSentDraftRef.current === true && rpc && sessionId) {
				void rpc.request("session.setDraft", { sessionId, draft: false }).catch(() => {});
			}
		};
	}, [rpc, sessionId]);
	// Chip stash payload, "" when there is nothing to stash. Keyed on the
	// encoded value so a keystroke never re-encodes multi-MB base64.
	const attachmentPayload = useMemo(
		// `sketch` must round-trip: without it a board-drawn chip comes back
		// from a restored draft as a plain image, so clicking it opens the
		// lightbox instead of the board. `scene` is the same story one level
		// up — without it the board reopens on a flat copy of its own PNG and
		// none of the strokes can be edited apart. Both are best-effort and
		// dropped when the payload would not fit (see attachmentDraftPayload).
		() => (attachments.length > 0 ? attachmentDraftPayload(attachments) : ""),
		[attachments],
	);
	useEffect(() => {
		if (sessionResetRef.current) {
			// The draft in this commit is either stale (belongs to the
			// previous session) or was just restored by the reset effect —
			// skip writing so it can't leak into the new session's keys.
			sessionResetRef.current = false;
			return;
		}
		if (!draftEnabled()) return;
		try {
			if (text.length > 0) localStorage.setItem(`musepi-gui-draft:${sessionId}`, text);
			else localStorage.removeItem(`musepi-gui-draft:${sessionId}`);
		} catch {
			// ignore
		}
		try {
			if (attachmentPayload) localStorage.setItem(`${ATTACHMENT_DRAFT_PREFIX}${sessionId}`, attachmentPayload);
			else localStorage.removeItem(`${ATTACHMENT_DRAFT_PREFIX}${sessionId}`);
		} catch {
			// storage full/denied — the chip stash is best-effort
		}
	}, [text, attachmentPayload, sessionId, draftEnabled]);
}
