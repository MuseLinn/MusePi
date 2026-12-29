/**
 * Global dictation (Codex parity): a system shortcut records the default
 * microphone in the Electron main process, the daemon transcribes locally, and
 * the transcript is typed into whichever application has focus.
 *
 * Everything here is opt-in (`dictation.globalEnabled`). The recording never
 * focuses a MusePi window — the HUD is shown with `showInactive`, so the
 * text lands in the app the user was already using. When the native input
 * bridge cannot deliver the text, the transcript is copied to the clipboard
 * and the HUD offers the manual-paste recovery Codex uses; that is a failure
 * path, not a second mode.
 *
 * Native pieces come from `@musepi/pi-natives`:
 *   - `AudioCapture(16000)` — default microphone, mono f32
 *   - `DesktopSession.typeText("desktop", …)` — the same keyboard bridge the
 *     computer tool uses. Newer builds expose a control lease; when they do it
 *     is taken and released around the insertion.
 */
const { ipcMain } = require("electron");
const { applyDictationPostprocess } = require("./dictation-postprocess.cjs");
const { DictationTriggerMachine, GAP_MS } = require("./dictation-trigger.cjs");

const SAMPLE_RATE = 16_000;
const MAX_SECONDS = 600;
const MIN_SAMPLES = SAMPLE_RATE / 2;
const DEFAULT_SHORTCUT = "CommandOrControl+Alt+Space";
const MODIFIER_TOKENS = new Set([
	"commandorcontrol",
	"command",
	"cmd",
	"control",
	"ctrl",
	"leftcontrol",
	"leftctrl",
	"lctrl",
	"rightcontrol",
	"rightctrl",
	"rctrl",
	"alt",
	"option",
	"opt",
	"leftalt",
	"leftoption",
	"lalt",
	"rightalt",
	"rightoption",
	"ralt",
	"shift",
	"leftshift",
	"lshift",
	"rightshift",
	"rshift",
	"super",
	"meta",
	"win",
	"leftsuper",
	"leftmeta",
	"leftwin",
	"lwin",
	"rightsuper",
	"rightmeta",
	"rightwin",
	"rwin",
]);
const SIDED_MODIFIER_TOKENS = new Set([
	"leftcontrol",
	"leftctrl",
	"lctrl",
	"rightcontrol",
	"rightctrl",
	"rctrl",
	"leftalt",
	"leftoption",
	"lalt",
	"rightalt",
	"rightoption",
	"ralt",
	"leftshift",
	"lshift",
	"rightshift",
	"rshift",
	"leftsuper",
	"leftmeta",
	"leftwin",
	"lwin",
	"rightsuper",
	"rightmeta",
	"rightwin",
	"rwin",
]);

function normalizeDictationAccelerator(raw) {
	if (typeof raw !== "string") return DEFAULT_SHORTCUT;
	// Older UI builds persisted Spacebar as literal " " ("CommandOrControl+Alt+ ").
	// Repair before trimming so the trailing slot recovers to "Space".
	const repaired = /\+ +$/.test(raw) ? raw.replace(/ +$/, "Space") : raw;
	const parts = repaired
		.split("+")
		.map(part => part.trim())
		.filter(Boolean);
	return parts.length > 0 ? parts.join("+") : DEFAULT_SHORTCUT;
}

function isModifierOnlyAccelerator(accelerator) {
	const parts = String(accelerator ?? "")
		.split("+")
		.map(part => part.trim().toLowerCase())
		.filter(Boolean);
	return parts.length > 0 && parts.every(part => MODIFIER_TOKENS.has(part));
}

function hasSidedModifierAccelerator(accelerator) {
	const parts = String(accelerator ?? "")
		.split("+")
		.map(part => part.trim().toLowerCase())
		.filter(Boolean);
	return parts.some(part => SIDED_MODIFIER_TOKENS.has(part));
}

function requiresNativeMonitor(accelerator, trigger) {
	return trigger !== "toggle" || isModifierOnlyAccelerator(accelerator) || hasSidedModifierAccelerator(accelerator);
}
/** Window size includes the 18px transparent inset around the capsule
 *  (dictation.css body padding) so the shadow never clips while avoiding a
 *  tall click-blocking dead zone above the pill. */
const HUD_SIZE = { width: 420, height: 128 };

/** Quantise float samples so streamed chunks stay inside one RPC frame. */
function quantizeSamples(samples) {
	const out = new Array(samples.length);
	for (let i = 0; i < samples.length; i += 1) out[i] = Math.round(samples[i] * 1000) / 1000;
	return out;
}

