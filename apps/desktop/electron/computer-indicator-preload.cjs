// Minimal preload for the computer-use identity indicator window (#W326).
// The bar page is a static data-URL document; it only needs to report
// Stop / Stop all / let-continue clicks back to main. Kept separate from
// the main preload so the indicator page cannot reach app controls.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("computerIndicator", {
	/** Report a bar action ("stop" | "stopall" | "letgo") for a bot (or all). */
	act(action, botId) {
		ipcRenderer.send("cua:indicator-act", String(action ?? ""), botId ?? null);
	},
});
