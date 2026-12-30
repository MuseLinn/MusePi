/**
 * Portable share-queue and approval-URI helpers.
 *
 * Kept free of `@kit.*` imports so Bun contract tests can execute the same
 * parsers the shell uses when a Want arrives from the system share sheet or
 * a notification Approve / Deny button.
 */

export interface HarmonyApprovalAction {
	requestId: string;
	approve: boolean;
}

export interface HarmonyShareImage {
	name: string;
	mimeType: string;
	data: string;
}

export interface HarmonySharePayload {
	subject?: string;
	text?: string;
	images?: HarmonyShareImage[];
}

const SHARE_QUEUE_CAP: number = 8;
const APPROVAL_QUEUE_CAP: number = 8;

function trimText(value: string | undefined): string {
	return (value ?? '').trim();
}

/** True when the Want is a system share (`ohos.want.action.sendData`). */
export function isShareWantAction(action: string | undefined): boolean {
	return (action ?? '') === 'ohos.want.action.sendData';
}

/**
 * Parse `musepi://approval?requestId=&approve=` from a notification button.
 * `approve` is true for `1` / `true`; any other value is Deny.
 */
export function parseApprovalDeepLink(uri: string): HarmonyApprovalAction | null {
	const raw = uri.trim();
	if (!raw.startsWith('musepi://approval')) {
		return null;
	}
	const qIndex = raw.indexOf('?');
	if (qIndex < 0) {
		return null;
	}
	const query = raw.slice(qIndex + 1);
	let requestId = '';
	let approveRaw = '';
	const parts = query.split('&');
	for (let i = 0; i < parts.length; i++) {
		const part = parts[i];
		const eq = part.indexOf('=');
		const key = eq >= 0 ? part.slice(0, eq) : part;
		const value = eq >= 0 ? part.slice(eq + 1) : '';
		let decoded = value;
		try {
			decoded = decodeURIComponent(value);
		} catch (_e) {
			decoded = value;
		}
		if (key === 'requestId') {
			requestId = decoded.trim();
		} else if (key === 'approve') {
			approveRaw = decoded.trim().toLowerCase();
		}
	}
	if (requestId === '') {
		return null;
	}
	const action: HarmonyApprovalAction = {
		requestId: requestId,
		approve: approveRaw === '1' || approveRaw === 'true',
	};
	return action;
}

export function buildApprovalDeepLink(requestId: string, approve: boolean): string {
	const id = requestId.trim();
	return `musepi://approval?requestId=${encodeURIComponent(id)}&approve=${approve ? '1' : '0'}`;
}

function parseJsonArray(raw: string): Object[] {
	const trimmed = raw.trim();
	if (trimmed === '' || trimmed === '[]') {
		return [];
	}
	try {
		const parsed = JSON.parse(trimmed) as Object;
		if (Array.isArray(parsed)) {
			return parsed as Object[];
		}
	} catch (_e) {
		return [];
	}
	return [];
}

/** Append one share payload JSON object onto a queue JSON array. */
export function enqueueShareJson(queueJson: string, payloadJson: string): string {
	const queue = parseJsonArray(queueJson);
	try {
		const payload = JSON.parse(payloadJson) as Record<string, Object>;
		if (payload === null || typeof payload !== 'object') {
			return JSON.stringify(queue);
		}
		queue.push(payload);
	} catch (_e) {
		return JSON.stringify(queue);
	}
	while (queue.length > SHARE_QUEUE_CAP) {
		queue.shift();
	}
	return JSON.stringify(queue);
}

/** Drain the share queue; returns `{ itemsJson, remainingJson }`. */
export function drainShareQueue(queueJson: string): string {
	const items = parseJsonArray(queueJson);
	const out: Record<string, Object> = {};
	out['items'] = items;
	out['remaining'] = '[]';
	return JSON.stringify(out);
}

/** Append one approval action onto a queue JSON array. */
export function enqueueApprovalJson(queueJson: string, action: HarmonyApprovalAction): string {
	const queue = parseJsonArray(queueJson);
	const row: Record<string, Object> = {};
	row['requestId'] = action.requestId;
	row['approve'] = action.approve;
	queue.push(row);
	while (queue.length > APPROVAL_QUEUE_CAP) {
		queue.shift();
	}
	return JSON.stringify(queue);
}

/** Pop the oldest approval action. Empty string when the queue is empty. */
export function shiftApprovalJson(queueJson: string): string {
	const queue = parseJsonArray(queueJson);
	if (queue.length === 0) {
		const empty: Record<string, Object> = {};
		empty['action'] = '';
		empty['remaining'] = '[]';
		return JSON.stringify(empty);
	}
	const first = queue.shift() as Record<string, Object>;
	const out: Record<string, Object> = {};
	out['action'] = first;
	out['remaining'] = JSON.stringify(queue);
	return JSON.stringify(out);
}

/** Build a share payload JSON string from extracted text / image fields. */
export function buildSharePayloadJson(subject: string, text: string, imagesJson: string): string {
	const payload: Record<string, Object> = {};
	const cleanSubject = trimText(subject);
	const cleanText = trimText(text);
	if (cleanSubject !== '') {
		payload['subject'] = cleanSubject;
	}
	if (cleanText !== '') {
		payload['text'] = cleanText;
	}
	try {
		const images = JSON.parse(imagesJson) as Object;
		if (Array.isArray(images) && images.length > 0) {
			payload['images'] = images;
		}
	} catch (_e) {
		// Ignore malformed image arrays; text-only shares still land.
	}
	return JSON.stringify(payload);
}

export function sharePayloadHasContent(payloadJson: string): boolean {
	try {
		const payload = JSON.parse(payloadJson) as Record<string, Object>;
		if (payload === null || typeof payload !== 'object') {
			return false;
		}
		const subject = typeof payload['subject'] === 'string' ? (payload['subject'] as string).trim() : '';
		const text = typeof payload['text'] === 'string' ? (payload['text'] as string).trim() : '';
		const images = payload['images'];
		const hasImages = Array.isArray(images) && images.length > 0;
		return subject !== '' || text !== '' || hasImages;
	} catch (_e) {
		return false;
	}
}