function rms(samples) {
	if (samples.length === 0) return 0;
	let sum = 0;
	for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
	return Math.min(1, Math.sqrt(sum / samples.length) * 4.0);
}

const CJK_CHAR = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uff00-\uffef]/u;

function appendTranscript(base, addition) {
	const text = (addition ?? "").trim();
	if (!text) return base;
	if (base && !CJK_CHAR.test(base.at(-1)) && !CJK_CHAR.test(text[0])) return `${base} ${text}`;
	return `${base}${text}`;
}

class GlobalDictation {
	constructor(deps) {
		this.BrowserWindow = deps.BrowserWindow;
		this.globalShortcut = deps.globalShortcut;
		this.screen = deps.screen;
		this.clipboard = deps.clipboard;
		this.shell = deps.shell;
		this.path = deps.path;
		this.distDir = deps.distDir;
		this.preloadPath = deps.preloadPath;
		this.request = deps.request;
		this.subscribe = deps.subscribe;
		this.ensureDaemon = deps.ensureDaemon;
		this.log = deps.log ?? (() => {});
		this.app = deps.app;
		this.onHandoff = typeof deps.onHandoff === "function" ? deps.onHandoff : null;

		this.dictationTargets = new Map();
		this.createKeyMonitor = deps.createKeyMonitor;
		this.keyMonitor = null;
		this.trigger = "toggle";
		this.holdActive = false;
		this.holdInternalTarget = null;
		this.triggerMachine = null;
		this.triggerTimer = null;
		this.triggerTarget = null;
		this.pendingTriggerStop = false;
		this.toggleFallback = false;
		this.enabled = false;
		this.accelerator = "";
		this.capturingShortcut = false;
		this.lastToggleEventAt = 0;
		this.lastToggleAt = 0;
		this.settingsTimer = null;
		this.window = null;
		this.pendingState = null;
		this.loading = false;
		this.nativeModule = null;
		this.session = null;
		this.capture = null;
		this.sampleCount = 0;
		this.lastLevel = 0;
		this.sessionId = null;
		this.streamQueue = Promise.resolve();
		this.streamSegments = new Map();
		this.streamPartial = "";
		this.streamPartialId = null;
		this.startedAt = 0;
		this.recordTimer = null;
		this.escRegistered = false;
		this.transcript = "";
		this.phase = "hidden";
		this.locale = undefined;
		this.downloadKey = null;
		this.finishing = false;
		this.generation = 0;
		this.registered = null;
		this.hideTimer = null;
		this.hideWindowTimer = null;
		this.language = undefined;
		this.modelKey = "balanced";
		this.cloudModel = "";
		this.sttProvider = "local";
		this.vadEndMs = undefined;
		this.speakerMode = "off";
		this.enhanceAudio = false;
		this.sttEnabled = true;
		this.wordReplacements = "";
		this.cleanupFillers = true;
		this.audioSeconds = 0;
	}

	async start() {
		ipcMain.handle("dictation:action", (_event, payload) => this.action(payload?.type));
		ipcMain.handle("dictation:target", (event, payload) => this.setDictationTarget(event, payload));
		ipcMain.handle("dictation:status", () => ({
			enabled: this.enabled,
			accelerator: this.accelerator,
			registered: this.registered,
		}));
		ipcMain.handle("dictation:setCapturing", (_event, payload) => this.setCapturing(payload?.capturing === true));
		ipcMain.handle("dictation:sync", () => this.syncSettings({ force: true }));
		this.subscribe(event => this.handleEvent(event));
		await this.syncSettings();
		this.settingsTimer = setInterval(() => void this.syncSettings(), 10_000);
		this.app?.on?.("will-quit", () => this.dispose());
	}

	async setCapturing(capturing) {
		this.capturingShortcut = Boolean(capturing);
		if (this.capturingShortcut) {
			this.cancel();
			this.unregisterShortcut();
			return;
		}
		await this.syncSettings({ force: true });
	}

	activeModelLabel() {
		return this.sttProvider === "cloud" ? this.cloudModel || "cloud" : this.modelKey;
	}

