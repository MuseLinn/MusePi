/**
 * High-taste visual & sensory enhancements for MusePi Desktop:
 *  Batch 1:
 *   1. Ambient Receding (`data-ambient-receding="on"`, `data-focus-mode="typing|streaming|idle"`)
 *   2. Micro-Optical Suite (`data-micro-optical="on"`, `data-agent-aura="idle|thinking|tool|approval"`)
 *   3. Circadian Optical Tone (`data-circadian-tone="on"`, `--gui-circadian-*`)
 *  Batch 2:
 *   4. Visual-Haptic-Audio Sync (`data-sensory-feedback="on"`, `triggerSensoryFeedback`)
 *  Batch 3:
 *   5. Cross-Window Spatial Continuity & Photon Handoff (`data-spatial-continuity="on"`)
 *
 * All preferences default ON (only explicit `"0"` disables them) and mirror
 * onto `document.documentElement.dataset` so `gui-visual-effects.css` stays
 * zero-JS on the hot render path.
 */
import { haptic } from "@musepi/client-core/src/lib/haptic";

export type VisualEffectPrefKey =
	| "ambientReceding"
	| "microOptical"
	| "circadianTone"
	| "sensoryFeedback"
	| "spatialContinuity";
export type AgentAuraState = "idle" | "thinking" | "tool" | "approval";
export type FocusModeState = "idle" | "typing" | "streaming";
export type SensoryCueKind = "tap" | "settle" | "complete" | "error";

const STORAGE_KEYS: Record<VisualEffectPrefKey, string> = {
	ambientReceding: "musepi-gui-ambient-receding",
	microOptical: "musepi-gui-micro-optical",
	circadianTone: "musepi-gui-circadian-tone",
	sensoryFeedback: "musepi-gui-sensory-feedback",
	spatialContinuity: "musepi-gui-spatial-continuity",
};

const DATASET_KEYS: Record<
	VisualEffectPrefKey,
	"ambientReceding" | "microOptical" | "circadianTone" | "sensoryFeedback" | "spatialContinuity"
> = {
	ambientReceding: "ambientReceding",
	microOptical: "microOptical",
	circadianTone: "circadianTone",
	sensoryFeedback: "sensoryFeedback",
	spatialContinuity: "spatialContinuity",
};

export interface VisualEffectsPrefs {
	ambientReceding: boolean;
	microOptical: boolean;
	circadianTone: boolean;
	sensoryFeedback: boolean;
	spatialContinuity: boolean;
}

function readFlag(key: string): boolean {
	try {
		return localStorage.getItem(key) !== "0";
	} catch {
		return true;
	}
}

export function readVisualEffectsPrefs(): VisualEffectsPrefs {
	return {
		ambientReceding: readFlag(STORAGE_KEYS.ambientReceding),
		microOptical: readFlag(STORAGE_KEYS.microOptical),
		circadianTone: readFlag(STORAGE_KEYS.circadianTone),
		sensoryFeedback: readFlag(STORAGE_KEYS.sensoryFeedback),
		spatialContinuity: readFlag(STORAGE_KEYS.spatialContinuity),
	};
}

export function applyVisualEffectPref(key: VisualEffectPrefKey, enabled: boolean): void {
	document.documentElement.dataset[DATASET_KEYS[key]] = enabled ? "on" : "off";
	if (key === "circadianTone") {
		if (enabled) applyCircadianOpticalTokens();
		else clearCircadianOpticalTokens();
	}
	if (key === "ambientReceding" && !enabled) {
		document.documentElement.dataset.focusMode = "idle";
	}
}

export function writeVisualEffectPref(key: VisualEffectPrefKey, enabled: boolean): void {
	try {
		localStorage.setItem(STORAGE_KEYS[key], enabled ? "1" : "0");
	} catch {
		// storage unavailable
	}
	applyVisualEffectPref(key, enabled);
}

