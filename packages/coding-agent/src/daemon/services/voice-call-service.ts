/**
 * VoiceCallService — two-layer live voice call coordinator (Workbench + Bot + Group).
 *
 * Seam:
 * - Namespace: `voiceCall`. Routes: `voiceCall.start`, `voiceCall.status`,
 *   `voiceCall.setMute`, `voiceCall.setSpeakerMute`, `voiceCall.appendTranscript`,
 *   `voiceCall.summarizeSpoken`, `voiceCall.end`, `voiceCall.rate`.
 * - Mode selection:
 *   - `realtime`: attempts to attach the full-duplex `LiveSessionController`
 *     (Talker delegates coding/tool work asynchronously into the underlying
 *     Workbench or Bot `AgentSession`).
 *   - `turn`: universal STT → `AgentSession` → `prepareSpokenReply` → TTS loop
 *     that works with every provider and surface.
 *   - `auto`: tries `realtime` when credentials + native audio are available,
 *     and falls back cleanly to `turn` without failing the call.
 * - Persistence: writes `voice-call-event` (`started` / `ended`) and
 *   `voice-call-summary` as display-only `custom_message` entries into the
 *   session manager so calls survive reload without entering model context.
 * - Broadcast: emits `voiceCall.state`, `voiceCall.transcript`,
 *   `voiceCall.levels`, and `voiceCall.ended` over the daemon event bus.
 */
import type { AssistantMessage } from "@musepi/pi-ai";
import { completeSimple } from "@musepi/pi-ai";
import {
	VOICE_CALL_EVENT_CUSTOM_TYPE,
	VOICE_CALL_SUMMARY_CUSTOM_TYPE,
	type VoiceCallEventDetails,
	type VoiceCallMode,
	type VoiceCallPhase,
	type VoiceCallStartMode,
	type VoiceCallStateSnapshot,
	type VoiceCallSummaryDetails,
	type VoiceCallSurface,
	type VoiceCallTranscriptLine,
} from "@musepi/pi-wire";
import { getModelMatchPreferences, resolveModelRoleValue } from "../../config/model-resolver";
import { buildVoiceCallSummary, prepareSpokenReply, type VoiceTextSummarizer } from "../../voice/call-summary";
import type { DaemonSessionHost } from "../session-host";
import type { DaemonService } from "./types";

const MAX_CALL_LINES = 120;
const REALTIME_FALLBACK_TIMEOUT_MS = 10_000;

export interface RealtimeCallHandle {
	readonly muted: boolean;
	start(): Promise<void>;
	toggleMute(): void;
	stop(): Promise<void>;
}

export interface RealtimeCallCallbacks {
	onPhase(phase: VoiceCallPhase): void;
	onLevels(input: number, output: number): void;
	onTranscript(
		transcript: { role: "user" | "assistant"; text: string; turn: number; final: boolean } | undefined,
	): void;
	onTerminal(error?: Error): void;
}

export interface VoiceCallServiceDeps {
	host: Pick<DaemonSessionHost, "get">;
	broadcast(payload: Record<string, unknown>): void;
	/** Optional override for unit tests; defaults to `LiveSessionController`. */
	createRealtime?: (options: {
		sessionId: string;
		surface: VoiceCallSurface;
		title: string;
		voice?: string;
		callbacks: RealtimeCallCallbacks;
	}) => Promise<RealtimeCallHandle | null>;
	/** Optional override for checking whether realtime credentials exist. */
	canUseRealtime?: (sessionId: string) => Promise<boolean>;
	/** Optional override for spoken/call summarization in tests. */
	createSummarizer?: (sessionId: string) => VoiceTextSummarizer | undefined;
}

interface ActiveCallRecord {
	snapshot: VoiceCallStateSnapshot;
	realtime?: RealtimeCallHandle;
	ended: boolean;
}

function extractAssistantText(message: AssistantMessage): string {
	return message.content
		.filter((block): block is Extract<AssistantMessage["content"][number], { type: "text" }> => block.type === "text")
		.map(block => block.text)
		.join("\n")
		.trim();
}

function formatSurfaceInstructions(surface: VoiceCallSurface, title: string): string | undefined {
	if (surface === "bot") {
		return `You are speaking as the bot "${title}". Keep replies warm and concise in the user's language, and delegate all tools, memory writes, helper subagents, and multi-step work to the backend session.`;
	}
	if (surface === "group") {
		return `You are speaking in the group room "${title}". Keep replies brief and conversational, and delegate any tool use or coordination work to the backend session.`;
	}
	return undefined;
}