	async syncSettings(opts = {}) {
		if (!(await this.ensureDaemon())) return;
		const values = await this.request(
			"settings.get",
			{
				keys: [
					"dictation.globalEnabled",
					"dictation.globalShortcut",
					"dictation.globalTrigger",
					"stt.enabled",
					"stt.language",
					"stt.modelName",
					"stt.provider",
					"stt.cloudModel",
					"stt.vadEndMs",
					"stt.speakerMode",
					"stt.enhanceAudio",
					"stt.wordReplacements",
					"stt.cleanupFillers",
					"settings.locale",
				],
			},
			4000,
		);
		if (!values) return;
		if (typeof values["settings.locale"] === "string") this.locale = values["settings.locale"];
		const rawLang = typeof values["stt.language"] === "string" ? values["stt.language"].trim() : "";
		if (rawLang && rawLang.toLowerCase() !== "auto") {
			this.language = rawLang;
		} else if (!rawLang && (this.locale ?? "").toLowerCase().startsWith("zh")) {
			this.language = "zh";
		} else {
			this.language = undefined;
		}
		this.modelKey =
			typeof values["stt.modelName"] === "string" && values["stt.modelName"].trim()
				? values["stt.modelName"].trim()
				: "balanced";
		this.cloudModel = typeof values["stt.cloudModel"] === "string" ? values["stt.cloudModel"].trim() : "";
		this.sttProvider = values["stt.provider"] === "cloud" ? "cloud" : "local";
		const parsedVad = Number(values["stt.vadEndMs"]);
		this.vadEndMs = Number.isFinite(parsedVad) && parsedVad > 0 ? parsedVad : undefined;
		this.speakerMode = ["off", "prefer", "strict"].includes(values["stt.speakerMode"])
			? values["stt.speakerMode"]
			: "off";
		this.enhanceAudio = values["stt.enhanceAudio"] === true;
		this.wordReplacements = typeof values["stt.wordReplacements"] === "string" ? values["stt.wordReplacements"] : "";
		this.cleanupFillers = values["stt.cleanupFillers"] !== false;
		if (opts.refreshOnly) return;
		const enabled = values["dictation.globalEnabled"] === true;
		const accelerator = normalizeDictationAccelerator(values["dictation.globalShortcut"]);
		const rawTrigger = values["dictation.globalTrigger"];
		const trigger = ["hold", "doubleTap", "holdOrDoubleTap"].includes(rawTrigger) ? rawTrigger : "toggle";
		if (this.capturingShortcut) {
			this.enabled = enabled;
			this.accelerator = accelerator;
			this.trigger = trigger;
			this.unregisterShortcut();
			return;
		}
		const alreadyArmed = enabled ? this.keyMonitor !== null || this.registered !== null : true;
		if (
			!opts.force &&
			enabled === this.enabled &&
			accelerator === this.accelerator &&
			trigger === this.trigger &&
			alreadyArmed
		) {
			return;
		}
		this.unregisterShortcut();
		this.enabled = enabled;
		this.accelerator = accelerator;
		this.trigger = trigger;
		this.toggleFallback = false;
		if (!enabled) {
			this.registered = null;
			return;
		}
		if (requiresNativeMonitor(accelerator, trigger)) {
			try {
				const monitor = await this.createHoldMonitor(accelerator);
				if (!this.enabled || this.trigger !== trigger || this.accelerator !== accelerator || this.capturingShortcut) {
					monitor.close();
					return;
				}
				this.keyMonitor = monitor;
				this.triggerMachine = new DictationTriggerMachine(trigger);
				this.registered = true;
			} catch (err) {
				this.log(`global dictation ${trigger} shortcut failed: ${err?.message ?? err}`);
				if (!isModifierOnlyAccelerator(accelerator) && !hasSidedModifierAccelerator(accelerator)) {
					this.toggleFallback = true;
					this.log(`global dictation ${trigger} shortcut using toggle fallback`);
					this.registerToggleShortcut(accelerator);
				}
				this.registered = false;
			}
			return;
		}
		this.registerToggleShortcut(accelerator);
	}

	registerToggleShortcut(accelerator) {
		try {
			const ok = this.globalShortcut.register(accelerator, () => {
				// OS key-repeat fires every ~30–60ms while a chord stays held.
				// Advancing lastToggleEventAt on every callback suppresses repeat
				// storms completely instead of toggling on/off every 450ms.
				const now = Date.now();
				const sinceEvent = now - (this.lastToggleEventAt ?? 0);
				const sinceToggle = now - (this.lastToggleAt ?? 0);
				this.lastToggleEventAt = now;
				if (sinceEvent < 260 || sinceToggle < 450) return;
				this.lastToggleAt = now;
				void this.toggle();
			});
			this.registered = ok;
			this.log(`global dictation shortcut ${accelerator}: ${ok ? "registered" : "unavailable"}`);
		} catch (err) {
			this.registered = false;
			this.log(`global dictation shortcut failed: ${err?.message ?? err}`);
		}
	}