export function applyCircadianOpticalTokens(now: Date = new Date()): void {
	const mins = now.getHours() * 60 + now.getMinutes();
	const warmth = Math.abs(mins - 720) / 720;
	const root = document.documentElement;
	const tintHex = warmth > 0.5 ? "#f59e0b" : "#38bdf8";
	const strengthPct = (2.2 + Math.abs(warmth - 0.5) * 6.0).toFixed(2);
	root.style.setProperty("--gui-circadian-tint", tintHex);
	root.style.setProperty("--gui-circadian-strength", `${strengthPct}%`);
}

function clearCircadianOpticalTokens(): void {
	const root = document.documentElement;
	root.style.removeProperty("--gui-circadian-tint");
	root.style.removeProperty("--gui-circadian-strength");
}

/* ============================================================================
   BATCH 2.1 — VISUAL-HAPTIC-AUDIO SYNC
   ============================================================================ */
let sharedAudioCtx: AudioContext | null = null;
let lastCueAt = 0;

function getAudioContext(): AudioContext | null {
	if (typeof window === "undefined") return null;
	try {
		if (!sharedAudioCtx) {
			const Ctor =
				window.AudioContext ||
				(window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
			if (!Ctor) return null;
			sharedAudioCtx = new Ctor();
		}
		if (sharedAudioCtx.state === "suspended") {
			void sharedAudioCtx.resume().catch(() => {});
		}
		return sharedAudioCtx;
	} catch {
		return null;
	}
}

export function triggerSensoryFeedback(kind: SensoryCueKind = "tap"): void {
	if (typeof document === "undefined") return;
	if (document.documentElement.dataset.sensoryFeedback !== "on") return;
	if (document.visibilityState === "hidden") return;

	const nowMs = performance.now();
	if (nowMs - lastCueAt < 90) return;
	lastCueAt = nowMs;

	const pattern = kind === "error" ? 2 : kind === "complete" || kind === "settle" ? 1 : 0;
	haptic(pattern);

	const ctx = getAudioContext();
	if (ctx?.state !== "running") return;

	try {
		const now = ctx.currentTime;
		const osc = ctx.createOscillator();
		const gain = ctx.createGain();
		osc.connect(gain);
		gain.connect(ctx.destination);

		if (kind === "complete") {
			osc.type = "triangle";
			osc.frequency.setValueAtTime(523.25, now);
			osc.frequency.exponentialRampToValueAtTime(783.99, now + 0.11);
			gain.gain.setValueAtTime(0.05, now);
			gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.22);
			osc.start(now);
			osc.stop(now + 0.23);
		} else if (kind === "error") {
			osc.type = "sine";
			osc.frequency.setValueAtTime(165, now);
			osc.frequency.exponentialRampToValueAtTime(112, now + 0.08);
			gain.gain.setValueAtTime(0.07, now);
			gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.09);
			osc.start(now);
			osc.stop(now + 0.1);
		} else if (kind === "settle") {
			osc.type = "sine";
			osc.frequency.setValueAtTime(170, now);
			osc.frequency.exponentialRampToValueAtTime(84, now + 0.05);
			gain.gain.setValueAtTime(0.055, now);
			gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.055);
			osc.start(now);
			osc.stop(now + 0.06);
		} else {
			osc.type = "sine";
			osc.frequency.setValueAtTime(220, now);
			osc.frequency.exponentialRampToValueAtTime(96, now + 0.042);
			gain.gain.setValueAtTime(0.065, now);
			gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.048);
			osc.start(now);
			osc.stop(now + 0.052);
		}
	} catch {
		// Audio node failed — silent fallback
	}
}

/* ============================================================================
   BATCH 3 — CROSS-WINDOW SPATIAL CONTINUITY & PHOTON HANDOFF
   ============================================================================ */
interface SpatialElectronApi {
	onSpatialHandoff?: (cb: (payload: { fromX: number; fromY: number; kind?: string }) => void) => () => void;
	emitSpatialHandoff?: (payload: { kind: string }) => void;
}

