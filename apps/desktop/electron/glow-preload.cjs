// Minimal preload for the computer-use glow overlay window. The overlay
// is a plain static page (no bundle); it only needs to receive
// computer-input target events from the main process. Kept separate from
// the main preload.cjs so the overlay page cannot reach pet/main-window
// controls.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("glowBridge", {
	/** Subscribe to desktop input target events (one per action). */
	onTarget(callback) {
		const listener = (_event, input) => callback(input);
		ipcRenderer.on("glow:target", listener);
		return () => ipcRenderer.removeListener("glow:target", listener);
	},
	/** Accent color of the app theme; the overlay recolors itself when it changes. */
	onTheme(callback) {
		const listener = (_event, accent) => callback(accent);
		ipcRenderer.on("glow:theme", listener);
		return () => ipcRenderer.removeListener("glow:theme", listener);
	},
	/** The operation sequence ended: fade the outline and pointer out (1000ms). */
	onEnding(callback) {
		const listener = () => callback();
		ipcRenderer.on("glow:ending", listener);
		return () => ipcRenderer.removeListener("glow:ending", listener);
	},
	/** Re-enabled inside the fade window: cancel the ending timers. */
	onRestart(callback) {
		const listener = () => callback();
		ipcRenderer.on("glow:restart", listener);
		return () => ipcRenderer.removeListener("glow:restart", listener);
	},
});
