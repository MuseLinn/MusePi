/**
 * Queue of installed-app deep links (`musepi://app/<id>`), delivered to the
 * main renderer as `app:open` only once its webContents is ready.
 *
 * Kept out of main.cjs so the queue/flush contract is testable without
 * Electron: a link arriving before the main window finishes loading stays
 * queued (deduped by id), then `flush()` sends each `{ id, window }` once.
 */
"use strict";

const { parseAppLink } = require("./app-link.cjs");

/**
 * @param {object} options
 * @param {(payload: {id: string, window: boolean}) => void} options.send
 * @param {() => boolean} options.isReady
 * @param {() => void} [options.onReceived]
 */
function createAppOpenQueue({ send, isReady, onReceived }) {
	/** @type {Array<{id: string, window: boolean}>} */
	const pending = [];
	let flushing = false;

	function flush() {
		if (flushing || !isReady()) return false;
		flushing = true;
		try {
			while (pending.length > 0 && isReady()) {
				const next = pending.shift();
				try {
					send(next);
				} catch {
					// A dying webContents must not keep the queue stuck.
				}
			}
		} finally {
			flushing = false;
		}
		return pending.length === 0;
	}

	/** Route a URL. Returns true only for a valid app link (never OAuth). */
	function deliver(value) {
		const link = parseAppLink(value);
		if (!link) return false;
		onReceived?.(link);
		if (!pending.some(item => item.id === link.id && item.window === link.window) && pending.length < 20) {
			pending.push({ id: link.id, window: link.window });
		}
		if (isReady()) flush();
		return true;
	}

	return {
		deliver,
		flush,
		pending: () => pending.map(item => ({ ...item })),
	};
}

module.exports = { createAppOpenQueue };