function getSpatialApi(): SpatialElectronApi | undefined {
	if (typeof window === "undefined") return undefined;
	return (window as unknown as { electronAPI?: SpatialElectronApi }).electronAPI;
}

export function emitSpatialHandoff(kind = "pet"): void {
	if (typeof document !== "undefined" && document.documentElement.dataset.spatialContinuity === "off") return;
	try {
		getSpatialApi()?.emitSpatialHandoff?.({ kind });
	} catch {
		// bridge unavailable
	}
}

export function mountSpatialLightListener(): () => void {
	const enabled = readFlag(STORAGE_KEYS.spatialContinuity);
	document.documentElement.dataset.spatialContinuity = enabled ? "on" : "off";
	return () => {};
}

function playPhotonArrival(fromX: number, fromY: number): void {
	if (document.documentElement.dataset.spatialContinuity !== "on") return;
	if (document.documentElement.classList.contains("gui-motion-off")) return;
	if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;

	const targetEl = document.querySelector<HTMLElement>(".gui-composer-shell");
	const rect = targetEl?.getBoundingClientRect();
	const endX = rect && rect.width > 0 ? rect.left + rect.width * 0.5 : window.innerWidth * 0.5;
	const endY = rect && rect.height > 0 ? rect.top + rect.height * 0.5 : window.innerHeight * 0.8;

	const orb = document.createElement("div");
	orb.className = "gui-photon-handoff-orb";
	document.body.appendChild(orb);

	const startTs = performance.now();
	const duration = 400;

	const step = (now: number): void => {
		const t = Math.min(1, (now - startTs) / duration);
		const ease = 1 - (1 - t) ** 3;
		const arc = Math.sin(t * Math.PI) * -44;
		const x = fromX + (endX - fromX) * ease;
		const y = fromY + (endY - fromY) * ease + arc;
		const scale = 1.15 - 0.55 * t;
		orb.style.transform = `translate3d(${x - 8}px, ${y - 8}px, 0) scale(${scale})`;
		orb.style.opacity = t > 0.82 ? String((1 - t) / 0.18) : "1";

		if (t < 1) {
			requestAnimationFrame(step);
		} else {
			orb.remove();
			triggerSensoryFeedback("settle");
			if (targetEl) {
				targetEl.classList.remove("gui-composer-shell--handoff-pulse");
				void targetEl.offsetWidth;
				targetEl.classList.add("gui-composer-shell--handoff-pulse");
				setTimeout(() => targetEl.classList.remove("gui-composer-shell--handoff-pulse"), 560);
			}
		}
	};
	requestAnimationFrame(step);
}

/* ============================================================================
   BATCH 1 — AGENT AURA + AMBIENT RECEDING STATE SYNC
   ============================================================================ */
export interface AuraSnapshotLike {
	streaming?: boolean;
	working?: boolean;
	activeTools?: { size?: number } | Map<unknown, unknown> | null;
	pendingApproval?: unknown;
	pendingApprovals?: { length?: number; size?: number } | null;
}

let isCurrentlyStreaming = false;
let isCurrentlyTyping = false;

function refreshFocusMode(): void {
	const root = document.documentElement;
	if (root.dataset.ambientReceding !== "on") {
		root.dataset.focusMode = "idle";
		return;
	}
	const next: FocusModeState = isCurrentlyTyping ? "typing" : isCurrentlyStreaming ? "streaming" : "idle";
	if (root.dataset.focusMode !== next) {
		root.dataset.focusMode = next;
	}
}