	async createHoldMonitor(accelerator) {
		const callback = (first, second) => {
			if (first instanceof Error) {
				this.log(`dictation key monitor error: ${first.message}`);
				return;
			}
			const event = typeof first === "string" ? first : second;
			if (event === "press" || event === "release" || event === "cancel") {
				void this.handleTriggerEvent(event, accelerator);
			}
		};
		if (this.createKeyMonitor) return this.createKeyMonitor(accelerator, callback);
		const native = await this.loadNative();
		if (!native?.DictationKeyMonitor) throw new Error("native trigger monitor unavailable");
		return new native.DictationKeyMonitor(accelerator, callback);
	}

	clearTriggerTimer() {
		if (this.triggerTimer) clearTimeout(this.triggerTimer);
		this.triggerTimer = null;
	}

	resetTrigger() {
		this.clearTriggerTimer();
		this.triggerMachine?.reset();
		this.triggerTarget = null;
		this.pendingTriggerStop = false;
		this.holdActive = false;
		this.holdInternalTarget = null;
	}

	async handleTriggerEvent(event, accelerator) {
		if (!this.enabled || this.accelerator !== accelerator || !this.triggerMachine) return;
		const action = this.triggerMachine.handle(event, Date.now());
		await this.applyTriggerAction(action);
	}

	async applyTriggerAction(action) {
		if (!action || !this.triggerMachine) return;
		if (action === "toggle") {
			this.clearTriggerTimer();
			await this.toggle();
			return;
		}
		if (action === "cancel") {
			this.clearTriggerTimer();
			this.holdActive = false;
			this.pendingTriggerStop = false;
			const target = this.triggerTarget;
			this.triggerTarget = null;
			if (target) {
				this.sendInternalTarget(target);
				return;
			}
			this.cancel();
			return;
		}
		if (action === "pending") {
			// holdOrDoubleTap quick release: give the second tap its gap,
			// then finish as a plain hold would have.
			this.clearTriggerTimer();
			this.triggerTimer = setTimeout(() => {
				this.triggerTimer = null;
				void this.applyTriggerAction(this.triggerMachine?.handleTimeout(Date.now()));
			}, GAP_MS + 10);
			return;
		}
		if (action === "lock") {
			this.clearTriggerTimer();
			return;
		}
		if (action === "start") {
			this.clearTriggerTimer();
			if (this.capture) {
				// Orphaned recording (a stop landed while begin() was still
				// loading and was missed): this press unsticks it instead of
				// silently starting a second capture.
				this.triggerMachine.reset();
				this.finishRecording();
				return;
			}
			if (this.loading || this.finishing || this.downloadKey) {
				this.triggerMachine.reset();
				return;
			}
			this.holdActive = true;
			const target = this.routeInternalShortcut();
			if (target) {
				this.triggerTarget = target;
				return;
			}
			// Immediate HUD feedback: begin() can take a moment (daemon
			// probe, model check) and a silent wait reads as "no reaction".
			this.show({
				phase: "recording",
				level: 0,
				seconds: 0,
				partialText: "",
				modelKey: this.activeModelLabel(),
				trigger: this.trigger,
			});
			await this.begin();
			return;
		}
		if (action === "stop") {
			this.clearTriggerTimer();
			this.holdActive = false;
			const target = this.triggerTarget;
			this.triggerTarget = null;
			if (target) {
				this.sendInternalTarget(target);
				return;
			}
			if (this.capture) this.finishRecording();
			else if (this.loading) this.pendingTriggerStop = true;
		}
	}

	unregisterShortcut() {
		this.lastToggleEventAt = 0;
		this.lastToggleAt = 0;
		this.keyMonitor?.close();
		this.keyMonitor = null;
		this.resetTrigger();
		if (!this.accelerator) return;
		try {
			this.globalShortcut.unregister(this.accelerator);
		} catch {
			// already gone
		}
	}

	setDictationTarget(event, payload) {
		const sender = event.sender;
		const id = sender.id;
		const state = { focused: payload?.focused === true, active: payload?.active === true };
		if (!state.focused && !state.active) {
			this.dictationTargets.delete(id);
			return;
		}
		if (!this.dictationTargets.has(id)) {
			sender.once?.("destroyed", () => this.dictationTargets.delete(id));
		}
		this.dictationTargets.set(id, state);
	}

	sendInternalTarget(id) {
		const win = this.BrowserWindow.getAllWindows().find(candidate => candidate.webContents.id === id);
		if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return false;
		win.webContents.send("dictation:toggle");
		return true;
	}

	routeInternalShortcut() {
		for (const [id, state] of this.dictationTargets) {
			if (state.active && this.sendInternalTarget(id)) return id;
		}
		const focused = this.BrowserWindow.getFocusedWindow();
		if (!focused) return null;
		const state = this.dictationTargets.get(focused.webContents.id);
		return state?.focused === true && this.sendInternalTarget(focused.webContents.id) ? focused.webContents.id : null;
	}

