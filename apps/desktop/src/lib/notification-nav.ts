/**
 * Cross-component request to show the notifications page.
 *
 * The bell lives in the header and the notification page is a shell
 * destination owned by `app.tsx`; a window event is the seam the shell already
 * uses for the board, the task center and the capability center, so the bell
 * does not have to thread a callback through the header.
 */
export const OPEN_NOTIFICATION_INBOX_EVENT = "musepi-open-notifications";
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

export function subscribeNotificationChatRequest(listener: () => void): () => void {
	if (typeof window === "undefined") return () => {};
	const handler = (): void => listener();
	window.addEventListener(OPEN_NOTIFICATION_CHAT_EVENT, handler);
	return () => window.removeEventListener(OPEN_NOTIFICATION_CHAT_EVENT, handler);
}