export function syncAgentAuraFromSnapshot(snap: AuraSnapshotLike | null | undefined): void {
	const root = document.documentElement;
	const hasApproval = Boolean(
		snap?.pendingApproval ||
			(snap?.pendingApprovals &&
				((typeof snap.pendingApprovals.length === "number" && snap.pendingApprovals.length > 0) ||
					(typeof snap.pendingApprovals.size === "number" && snap.pendingApprovals.size > 0))),
	);
	const hasTools = Boolean(snap?.activeTools && (snap.activeTools.size ?? 0) > 0);
	const busy = Boolean(snap?.streaming || snap?.working);

	let aura: AgentAuraState = "idle";
	if (hasApproval) aura = "approval";
	else if (hasTools) aura = "tool";
	else if (busy) aura = "thinking";

	if (root.dataset.agentAura !== aura) {
		root.dataset.agentAura = aura;
	}

	isCurrentlyStreaming = Boolean(snap?.streaming);
	refreshFocusMode();
}

function isComposerInputTarget(target: EventTarget | null): boolean {
	if (!(target instanceof Element)) return false;
	return Boolean(
		target.closest(".gui-composer-frame") ||
			target.closest(".musepi-composer-editor") ||
			target.closest(".gui-composer-shell"),
	);
}

export function initVisualEffects(): () => void {
	const prefs = readVisualEffectsPrefs();
	applyVisualEffectPref("ambientReceding", prefs.ambientReceding);
	applyVisualEffectPref("microOptical", prefs.microOptical);
	applyVisualEffectPref("circadianTone", prefs.circadianTone);
	applyVisualEffectPref("sensoryFeedback", prefs.sensoryFeedback);
	applyVisualEffectPref("spatialContinuity", prefs.spatialContinuity);
	document.documentElement.dataset.agentAura = "idle";
	delete document.documentElement.dataset.frameBudget;
	delete document.documentElement.dataset.vfxBudget;
	const unsubSpatialLight = mountSpatialLightListener();
	const unsubSpatialHandoff = getSpatialApi()?.onSpatialHandoff?.(payload => {
		if (typeof payload?.fromX === "number" && typeof payload?.fromY === "number") {
			playPhotonArrival(payload.fromX, payload.fromY);
		}
	});

	let typingStartTimer: ReturnType<typeof setTimeout> | null = null;
	let typingIdleTimer: ReturnType<typeof setTimeout> | null = null;

	const clearTypingTimers = (): void => {
		if (typingStartTimer) {
			clearTimeout(typingStartTimer);
			typingStartTimer = null;
		}
		if (typingIdleTimer) {
			clearTimeout(typingIdleTimer);
			typingIdleTimer = null;
		}
	};

	const onComposerInput = (ev: Event): void => {
		if (document.documentElement.dataset.ambientReceding !== "on") return;
		if (!isComposerInputTarget(ev.target)) return;

		if (!isCurrentlyTyping && !typingStartTimer) {
			typingStartTimer = setTimeout(() => {
				typingStartTimer = null;
				isCurrentlyTyping = true;
				refreshFocusMode();
			}, 750);
		}
		if (typingIdleTimer) clearTimeout(typingIdleTimer);
		typingIdleTimer = setTimeout(() => {
			typingIdleTimer = null;
			isCurrentlyTyping = false;
			refreshFocusMode();
		}, 2600);
	};

	const onFocusOut = (ev: FocusEvent): void => {
		if (!isComposerInputTarget(ev.target)) return;
		clearTypingTimers();
		if (isCurrentlyTyping) {
			isCurrentlyTyping = false;
			refreshFocusMode();
		}
	};

	document.addEventListener("input", onComposerInput, { passive: true, capture: true });
	document.addEventListener("focusout", onFocusOut, { passive: true, capture: true });

	const circadianTimer = setInterval(
		() => {
			if (document.documentElement.dataset.circadianTone === "on") {
				applyCircadianOpticalTokens();
			}
		},
		15 * 60 * 1000,
	);

	return () => {
		clearTypingTimers();
		unsubSpatialLight();
		unsubSpatialHandoff?.();
		clearInterval(circadianTimer);
		document.removeEventListener("input", onComposerInput, { capture: true });
		document.removeEventListener("focusout", onFocusOut, { capture: true });
	};
}