	async toggle() {
		if (this.loading || this.finishing || this.downloadKey) return;
		if (this.routeInternalShortcut()) return;
		if (this.capture) {
			this.finishRecording();
			return;
		}
		this.show({
			phase: "recording",
			level: 0,
			seconds: 0,
			partialText: "",
			modelKey: this.activeModelLabel(),
			trigger: this.trigger,
		});
		await this.begin();
	}

	async begin() {
		this.pendingTriggerStop = false;
		const startGen = ++this.generation;

		if (!(await this.ensureDaemon())) {
			if (this.generation === startGen) this.fail("globalDictation.noDaemon", { sticky: true });
			return;
		}
		if (this.generation !== startGen) return;
		await this.syncSettings({ refreshOnly: true });
		if (this.generation !== startGen) return;
		this.loading = true;
		try {
			if (this.sttProvider !== "cloud") {
				const status = await this.request("stt.modelStatus", {}, 6000);
				if (this.generation !== startGen) return;
				const key = status?.defaultKey ?? status?.models?.[0]?.key;
				this.modelKey = key || this.modelKey;
				const cached = status?.models?.find(model => model.key === key)?.cached ?? status?.defaultCached ?? false;
				if (!key) {
					this.fail("globalDictation.failed", { sticky: true });
					return;
				}
				if (!cached) {
					this.downloadKey = key;
					this.show({ phase: "downloading", percent: 0 });
					void this.request("stt.modelDownload", { modelKey: key }, 120_000);
					return; // the download event starts the recording
				}
			}
			await this.startCapture(startGen);
		} finally {
			if (this.generation === startGen) this.loading = false;
		}
	}

	async startCapture(existingGeneration) {
		const native = await this.loadNative();
		if (!native) {
			if (existingGeneration === undefined || this.generation === existingGeneration) {
				this.fail("globalDictation.failed", { sticky: true });
			}
			return;
		}
		if (existingGeneration !== undefined && this.generation !== existingGeneration) return;
		this.sampleCount = 0;
		this.lastLevel = 0;
		this.transcript = "";
		const generation = existingGeneration === undefined ? ++this.generation : existingGeneration;
		this.streamSegments.clear();
		this.streamPartial = "";
		this.streamPartialId = null;
		this.streamQueue = Promise.resolve();
		try {
			const started = await this.request(
				"voice.frontendStreamStart",
				{
					modelKey: this.modelKey,
					...(this.language && this.language !== "auto" ? { language: this.language } : {}),
					...(this.vadEndMs ? { vadEndMs: this.vadEndMs } : {}),
					speakerMode: this.speakerMode,
					enhanceAudio: this.enhanceAudio,
				},
				45_000,
			);
			if (generation !== this.generation || !started?.sessionId) return;
			this.sessionId = started.sessionId;
			this.startedAt = Date.now();
			this.registerEscape();
			this.capture = new native.AudioCapture(SAMPLE_RATE, (error, samples) => {
				if (generation !== this.generation) return;
				if (error) {
					this.log(`dictation capture error: ${error.message}`);
					this.abortCapture();
					this.fail("globalDictation.failed", { sticky: true });
					return;
				}
				if (!samples || samples.length === 0) return;
				this.sampleCount += samples.length;
				this.lastLevel = rms(samples);
				this.queueStreamAudio(samples, generation);
				if (this.sampleCount >= MAX_SECONDS * SAMPLE_RATE) this.finishRecording();
			});
		} catch (err) {
			this.log(`dictation mic/stream failed: ${err?.message ?? err}`);
			this.cancelStream();
			this.fail("globalDictation.micFailed", { sticky: true });
			return;
		}
		this.show({
			phase: "recording",
			level: 0,
			seconds: 0,
			partialText: "",
			modelKey: this.activeModelLabel(),
			trigger: this.trigger,
		});
		this.recordTimer = setInterval(() => this.pushRecordingState(), 50);
		if (this.pendingTriggerStop) {
			// The trigger already ended while begin() was loading: finish
			// immediately instead of leaving an orphaned recording running.
			this.pendingTriggerStop = false;
			queueMicrotask(() => this.finishRecording());
		}
	}

	queueStreamAudio(samples, generation) {
		const sessionId = this.sessionId;
		const audio = quantizeSamples(samples);
		this.streamQueue = this.streamQueue.then(async () => {
			if (generation !== this.generation || sessionId !== this.sessionId) return;
			await this.request("voice.frontendStreamAudio", { sessionId, audio }, 180_000);
		});
		void this.streamQueue.catch(err => {
			if (generation !== this.generation) return;
			this.log(`dictation audio stream failed: ${err?.message ?? err}`);
			this.abortCapture();
			this.fail("globalDictation.failed", { sticky: true });
		});
	}

