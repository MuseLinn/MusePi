/**
 * Cross-window photon handoff for MusePi Desktop.
 *
 * When a companion window (dictation HUD, desktop pet, or tray menu) hands
 * control or transcribed text to the main workspace window, computes the
 * source window's screen center mapped into the target window's local
 * coordinates and sends `{ fromX, fromY, kind }` so the main window renders
 * a smooth GPU light-orb arrival into the composer.
 */
"use strict";

function clamp(v, min, max) {
	return Math.max(min, Math.min(max, v));
}

function createSpatialContinuity({ BrowserWindow, ipcMain, getMainWindow }) {
	let started = false;

	function emitHandoffFromBounds(sourceBounds, kind = "dictation") {
		const target = typeof getMainWindow === "function" ? getMainWindow() : null;
		if (!target || target.isDestroyed() || !target.isVisible()) return;
		const wc = target.webContents;
		if (!wc || wc.isDestroyed()) return;

		let targetBounds;
		try {
			targetBounds = target.getBounds();
		} catch {
			return;
		}
		const sx = sourceBounds ? sourceBounds.x + sourceBounds.width / 2 : targetBounds.x + targetBounds.width / 2;
		const sy = sourceBounds ? sourceBounds.y + sourceBounds.height / 2 : targetBounds.y + targetBounds.height - 40;

		const fromX = Math.round(clamp(sx - targetBounds.x, 24, Math.max(24, targetBounds.width - 24)));
		const fromY = Math.round(clamp(sy - targetBounds.y, 24, Math.max(24, targetBounds.height - 24)));
		try {
			wc.send("spatial:handoff", { fromX, fromY, kind });
		} catch {
			// target tearing down
		}
	}

	function emitHandoffFromWindow(sourceWin, kind = "dictation") {
		if (!sourceWin || sourceWin.isDestroyed()) {
			emitHandoffFromBounds(null, kind);
			return;
		}
		try {
			emitHandoffFromBounds(sourceWin.getBounds(), kind);
		} catch {
			emitHandoffFromBounds(null, kind);
		}
	}

	const onIpcHandoff = (event, payload) => {
		const senderWin = BrowserWindow.fromWebContents(event.sender);
		const kind = typeof payload?.kind === "string" ? payload.kind : "pet";
		emitHandoffFromWindow(senderWin, kind);
	};

	function start() {
		if (started) return;
		started = true;
		ipcMain.on("spatial:handoff", onIpcHandoff);
	}

	function stop() {
		if (!started) return;
		started = false;
		ipcMain.removeListener("spatial:handoff", onIpcHandoff);
	}

	return { start, stop, emitHandoffFromWindow, emitHandoffFromBounds };
}

module.exports = { createSpatialContinuity };
