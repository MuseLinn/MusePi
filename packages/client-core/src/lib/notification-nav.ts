/**
 * Cross-component request to show the notifications page.
 *
 * The bell lives in the header and the notification page is a shell
 * destination owned by `app.tsx`; a window event is the seam the shell already
 * uses for the board, the task center and the capability center, so the bell
 * does not have to thread a callback through the header.
 */
export const OPEN_NOTIFICATION_INBOX_EVENT = "musepi-open-notifications";
/** Open a fresh empty-state chat composer (leaving settings/other views). */
export const OPEN_NEW_CHAT_EVENT = "musepi-open-new-chat";
/** Leave the notification surface for the conversation a note belongs in. */
export const OPEN_NOTIFICATION_CHAT_EVENT = "musepi-open-notification-chat";
/** Open the SPECIFIC conversation that raised a note. The payload carries the
 *  id, so the shell can switch to it rather than to whichever chat is current —
 *  the difference between "go to chat" and "go to the chat this came from". */
export const OPEN_NOTIFICATION_SESSION_EVENT = "musepi-open-notification-session";

export function openNotificationInbox(): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent(OPEN_NOTIFICATION_INBOX_EVENT));
}

export function subscribeNotificationInboxRequest(listener: () => void): () => void {
	if (typeof window === "undefined") return () => {};
	const handler = (): void => listener();
	window.addEventListener(OPEN_NOTIFICATION_INBOX_EVENT, handler);
	return () => window.removeEventListener(OPEN_NOTIFICATION_INBOX_EVENT, handler);
}

export function openNewChat(): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent(OPEN_NEW_CHAT_EVENT));
}

export function subscribeNewChatRequest(listener: () => void): () => void {
	if (typeof window === "undefined") return () => {};
	const handler = (): void => listener();
	window.addEventListener(OPEN_NEW_CHAT_EVENT, handler);
	return () => window.removeEventListener(OPEN_NEW_CHAT_EVENT, handler);
}

export function openNotificationChat(): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent(OPEN_NOTIFICATION_CHAT_EVENT));
}

/** Ask the shell to open one conversation. */
export function openNotificationSession(sessionId: string): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent(OPEN_NOTIFICATION_SESSION_EVENT, { detail: { sessionId } }));
}

export function subscribeNotificationSessionRequest(listener: (sessionId: string) => void): () => void {
	if (typeof window === "undefined") return () => {};
	const handler = (event: Event): void => {
		const id = (event as CustomEvent<{ sessionId?: string }>).detail?.sessionId;
		if (typeof id === "string" && id) listener(id);
	};
	window.addEventListener(OPEN_NOTIFICATION_SESSION_EVENT, handler);
	return () => window.removeEventListener(OPEN_NOTIFICATION_SESSION_EVENT, handler);
}

/** The bell's sheet opened or closed. The live deck reads this: a card and the
 *  row it becomes must never be on screen at once — the reference centre retires
 *  every pending card when its popover opens, because the notes are now visible
 *  in the list itself. */
const NOTIFICATION_SHEET_STATE_EVENT = "musepi-notification-sheet";

export function publishNotificationSheetOpen(open: boolean): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent(NOTIFICATION_SHEET_STATE_EVENT, { detail: { open } }));
}

export function subscribeNotificationSheetState(listener: (open: boolean) => void): () => void {
	if (typeof window === "undefined") return () => {};
	const handler = (event: Event): void => {
		const open = (event as CustomEvent<{ open?: boolean }>).detail?.open;
		if (typeof open === "boolean") listener(open);
	};
	window.addEventListener(NOTIFICATION_SHEET_STATE_EVENT, handler);
	return () => window.removeEventListener(NOTIFICATION_SHEET_STATE_EVENT, handler);
}

/** Open the bell on ONE note. A live card and the history row it becomes are the
 *  same note, so clicking the card is "show me this in the bell" rather than a
 *  second, card-local detail the bell does not know about. */
const OPEN_NOTIFICATION_NOTE_EVENT = "musepi-open-notification-note";

export function openNotificationNote(id: number): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent(OPEN_NOTIFICATION_NOTE_EVENT, { detail: { id } }));
}

export function subscribeNotificationNoteRequest(listener: (id: number) => void): () => void {
	if (typeof window === "undefined") return () => {};
	const handler = (event: Event): void => {
		const id = (event as CustomEvent<{ id?: number }>).detail?.id;
		if (typeof id === "number" && Number.isFinite(id)) listener(id);
	};
	window.addEventListener(OPEN_NOTIFICATION_NOTE_EVENT, handler);
	return () => window.removeEventListener(OPEN_NOTIFICATION_NOTE_EVENT, handler);
}

export function subscribeNotificationChatRequest(listener: () => void): () => void {
	if (typeof window === "undefined") return () => {};
	const handler = (): void => listener();
	window.addEventListener(OPEN_NOTIFICATION_CHAT_EVENT, handler);
	return () => window.removeEventListener(OPEN_NOTIFICATION_CHAT_EVENT, handler);
}