	pushRecordingState() {
		if (!this.capture) return;
		this.show({
			phase: "recording",
			level: this.lastLevel,
			seconds: Math.min(MAX_SECONDS, Math.floor((Date.now() - this.startedAt) / 1000)),
			partialText: this.displayTranscript(),
			modelKey: this.activeModelLabel(),
			trigger: this.trigger,
		});
	}

	finishRecording() {
		if (!this.capture || this.finishing) return;
		this.finishing = true;
		this.unregisterEscape();
		if (this.recordTimer) clearInterval(this.recordTimer);
		this.recordTimer = null;
		try {
			this.capture.stop();
		} catch {
			// capture already ended
		}
		this.capture = null;
		const sessionId = this.sessionId;
		if (this.sampleCount < MIN_SAMPLES || !sessionId) {
			this.cancelStream();
			this.finishing = false;
			this.show({ phase: "error", message: "globalDictation.tooShort" });
			this.scheduleHide(1600);
			return;
		}
		this.audioSeconds = this.sampleCount / SAMPLE_RATE;
		void this.transcribeAndInsert(sessionId, this.generation)
			.catch(err => {
				this.log(`dictation transcribe failed: ${err?.message ?? err}`);
				this.fail("globalDictation.failed", { sticky: true });
			})
			.finally(() => {
				this.finishing = false;
			});
	}

	async transcribeAndInsert(sessionId, generation) {
		this.show({
			phase: "transcribing",
			partialText: this.displayTranscript(),
			modelKey: this.activeModelLabel(),
			trigger: this.trigger,
		});
		await this.streamQueue;
		if (generation !== this.generation || sessionId !== this.sessionId) return;
		const result = await this.request("voice.frontendStreamStop", { sessionId }, 180_000);
		if (generation !== this.generation) return;
		for (const [segmentId, segment] of (result?.results ?? []).entries()) {
			if (segment.text && segment.state !== "reject") this.streamSegments.set(segmentId, segment.text);
		}
		const rawText = (typeof result?.text === "string" ? result.text.trim() : "") || this.finalizedTranscript();
		this.clearStream();
		if (!rawText) {
			this.show({ phase: "error", message: "globalDictation.empty" });
			this.scheduleHide(1600);
			return;
		}
		// Same deterministic output pipeline as the composer (cleanup →
		// word replacements; no session model here, so no auto-enhance).
		// The processed text is what gets inserted and what the HUD copy
		// action recovers with.
		const processStartedAt = Date.now();
		const processed = applyDictationPostprocess(rawText, {
			replacements: this.wordReplacements,
			cleanup: this.cleanupFillers,
		});
		const text = processed.text || rawText;
		const meta = {
			modelKey: this.modelKey,
			processingMs: Math.max(0, Date.now() - processStartedAt),
			replacedCount: processed.replacedCount,
			cleaned: processed.cleaned,
		};
		this.transcript = text;
		if (generation === this.generation) {
			this.request("stt.historyAdd", {
				entry: {
					rawText,
					finalText: text,
					replacedCount: processed.replacedCount,
					cleaned: processed.cleaned,
					enhanced: false,
					processingMs: meta.processingMs,
					audioSeconds: this.audioSeconds,
					modelKey: this.modelKey,
					source: "global",
				},
			}).catch(() => {});
		}
		this.show({
			phase: "inserting",
			partialText: text,
			modelKey: this.activeModelLabel(),
			trigger: this.trigger,
		});
		if (generation !== this.generation) return;
		const inserted = await this.typeIntoFocusedApp(text);
		if (inserted) {
			this.show({ phase: "done", partialText: text, meta });
			this.scheduleHide(1400);
			return;
		}
		try {
			this.clipboard.writeText(text);
		} catch {
			// clipboard unavailable; the HUD still offers copy
		}
		this.show({ phase: "error", message: "globalDictation.pasteFailed", copy: true, settings: process.platform === "darwin" });
	}

