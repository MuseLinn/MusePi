/**
 * Unified two-layer voice call controller for Workbench, Bot, and Group views.
 *
 * - Subscribes to daemon global `voiceCall.*` events via `events.subscribe` +
 *   `rpc.addEventListener` (same channel as `voice-setup.tsx`).
 * - In `realtime` mode: the daemon's `LiveSessionController` owns full-duplex
 *   audio and asynchronous delegation; this hook only renders state/transcript.
 * - In `turn` mode: drives local dictation (`startDictationOpts`), sends final
 *   utterances into the session, summarizes long/code-heavy answers via
 *   `voiceCall.summarizeSpoken`, and speaks the condensed reply via TTS (skipping
 *   playback when `speakerMuted` is enabled).
 */
import type { RpcClient } from "@musepi/client-core/src/lib/rpc";
import { getVoiceInputDevice, speak, startDictationOpts, stopAllTtsAndResume } from "@musepi/client-core/src/lib/voice";
import { isVoiceCallEvent, type VoiceCallStateSnapshot, type VoiceCallSurface } from "@musepi/pi-wire";
import { useCallback, useEffect, useRef, useState } from "react";

export interface UseVoiceCallOptions {
	rpc: RpcClient | null | undefined;
	sessionId: string | null | undefined;
	surfaceRef?: { current: VoiceCallSurface };
	titleRef?: { current: string };
	surface: VoiceCallSurface;
	title: string;
	working: boolean;
	lastAssistantText: string;
	ttsVoice?: string;
	ttsRate?: number;
	onSendUtterance(text: string): void;
	onError?(message: string): void;
	onOpenSettings?(): void;
}

export interface UseVoiceCallResult {
	call: VoiceCallStateSnapshot | null;
	collapsed: boolean;
	toggleCollapse(): void;
	start(): void;
	end(): void;
	toggle(): void;
	toggleMute(): void;
	toggleSpeakerMute(): void;
	rate(callId: string, rating: "up" | "down" | null): void;
	onOpenSettings?: () => void;
}

function upsertSnapshotLine(
	call: VoiceCallStateSnapshot,
	line: VoiceCallStateSnapshot["lines"][number],
): VoiceCallStateSnapshot {
	const index = call.lines.findIndex(item => item.id === line.id);
	const lines =
		index >= 0 ? call.lines.map((item, idx) => (idx === index ? line : item)) : [...call.lines, line].slice(-120);
	return { ...call, lines };
}