function defaultTitle(surface: VoiceCallSurface, provided?: string): string {
	const trimmed = provided?.trim();
	if (trimmed) return trimmed;
	if (surface === "bot") return "Bot";
	if (surface === "group") return "Group";
	return "MusePi";
}

function clampUnit(value: number): number {
	if (!Number.isFinite(value) || value <= 0) return 0;
	return Math.min(1, value);
}

function parseSurface(raw: unknown): VoiceCallSurface {
	return raw === "bot" || raw === "group" ? raw : "workbench";
}

function parseStartMode(raw: unknown): VoiceCallStartMode {
	return raw === "realtime" || raw === "turn" ? raw : "auto";
}

function mapLivePhase(phase: string): VoiceCallPhase {
	switch (phase) {
		case "connecting":
		case "listening":
		case "working":
		case "speaking":
		case "muted":
		case "error":
			return phase;
		default:
			return "listening";
	}
}

export class VoiceCallService implements DaemonService {
	readonly key = "voiceCall";
	readonly routes = {
		"voiceCall.start": "startCall",
		"voiceCall.status": "status",
		"voiceCall.setMute": "setMute",
		"voiceCall.setSpeakerMute": "setSpeakerMute",
		"voiceCall.appendTranscript": "appendTranscript",
		"voiceCall.summarizeSpoken": "summarizeSpoken",
		"voiceCall.end": "endCall",
		"voiceCall.rate": "rate",
	} as const;

	readonly #deps: VoiceCallServiceDeps;
	readonly #calls = new Map<string, ActiveCallRecord>();
	readonly #ratings = new Map<string, "up" | "down" | null>();

	constructor(deps: VoiceCallServiceDeps) {
		this.#deps = deps;
	}