	async typeIntoFocusedApp(text) {
		const native = await this.loadNative();
		if (!native) return false;
		try {
			this.session ||= new native.DesktopSession();
			const session = this.session;
			const hasLease = typeof session.acquireControl === "function";
			if (hasLease) {
				try {
					await session.acquireControl();
				} catch (err) {
					this.log(`dictation control lease refused: ${err?.message ?? err}`);
					return false;
				}
			}
			try {
				await session.typeText("desktop", text, { deliveryMode: "foreground" });
				this.onHandoff?.(this.window);
			} finally {
				if (hasLease) {
					try {
						session.releaseControl();
					} catch {
						// lease already gone
					}
				}
			}
			return true;
		} catch (err) {
			this.log(`dictation type failed: ${err?.message ?? err}`);
			return false;
		}
	}

	async loadNative() {
		if (this.nativeModule !== null) return this.nativeModule;
		try {
			this.nativeModule = await import("@musepi/pi-natives");
		} catch (err) {
			this.log(`dictation native load failed: ${err?.message ?? err}`);
			this.nativeModule = false;
		}
		return this.nativeModule || null;
	}

	finalizedTranscript() {
		return [...this.streamSegments.entries()]
			.sort(([left], [right]) => left - right)
			.reduce((text, [, segment]) => appendTranscript(text, segment), "");
	}

	displayTranscript() {
		return appendTranscript(this.finalizedTranscript(), this.streamPartial);
	}

	cancelStream() {
		const sessionId = this.sessionId;
		if (sessionId) void this.request("voice.frontendStreamCancel", { sessionId }).catch(() => {});
		this.clearStream();
	}

	clearStream() {
		this.sessionId = null;
		this.streamSegments.clear();
		this.streamPartial = "";
		this.streamPartialId = null;
	}

	handleEvent(event) {
		const kind = event?.kind;
		const payload = event?.payload;
		if (!payload) return;
		if (payload.sessionId && payload.sessionId === this.sessionId) {
			if (payload.type === "voice.frontendPartial") {
				this.streamPartial = payload.state === "reject" ? "" : (payload.text ?? "");
				this.streamPartialId = payload.segmentId;
				this.pushRecordingState();
				return;
			}
			if (payload.type === "voice.frontendSegment") {
				if (payload.state === "reject") this.streamSegments.delete(payload.segmentId);
				else this.streamSegments.set(payload.segmentId, payload.text ?? "");
				if (this.streamPartialId === payload.segmentId) {
					this.streamPartial = "";
					this.streamPartialId = null;
				}
				this.pushRecordingState();
				return;
			}
		}
		if (!this.downloadKey) return;
		const eventType = payload.type ?? kind;
		if (eventType !== "stt.downloadProgress" && eventType !== "stt.downloadDone") return;
		if (payload.modelKey !== this.downloadKey) return;
		if (eventType === "stt.downloadDone") {
			this.downloadKey = null;
			this.show({ phase: "downloading", percent: 100 });
			void this.startCapture().then(() => this.loadingDone());
			return;
		}
		const percent = Number.isFinite(payload.percent) ? payload.percent : 0;
		this.show({ phase: "downloading", percent });
	}

	loadingDone() {
		// begin() set loading for the preparation phase only.
	}

	abortCapture() {
		this.unregisterEscape();
		if (this.recordTimer) clearInterval(this.recordTimer);
		this.recordTimer = null;
		try {
			this.capture?.stop();
		} catch {
			// already stopped
		}
		this.capture = null;
		this.sampleCount = 0;
		this.lastLevel = 0;
	}

	cancel() {
		if (!this.capture && !this.loading && this.phase === "hidden") return;
		this.resetTrigger();
		this.downloadKey = null;
		this.loading = false;
		this.generation += 1;
		this.cancelStream();
		this.abortCapture();
		this.show({ phase: "hidden" });
		this.hideHud();
	}

	registerEscape() {
		if (this.escRegistered) return;
		try {
			this.escRegistered = this.globalShortcut.register("Escape", () => this.cancel());
		} catch {
			this.escRegistered = false;
		}
	}

	unregisterEscape() {
		if (!this.escRegistered) return;
		try {
			this.globalShortcut.unregister("Escape");
		} catch {
			// already gone
		}
		this.escRegistered = false;
	}

	fail(key, opts = {}) {
		this.show({ phase: "error", message: key, copy: this.transcript.trim().length > 0, settings: process.platform === "darwin" });
		if (!opts.sticky) this.scheduleHide(2400);
	}

	scheduleHide(ms) {
		if (this.hideTimer) clearTimeout(this.hideTimer);
		this.hideTimer = setTimeout(() => {
			this.hideTimer = null;
			if (this.phase === "recording" || this.phase === "transcribing" || this.phase === "inserting") return;
			this.hideHud();
		}, ms);
	}