export function useVoiceCall({
	rpc,
	sessionId,
	surface,
	title,
	surfaceRef: extSurfaceRef,
	titleRef: extTitleRef,
	working,
	lastAssistantText,
	ttsVoice,
	ttsRate,
	onSendUtterance,
	onError,
	onOpenSettings,
}: UseVoiceCallOptions): UseVoiceCallResult {
	const [call, setCall] = useState<VoiceCallStateSnapshot | null>(null);
	const [collapsed, setCollapsed] = useState(false);

	const surfaceRef = useRef(surface);
	surfaceRef.current = surface;
	const titleRef = useRef(title);
	titleRef.current = title;
	const callRef = useRef<VoiceCallStateSnapshot | null>(null);
	callRef.current = call;
	const onSendRef = useRef(onSendUtterance);
	onSendRef.current = onSendUtterance;
	const onErrorRef = useRef(onError);
	onErrorRef.current = onError;
	const stopDictationRef = useRef<(() => void) | null>(null);
	const stopSpeakRef = useRef<(() => void) | null>(null);
	const prevWorkingRef = useRef(false);
	const lastSpokenRef = useRef<string>("");

	const stopLocalAudio = useCallback((): void => {
		stopDictationRef.current?.();
		stopDictationRef.current = null;
		stopSpeakRef.current?.();
		stopSpeakRef.current = null;
		stopAllTtsAndResume();
	}, []);

	// Subscribe to daemon global voiceCall.* events.
	useEffect(() => {
		if (!rpc || !sessionId) return;
		void rpc.request("events.subscribe", {}).catch(() => {});
		return rpc.addEventListener(event => {
			const payload = event.payload;
			if (!isVoiceCallEvent(payload)) return;
			if (payload.type === "voiceCall.state") {
				if (payload.call.sessionId !== sessionId) return;
				setCall(payload.call);
				return;
			}
			if (payload.sessionId !== sessionId) return;
			if (payload.type === "voiceCall.transcript") {
				setCall(prev => (prev && prev.callId === payload.callId ? upsertSnapshotLine(prev, payload.line) : prev));
				return;
			}
			if (payload.type === "voiceCall.levels") {
				setCall(prev =>
					prev && prev.callId === payload.callId
						? { ...prev, inputLevel: payload.inputLevel, outputLevel: payload.outputLevel }
						: prev,
				);
				return;
			}
			if (payload.type === "voiceCall.ended") {
				setCall(prev => (prev && prev.callId === payload.callId ? null : prev));
				stopLocalAudio();
			}
		});
	}, [rpc, sessionId, stopLocalAudio]);

	// Restore any active call on session switch and end cleanly on unmount/switch.
	useEffect(() => {
		lastSpokenRef.current = "";
		prevWorkingRef.current = false;
		if (!rpc || !sessionId) {
			setCall(null);
			stopLocalAudio();
			return;
		}
		let cancelled = false;
		void rpc
			.request<{ call: VoiceCallStateSnapshot | null }>("voiceCall.status", { sessionId })
			.then(res => {
				if (!cancelled && res?.call) setCall(res.call);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
			const active = callRef.current;
			stopLocalAudio();
			if (active && active.sessionId === sessionId) {
				void rpc.request("voiceCall.end", { sessionId, callId: active.callId }).catch(() => {});
			}
			setCall(null);
		};
	}, [rpc, sessionId, stopLocalAudio]);

	// Turn-mode dictation loop (realtime mode owns its own full-duplex audio).
	const activeCallId = call?.callId ?? null;
	const activeMode = call?.mode ?? null;
	const activeMuted = call?.muted ?? false;
	useEffect(() => {
		if (!rpc || !sessionId || !activeCallId || activeMode !== "turn" || activeMuted) {
			stopDictationRef.current?.();
			stopDictationRef.current = null;
			return;
		}
		let stopped = false;
		const startListener = (): void => {
			if (stopped || !callRef.current || callRef.current.muted) return;
			stopDictationRef.current = startDictationOpts({
				rpc,
				bargeIn: "pause",
				deviceId: getVoiceInputDevice() ?? undefined,
				onFinal: text => {
					const trimmed = text.trim();
					if (/[\p{L}\p{N}]/u.test(trimmed)) {
						void rpc
							.request("voiceCall.appendTranscript", {
								sessionId,
								callId: activeCallId,
								role: "user",
								text: trimmed,
								final: true,
								phase: "working",
							})
							.catch(() => {});
						onSendRef.current(trimmed);
					}
					startListener();
				},
				onEmpty: () => startListener(),
				onError: message => {
					onErrorRef.current?.(message);
				},
				onState: activity => {
					if (activity.phase === "error") onErrorRef.current?.(activity.message);
				},
			});
		};
		startListener();
		return () => {
			stopped = true;
			stopDictationRef.current?.();
			stopDictationRef.current = null;
		};
	}, [rpc, sessionId, activeCallId, activeMode, activeMuted]);

	// Turn-mode spoken summary playback when an assistant turn finishes.
	useEffect(() => {
		const wasWorking = prevWorkingRef.current;
		prevWorkingRef.current = working;
		const active = callRef.current;
		if (!rpc || !sessionId || !active || active.mode !== "turn") return;
		if (!wasWorking || working) return;
		const trimmed = lastAssistantText.trim();
		if (!trimmed || trimmed === lastSpokenRef.current) return;
		lastSpokenRef.current = trimmed;
		const currentCallId = active.callId;
		void rpc
			.request<{ spokenText: string; summarized: boolean }>("voiceCall.summarizeSpoken", {
				sessionId,
				text: trimmed,
			})
			.then(res => {
				const spoken = res?.spokenText?.trim() || trimmed;
				if (!callRef.current || callRef.current.callId !== currentCallId) return;
				const shouldSpeak = !callRef.current.speakerMuted;
				void rpc
					.request("voiceCall.appendTranscript", {
						sessionId,
						callId: currentCallId,
						role: "assistant",
						text: spoken,
						final: true,
						phase: shouldSpeak ? "speaking" : "listening",
					})
					.catch(() => {});
				if (!shouldSpeak) return;
				stopSpeakRef.current?.();
				stopSpeakRef.current = speak(
					spoken,
					rpc,
					{
						voice: ttsVoice,
						rate: ttsRate,
						sessionId,
					},
					activity => {
						if (activity.phase === "done" || activity.phase === "stopped" || activity.phase === "error") {
							stopSpeakRef.current = null;
							if (callRef.current?.callId === currentCallId) {
								void rpc
									.request("voiceCall.appendTranscript", {
										sessionId,
										callId: currentCallId,
										role: "assistant",
										text: "",
										phase: callRef.current.muted ? "muted" : "listening",
									})
									.catch(() => {});
							}
						}
					},
				);
			})
			.catch(() => {});
	}, [working, lastAssistantText, rpc, sessionId, ttsVoice, ttsRate]);

	const start = useCallback((): void => {
		if (!rpc || !sessionId) return;
		setCollapsed(false);
		void rpc
			.request<{ call: VoiceCallStateSnapshot }>("voiceCall.start", {
				sessionId,
				mode: "auto",
				surface: extSurfaceRef?.current ?? surfaceRef.current,
				title: extTitleRef?.current ?? titleRef.current,
			})
			.then(res => {
				if (res?.call) setCall(res.call);
			})
			.catch((err: unknown) => {
				onErrorRef.current?.(err instanceof Error ? err.message : String(err));
			});
	}, [rpc, sessionId, extSurfaceRef, extTitleRef]);

	const end = useCallback((): void => {
		const active = callRef.current;
		stopLocalAudio();
		setCall(null);
		if (!rpc || !sessionId || !active) return;
		void rpc.request("voiceCall.end", { sessionId, callId: active.callId }).catch(() => {});
	}, [rpc, sessionId, stopLocalAudio]);

	const toggle = useCallback((): void => {
		if (callRef.current) end();
		else start();
	}, [end, start]);

	const toggleMute = useCallback((): void => {
		const active = callRef.current;
		if (!rpc || !sessionId || !active) return;
		const next = !active.muted;
		setCall(prev => (prev ? { ...prev, muted: next, phase: next ? "muted" : "listening" } : prev));
		void rpc.request("voiceCall.setMute", { sessionId, muted: next }).catch(() => {});
	}, [rpc, sessionId]);

	const toggleSpeakerMute = useCallback((): void => {
		const active = callRef.current;
		if (!rpc || !sessionId || !active) return;
		const next = !active.speakerMuted;
		if (next) {
			stopSpeakRef.current?.();
			stopSpeakRef.current = null;
			stopAllTtsAndResume();
		}
		setCall(prev => (prev ? { ...prev, speakerMuted: next } : prev));
		void rpc.request("voiceCall.setSpeakerMute", { sessionId, speakerMuted: next }).catch(() => {});
	}, [rpc, sessionId]);

	const rate = useCallback(
		(callId: string, rating: "up" | "down" | null): void => {
			if (!rpc || !sessionId) return;
			void rpc.request("voiceCall.rate", { sessionId, callId, rating }).catch(() => {});
		},
		[rpc, sessionId],
	);

	return {
		call,
		collapsed,
		toggleCollapse: useCallback(() => setCollapsed(prev => !prev), []),
		start,
		end,
		toggle,
		toggleMute,
		toggleSpeakerMute,
		rate,
		onOpenSettings,
	};
}
