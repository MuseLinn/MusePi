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

export function subscribeNotificationChatRequest(listener: () => void): () => void {
	if (typeof window === "undefined") return () => {};
	const handler = (): void => listener();
	window.addEventListener(OPEN_NOTIFICATION_CHAT_EVENT, handler);
	return () => window.removeEventListener(OPEN_NOTIFICATION_CHAT_EVENT, handler);
}