	async startCall(params: unknown): Promise<{ call: VoiceCallStateSnapshot }> {
		const p = (params ?? {}) as {
			sessionId?: unknown;
			mode?: unknown;
			surface?: unknown;
			title?: unknown;
			voice?: unknown;
		};
		const sessionId = typeof p.sessionId === "string" ? p.sessionId.trim() : "";
		if (!sessionId) throw new Error("sessionId required");
		const live = this.#deps.host.get(sessionId);
		if (!live) throw new Error(`Unknown session: ${sessionId}`);

		// Ensure only one active call per session.
		if (this.#calls.has(sessionId)) {
			await this.endCall({ sessionId });
		}

		const requestedMode = parseStartMode(p.mode);
		const surface = parseSurface(p.surface);
		const title = defaultTitle(surface, typeof p.title === "string" ? p.title : undefined);
		const voice = typeof p.voice === "string" && p.voice.trim() ? p.voice.trim() : undefined;
		const callId = crypto.randomUUID();
		const startedAt = Date.now();

		let mode: VoiceCallMode = requestedMode === "realtime" ? "realtime" : "turn";
		let realtime: RealtimeCallHandle | undefined;

		const snapshot: VoiceCallStateSnapshot = {
			callId,
			sessionId,
			mode,
			surface,
			title,
			phase: "connecting",
			muted: false,
			speakerMuted: false,
			startedAt,
			inputLevel: 0,
			outputLevel: 0,
			lines: [],
		};
		// Register active call BEFORE handle.start() so synchronous phase/transcript
		// callbacks emitted during startup are captured instead of dropped.
		const record: ActiveCallRecord = { snapshot, ended: false };
		this.#calls.set(sessionId, record);

		const shouldTryRealtime = requestedMode === "realtime" || requestedMode === "auto";
		if (shouldTryRealtime) {
			const available = await this.#canUseRealtime(sessionId);
			if (available) {
				try {
					const handle = await this.#createRealtimeHandle({
						sessionId,
						callId,
						surface,
						title,
						voice,
					});
					if (handle) {
						let startTimer: ReturnType<typeof setTimeout> | undefined;
						try {
							await Promise.race([
								handle.start(),
								new Promise<never>((_, reject) => {
									startTimer = setTimeout(
										() => reject(new Error("realtime start timed out")),
										REALTIME_FALLBACK_TIMEOUT_MS,
									);
								}),
							]);
							realtime = handle;
							mode = "realtime";
						} catch (error) {
							await handle.stop().catch(() => {});
							if (requestedMode === "realtime") {
								this.#calls.delete(sessionId);
								throw error;
							}
							mode = "turn";
							snapshot.lines = [];
						} finally {
							if (startTimer) clearTimeout(startTimer);
						}
					} else if (requestedMode === "realtime") {
						this.#calls.delete(sessionId);
						throw new Error("realtime voice is unavailable for this session");
					} else {
						mode = "turn";
					}
				} catch (error) {
					if (requestedMode === "realtime") {
						this.#calls.delete(sessionId);
						throw error;
					}
					mode = "turn";
				}
			} else if (requestedMode === "realtime") {
				this.#calls.delete(sessionId);
				throw new Error("realtime voice credentials are not configured");
			} else {
				mode = "turn";
			}
		}

		record.snapshot.mode = mode;
		record.realtime = realtime;
		if (record.snapshot.phase === "connecting") {
			record.snapshot.phase = "listening";
		}

		await this.#appendEventEntry(sessionId, {
			callId,
			event: "started",
			timestamp: startedAt,
			mode,
			surface,
		});
		this.#emitState(record.snapshot);
		return { call: this.#cloneSnapshot(record.snapshot) };
	}

	async status(params: unknown): Promise<{ call: VoiceCallStateSnapshot | null }> {
		const p = (params ?? {}) as { sessionId?: unknown };
		const sessionId = typeof p.sessionId === "string" ? p.sessionId.trim() : "";
		if (!sessionId) throw new Error("sessionId required");
		const record = this.#calls.get(sessionId);
		return { call: record ? this.#cloneSnapshot(record.snapshot) : null };
	}

	async setMute(params: unknown): Promise<{ call: VoiceCallStateSnapshot | null }> {
		const p = (params ?? {}) as { sessionId?: unknown; muted?: unknown };
		const sessionId = typeof p.sessionId === "string" ? p.sessionId.trim() : "";
		if (!sessionId) throw new Error("sessionId required");
		const record = this.#calls.get(sessionId);
		if (!record || record.ended) return { call: null };
		const muted = Boolean(p.muted);
		record.snapshot.muted = muted;
		if (record.realtime && record.realtime.muted !== muted) {
			record.realtime.toggleMute();
		}
		record.snapshot.phase = muted ? "muted" : "listening";
		this.#emitState(record.snapshot);
		return { call: this.#cloneSnapshot(record.snapshot) };
	}

	async setSpeakerMute(params: unknown): Promise<{ call: VoiceCallStateSnapshot | null }> {
		const p = (params ?? {}) as { sessionId?: unknown; speakerMuted?: unknown };
		const sessionId = typeof p.sessionId === "string" ? p.sessionId.trim() : "";
		if (!sessionId) throw new Error("sessionId required");
		const record = this.#calls.get(sessionId);
		if (!record || record.ended) return { call: null };
		record.snapshot.speakerMuted = Boolean(p.speakerMuted);
		this.#emitState(record.snapshot);
		return { call: this.#cloneSnapshot(record.snapshot) };
	}

	async appendTranscript(params: unknown): Promise<{ ok: boolean }> {
		const p = (params ?? {}) as {
			sessionId?: unknown;
			callId?: unknown;
			role?: unknown;
			text?: unknown;
			final?: unknown;
			delegated?: unknown;
			phase?: unknown;
			lineId?: unknown;
		};
		const sessionId = typeof p.sessionId === "string" ? p.sessionId.trim() : "";
		const callId = typeof p.callId === "string" ? p.callId.trim() : "";
		const text = typeof p.text === "string" ? p.text.trim() : "";
		if (!sessionId || !callId) throw new Error("sessionId and callId required");
		const record = this.#calls.get(sessionId);
		if (!record || record.ended || record.snapshot.callId !== callId) return { ok: false };

		if (
			p.phase === "connecting" ||
			p.phase === "listening" ||
			p.phase === "thinking" ||
			p.phase === "working" ||
			p.phase === "speaking" ||
			p.phase === "muted"
		) {
			record.snapshot.phase = record.snapshot.muted && p.phase === "listening" ? "muted" : p.phase;
			this.#emitState(record.snapshot);
		}

		if (!text) return { ok: true };
		const role: "user" | "assistant" = p.role === "assistant" ? "assistant" : "user";
		const lineId = typeof p.lineId === "string" && p.lineId.trim() ? p.lineId.trim() : `${role}:${Date.now()}`;
		const line: VoiceCallTranscriptLine = {
			id: lineId,
			role,
			text,
			timestamp: Date.now(),
			final: p.final !== false,
			...(p.delegated ? { delegated: true } : {}),
		};
		this.#upsertLine(record, line);
		return { ok: true };
	}

	async summarizeSpoken(params: unknown): Promise<{ spokenText: string; summarized: boolean }> {
		const p = (params ?? {}) as { sessionId?: unknown; text?: unknown };
		const sessionId = typeof p.sessionId === "string" ? p.sessionId.trim() : "";
		const text = typeof p.text === "string" ? p.text : "";
		if (!sessionId) throw new Error("sessionId required");
		if (!text.trim()) return { spokenText: "", summarized: false };
		const summarizer = this.#getSummarizer(sessionId);
		return prepareSpokenReply(text, summarizer);
	}

	async endCall(params: unknown): Promise<{ summary: VoiceCallSummaryDetails | null }> {
		const p = (params ?? {}) as { sessionId?: unknown; callId?: unknown };
		const sessionId = typeof p.sessionId === "string" ? p.sessionId.trim() : "";
		if (!sessionId) throw new Error("sessionId required");
		const record = this.#calls.get(sessionId);
		if (!record) return { summary: null };
		if (typeof p.callId === "string" && p.callId && record.snapshot.callId !== p.callId) {
			return { summary: null };
		}
		if (record.ended) return { summary: null };
		record.ended = true;
		record.snapshot.phase = "ended";
		this.#calls.delete(sessionId);

		const realtime = record.realtime;
		record.realtime = undefined;
		if (realtime) {
			await realtime.stop().catch(() => {});
		}

		const endedAt = Date.now();
		const durationSeconds = Math.max(0, Math.floor((endedAt - record.snapshot.startedAt) / 1000));
		const summarizer = this.#getSummarizer(sessionId);
		const draft = await buildVoiceCallSummary(record.snapshot.lines, summarizer, record.snapshot.title);

		const summary: VoiceCallSummaryDetails = {
			callId: record.snapshot.callId,
			startedAt: record.snapshot.startedAt,
			endedAt,
			durationSeconds,
			mode: record.snapshot.mode,
			surface: record.snapshot.surface,
			title: draft.title,
			bullets: draft.bullets,
			transcript: [...record.snapshot.lines],
		};

		await this.#appendEventEntry(sessionId, {
			callId: record.snapshot.callId,
			event: "ended",
			timestamp: endedAt,
			durationSeconds,
			mode: record.snapshot.mode,
			surface: record.snapshot.surface,
		});
		await this.#appendSummaryEntry(sessionId, summary);

		this.#deps.broadcast({
			type: "voiceCall.ended",
			sessionId,
			callId: record.snapshot.callId,
			summary,
		});
		return { summary };
	}

	async rate(params: unknown): Promise<{ ok: boolean }> {
		const p = (params ?? {}) as { sessionId?: unknown; callId?: unknown; rating?: unknown };
		const sessionId = typeof p.sessionId === "string" ? p.sessionId.trim() : "";
		const callId = typeof p.callId === "string" ? p.callId.trim() : "";
		if (!sessionId || !callId) throw new Error("sessionId and callId required");
		const rating = p.rating === "up" || p.rating === "down" ? p.rating : null;
		this.#ratings.set(`${sessionId}:${callId}`, rating);
		return { ok: true };
	}

	async #canUseRealtime(sessionId: string): Promise<boolean> {
		if (this.#deps.canUseRealtime) return this.#deps.canUseRealtime(sessionId);
		const live = this.#deps.host.get(sessionId);
		if (!live) return false;
		try {
			const auth = live.agentSession.modelRegistry.authStorage;
			if (!auth || typeof auth.hasAuth !== "function") return false;
			return auth.hasAuth("openai-codex");
		} catch {
			return false;
		}
	}

	async #createRealtimeHandle(input: {
		sessionId: string;
		callId: string;
		surface: VoiceCallSurface;
		title: string;
		voice?: string;
	}): Promise<RealtimeCallHandle | null> {
		const callbacks: RealtimeCallCallbacks = {
			onPhase: phase => {
				const record = this.#calls.get(input.sessionId);
				if (!record || record.ended || record.snapshot.callId !== input.callId) return;
				record.snapshot.phase = mapLivePhase(phase);
				this.#emitState(record.snapshot);
			},
			onLevels: (inputLevel, outputLevel) => {
				const record = this.#calls.get(input.sessionId);
				if (!record || record.ended || record.snapshot.callId !== input.callId) return;
				record.snapshot.inputLevel = clampUnit(inputLevel);
				record.snapshot.outputLevel = clampUnit(outputLevel);
				this.#deps.broadcast({
					type: "voiceCall.levels",
					sessionId: input.sessionId,
					callId: input.callId,
					inputLevel: record.snapshot.inputLevel,
					outputLevel: record.snapshot.outputLevel,
				});
			},
			onTranscript: transcript => {
				if (!transcript) return;
				const record = this.#calls.get(input.sessionId);
				if (!record || record.ended || record.snapshot.callId !== input.callId) return;
				this.#upsertLine(record, {
					id: `${transcript.role}:${transcript.turn}`,
					role: transcript.role,
					text: transcript.text,
					timestamp: Date.now(),
					final: transcript.final,
				});
			},
			onTerminal: error => {
				const record = this.#calls.get(input.sessionId);
				if (!record || record.ended || record.snapshot.callId !== input.callId) return;
				if (error) {
					record.snapshot.phase = "error";
					record.snapshot.error = error.message;
					this.#emitState(record.snapshot);
				}
				void this.endCall({ sessionId: input.sessionId, callId: input.callId });
			},
		};

		if (this.#deps.createRealtime) {
			return this.#deps.createRealtime({
				sessionId: input.sessionId,
				surface: input.surface,
				title: input.title,
				voice: input.voice,
				callbacks,
			});
		}

		const live = this.#deps.host.get(input.sessionId);
		if (!live) return null;
		const { LiveSessionController } = await import("../../live/controller");
		return new LiveSessionController({
			session: live.agentSession,
			callbacks,
			extractAssistantText,
			voice: input.voice,
			surfaceInstructions: formatSurfaceInstructions(input.surface, input.title),
		});
	}

	#getSummarizer(sessionId: string): VoiceTextSummarizer | undefined {
		if (this.#deps.createSummarizer) return this.#deps.createSummarizer(sessionId);
		const live = this.#deps.host.get(sessionId);
		if (!live) return undefined;
		const session = live.agentSession;
		return async (systemPrompt, userPrompt, signal) => {
			try {
				const model = resolveModelRoleValue("@tiny", session.modelRegistry.getAvailable(), {
					settings: session.settings,
					matchPreferences: getModelMatchPreferences(session.settings),
				}).model;
				if (!model) return null;
				const apiKey = await session.modelRegistry.getApiKey(model, sessionId);
				if (!apiKey) return null;
				const metadata = session.agent.metadataForProvider(model.provider);
				const response = await completeSimple(
					model,
					{
						systemPrompt: [systemPrompt],
						messages: [{ role: "user", content: userPrompt, timestamp: Date.now() }],
					},
					{
						apiKey: session.modelRegistry.resolver(model, sessionId),
						maxTokens: 512,
						disableReasoning: true,
						metadata,
						signal,
					},
				);
				if (response.stopReason === "error") return null;
				return extractAssistantText(response);
			} catch {
				return null;
			}
		};
	}

	#upsertLine(record: ActiveCallRecord, line: VoiceCallTranscriptLine): void {
		const lines = record.snapshot.lines;
		const index = lines.findIndex(item => item.id === line.id);
		if (index >= 0) {
			lines[index] = line;
		} else {
			lines.push(line);
			if (lines.length > MAX_CALL_LINES) lines.splice(0, lines.length - MAX_CALL_LINES);
		}
		this.#deps.broadcast({
			type: "voiceCall.transcript",
			sessionId: record.snapshot.sessionId,
			callId: record.snapshot.callId,
			line,
		});
	}

	#emitState(snapshot: VoiceCallStateSnapshot): void {
		this.#deps.broadcast({
			type: "voiceCall.state",
			call: this.#cloneSnapshot(snapshot),
		});
	}

	#cloneSnapshot(snapshot: VoiceCallStateSnapshot): VoiceCallStateSnapshot {
		return {
			...snapshot,
			lines: snapshot.lines.map(line => ({ ...line })),
		};
	}

	async #appendEventEntry(sessionId: string, details: VoiceCallEventDetails): Promise<void> {
		const content = details.event === "started" ? "Started voice chat" : "Stopped voice chat";
		await this.#appendDisplayCustomMessage(sessionId, VOICE_CALL_EVENT_CUSTOM_TYPE, content, details);
	}

	async #appendSummaryEntry(sessionId: string, summary: VoiceCallSummaryDetails): Promise<void> {
		await this.#appendDisplayCustomMessage(sessionId, VOICE_CALL_SUMMARY_CUSTOM_TYPE, summary.title, summary);
	}

	async #appendDisplayCustomMessage(
		sessionId: string,
		customType: string,
		content: string,
		details: unknown,
	): Promise<void> {
		const live = this.#deps.host.get(sessionId);
		const session = live?.agentSession;
		if (!session) return;
		if (typeof session.sendCustomMessage === "function") {
			try {
				await session.sendCustomMessage({ customType, content, display: true, details }, { triggerTurn: false });
				return;
			} catch {
				// Fall back to direct session-manager persistence when session is closing.
			}
		}
		const manager = session.sessionManager;
		if (!manager || typeof manager.appendCustomMessageEntry !== "function") return;
		manager.appendCustomMessageEntry(customType, content, true, details);
	}
}
