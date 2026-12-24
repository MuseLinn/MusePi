/**
 * Shared wire contracts for two-layer live voice calls (Workbench + Bot + Group).
 *
 * A call pairs a conversational surface (`realtime` full-duplex Talker via
 * `LiveSessionController`, or universal `turn` mode using STT + AgentSession +
 * spoken-summary + TTS) with the underlying coding/bot `AgentSession`.
 *
 * Lifecycle markers (`voice-call-event`) and post-call summary cards
 * (`voice-call-summary`) persist as display-only `custom_message` entries so
 * calls survive reloads without polluting the model's prompt history.
 */

export const VOICE_CALL_EVENT_CUSTOM_TYPE = "voice-call-event";
export const VOICE_CALL_SUMMARY_CUSTOM_TYPE = "voice-call-summary";

export type VoiceCallMode = "realtime" | "turn";
export type VoiceCallStartMode = "auto" | VoiceCallMode;
export type VoiceCallSurface = "workbench" | "bot" | "group";

export type VoiceCallPhase =
	| "connecting"
	| "listening"
	| "thinking"
	| "working"
	| "speaking"
	| "muted"
	| "error"
	| "ended";

export interface VoiceCallTranscriptLine {
	id: string;
	role: "user" | "assistant";
	text: string;
	timestamp: number;
	final: boolean;
	/** True when this turn was delegated to the backend coding/bot session. */
	delegated?: boolean;
}

export interface VoiceCallStateSnapshot {
	callId: string;
	sessionId: string;
	mode: VoiceCallMode;
	surface: VoiceCallSurface;
	title: string;
	phase: VoiceCallPhase;
	muted: boolean;
	speakerMuted: boolean;
	startedAt: number;
	inputLevel: number;
	outputLevel: number;
	lines: VoiceCallTranscriptLine[];
	activeDelegationText?: string;
	error?: string;
}

export interface VoiceCallEventDetails {
	callId: string;
	event: "started" | "ended";
	timestamp: number;
	durationSeconds?: number;
	mode: VoiceCallMode;
	surface: VoiceCallSurface;
}

export interface VoiceCallSummaryDetails {
	callId: string;
	startedAt: number;
	endedAt: number;
	durationSeconds: number;
	mode: VoiceCallMode;
	surface: VoiceCallSurface;
	title: string;
	bullets: string[];
	transcript: VoiceCallTranscriptLine[];
	rating?: "up" | "down";
}

export type VoiceCallEventPayload =
	| { type: "voiceCall.state"; call: VoiceCallStateSnapshot }
	| { type: "voiceCall.transcript"; sessionId: string; callId: string; line: VoiceCallTranscriptLine }
	| {
			type: "voiceCall.levels";
			sessionId: string;
			callId: string;
			inputLevel: number;
			outputLevel: number;
	  }
	| { type: "voiceCall.ended"; sessionId: string; callId: string; summary: VoiceCallSummaryDetails };

export function isVoiceCallEvent(value: unknown): value is VoiceCallEventPayload {
	if (typeof value !== "object" || value === null) return false;
	const event = value as Record<string, unknown>;
	return (
		event.type === "voiceCall.state" ||
		event.type === "voiceCall.transcript" ||
		event.type === "voiceCall.levels" ||
		event.type === "voiceCall.ended"
	);
}
