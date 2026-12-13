/**
 * The pet voice button's presentation state, derived from the main
 * window's dictation snapshot.
 *
 * The snapshot (`phase`/`error`/`starting`) is the single source of truth:
 * it is the active composer's `useDictation` phase forwarded over the pet
 * bridge (see client-ui-composer dictation-surface). This module only maps
 * it — plus the brief local "click sent, snapshot not yet back" pending
 * flag and the local request-timeout error — onto the button's state enum:
 *
 *   "idle"         no dictation in flight
 *   "starting"     click sent and not yet answered, or the first-use model
 *                  setup dialog is open in the main window
 *   "recording"    engine is capturing (main mic would now finish+transcribe)
 *   "transcribing" buffer submitted, waiting on recognition
 *   "error"        last attempt failed (engine error, no surface mounted to
 *                  answer, or the request never produced a snapshot)
 *
 * Phase wins over a stale error string (the hook's error auto-dismisses on
 * its own timer and can still be set while a fresh recording runs). An
 * in-flight snapshot `starting` (first-use setup dialog open in the main
 * window) wins over both error channels: a repeat click's local safety
 * timer must never paint a legitimately still-downloading setup as failed.
 * The pet buttons carry this value as `data-voice-state`; the painter's
 * highlight work hooks the same enum.
 */
export interface PetVoiceSnapshot {
	phase: "idle" | "recording" | "transcribing";
	error: string | null;
	starting: boolean;
}

export type PetVoiceState = "idle" | "starting" | "recording" | "transcribing" | "error";

export function petVoiceState(
	snapshot: PetVoiceSnapshot | null,
	pendingStart: boolean,
	localError: boolean,
): PetVoiceState {
	if (snapshot && snapshot.phase !== "idle") return snapshot.phase;
	if (snapshot?.starting) return "starting";
	if (snapshot?.error || localError) return "error";
	if (pendingStart) return "starting";
	return "idle";
}