	action(type) {
		if (type === "cancel") {
			this.cancel();
			return;
		}
		if (type === "close") {
			this.abortCapture();
			this.hideHud();
			return;
		}
		if (type === "copy" && this.transcript) {
			try {
				this.clipboard.writeText(this.transcript);
			} catch {
				// clipboard unavailable
			}
			this.show({ phase: "done", message: "globalDictation.copied" });
			this.scheduleHide(1200);
			return;
		}
		if (type === "settings" && process.platform === "darwin") {
			void this.shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility");
			this.hideHud();
		}
	}

	show(state) {
		if (state.phase === "hidden") {
			this.phase = "hidden";
			return;
		}
		this.phase = state.phase;
		if (this.hideWindowTimer) {
			clearTimeout(this.hideWindowTimer);
			this.hideWindowTimer = null;
		}
		if (this.hideTimer && state.phase !== "error") {
			// a new phase supersedes a pending auto-hide
			clearTimeout(this.hideTimer);
			this.hideTimer = null;
		}
		const win = this.hud();
		if (!win) return;
		const payload = { ...state, locale: this.locale };
		if (win.webContents.isLoading()) {
			this.pendingState = payload;
			return;
		}
		win.webContents.send("dictation:state", payload);
		this.reveal(win);
	}

	reveal(win) {
		if (!win.isVisible()) {
			this.positionHud(win);
			win.showInactive();
		}
	}

	positionHud(win) {
		const cursor = this.screen.getCursorScreenPoint();
		const display = this.screen.getDisplayNearestPoint(cursor);
		const work = display.workArea;
		const x = Math.round(work.x + (work.width - HUD_SIZE.width) / 2);
		const y = Math.round(work.y + work.height - HUD_SIZE.height - 28);
		win.setPosition(x, y);
	}

	hud() {
		if (this.window && !this.window.isDestroyed()) return this.window;
		const win = new this.BrowserWindow({
			width: HUD_SIZE.width,
			height: HUD_SIZE.height,
			title: "MusePi Dictation",
			frame: false,
			transparent: true,
			backgroundColor: "#00000000",
			alwaysOnTop: true,
			skipTaskbar: true,
			resizable: false,
			fullscreenable: false,
			focusable: false,
			show: false,
			hasShadow: false,
			webPreferences: {
				preload: this.preloadPath,
				contextIsolation: true,
				nodeIntegration: false,
				sandbox: true,
				backgroundThrottling: false,
			},
		});
		win.setAlwaysOnTop(true, "pop-up-menu");
		win.on?.("show", () => {
			if (!win.isDestroyed()) win.webContents.setBackgroundThrottling?.(false);
		});
		win.on?.("hide", () => {
			if (!win.isDestroyed()) win.webContents.setBackgroundThrottling?.(true);
		});
		win.loadFile(this.path.join(this.distDir, "dictation.html"));
		win.webContents.on("did-finish-load", () => {
			if (this.pendingState) {
				win.webContents.send("dictation:state", this.pendingState);
				this.pendingState = null;
				this.reveal(win);
			} else if (!win.isDestroyed() && !win.isVisible()) {
				win.webContents.setBackgroundThrottling?.(true);
			}
		});
		this.window = win;
		return win;
	}

	hideHud() {
		this.phase = "hidden";
		const win = this.window;
		if (!win || win.isDestroyed()) return;
		if (this.hideWindowTimer) clearTimeout(this.hideWindowTimer);
		if (win.isVisible() && !win.webContents.isLoading()) {
			// Let the HUD play its 160ms exit slide/fade before hiding the native window.
			win.webContents.send("dictation:state", { phase: "hidden", locale: this.locale });
			this.hideWindowTimer = setTimeout(() => {
				this.hideWindowTimer = null;
				if (this.phase === "hidden" && this.window && !this.window.isDestroyed()) {
					this.window.hide();
				}
			}, 180);
			return;
		}
		win.hide();
	}

	dispose() {
		this.cancelStream();
		this.unregisterShortcut();
		this.unregisterEscape();
		this.abortCapture();
		if (this.settingsTimer) clearInterval(this.settingsTimer);
		if (this.hideTimer) clearTimeout(this.hideTimer);
		if (this.hideWindowTimer) clearTimeout(this.hideWindowTimer);
		try {
			this.session?.close?.();
		} catch {
			// session already closed
		}
		if (this.window && !this.window.isDestroyed()) this.window.destroy();
	}
}

module.exports = {
	GlobalDictation,
	quantizeSamples,
	rms,
	normalizeDictationAccelerator,
	isModifierOnlyAccelerator,
	hasSidedModifierAccelerator,
	requiresNativeMonitor,
	MIN_SAMPLES,
	MAX_SECONDS,
	SAMPLE_RATE,
};