/**
 * SessionInspectionService — read-only live-session state the GUI renders
 * outside the transcript.
 *
 * Seam:
 * - Input: `session.contextUsage` and `session.thinkingInfo`, plus the live
 *   session the caller names.
 * - Output: the context-window ring (usage, window stats, snapcompact savings,
 *   category breakdown, compaction threshold) and the thinking controls
 *   (ceiling, level, resolved auto level, the model's effort ladder).
 * - Lifecycle: stateless; every value is read from the agent session at call
 *   time, so there is nothing to invalidate.
 */

import { effectiveReserveTokens } from "@musepi/pi-agent-core/compaction";
import { getSupportedEfforts } from "@musepi/pi-catalog/model-thinking";
import { type ContextUsageProjection, deriveWindowStats, type SessionEntry, type WindowStats } from "@musepi/pi-wire";
import { resolveProviderModelReference } from "../../config/model-resolver";
import { cacheHitRate } from "../../modes/utils/cache-hit";
import { projectCompactionThreshold } from "../../session/compaction-threshold-view";
import { contextUsageProjectionDefinition } from "../../session/session-projections";
import { deriveHistoryModelAndThinking } from "../jsonl-snapshot";
import type { DaemonSessionHost } from "../session-host";
import { estimateSnapcompactSavings } from "../session-host";
import type { DaemonService } from "./types";

function hasWindowStats(value: unknown): value is WindowStats {
	if (!value || typeof value !== "object") return false;
	const stats = value as Record<string, unknown>;
	return (
		typeof stats.turns === "number" &&
		typeof stats.steps === "number" &&
		typeof stats.llmMs === "number" &&
		typeof stats.toolMs === "number" &&
		typeof stats.ttftMs === "number" &&
		typeof stats.ttftSteps === "number" &&
		typeof stats.decodeMs === "number" &&
		typeof stats.decodeTokens === "number"
	);
}

export class SessionInspectionService implements DaemonService {
	readonly key = "session-inspection";
	readonly routes = {
		"session.contextUsage": "contextUsage",
		"session.thinkingInfo": "thinkingInfo",
	} as const;

	constructor(
		private readonly host: Pick<DaemonSessionHost, "get" | "snapshot" | "projectionsSnapshot"> &
			Partial<Pick<DaemonSessionHost, "ensureRegistry" | "settings">>,
	) {}

	async contextUsage(params: unknown): Promise<unknown> {
		// Live context-window usage (TUI status-line parity): the
		// stats tracker's estimate feeds the composer's usage ring.
		// The snapcompact field carries the TUI /context savings
		// estimate when the experimental settings are enabled.
		const p = (params ?? {}) as { sessionId: string };
		const live = this.host.get(p.sessionId);
		if (!live) {
			// Pure-read fallback (opencode parity): a history session nobody has
			// activated yet still answers from its persisted projection — the
			// ring and stats pills render from this value without activation.
			const projection = this.host.projectionsSnapshot(p.sessionId)?.values?.contextUsage as
				| ContextUsageProjection
				| undefined;
			if (projection) {
				if (hasWindowStats(projection.windowStats)) return projection;
				// Older/partial projection without `windowStats`: backfill from the
				// persisted entry window without activating the session.
				try {
					const snap = await this.host.snapshot(p.sessionId, { tailEntries: 200 });
					const entries = Array.isArray(snap?.entries) ? (snap.entries as readonly SessionEntry[]) : [];
					return { ...projection, windowStats: deriveWindowStats(entries) };
				} catch {
					return projection;
				}
			}
			// Cold open before projections are seeded (race with session.resume,
			// >TAIL_ENTRIES tail read, or CLI JSONL history): read the persisted
			// snapshot window pure-read and fold without activating.
			try {
				const snap = await this.host.snapshot(p.sessionId, { tailEntries: 200 });
				const seeded = this.host.projectionsSnapshot(p.sessionId)?.values?.contextUsage as
					| ContextUsageProjection
					| undefined;
				const entries = Array.isArray(snap?.entries) ? (snap.entries as readonly SessionEntry[]) : [];
				if (seeded) {
					return hasWindowStats(seeded.windowStats)
						? seeded
						: { ...seeded, windowStats: deriveWindowStats(entries) };
				}
				if (entries.length === 0) return null;
				const folded = contextUsageProjectionDefinition.view(
					contextUsageProjectionDefinition.init({ entries }),
				) as ContextUsageProjection;
				const snapModel = (snap?.state as { model?: { contextWindow?: unknown } } | undefined)?.model;
				const snapContextWindow =
					typeof snapModel?.contextWindow === "number" && snapModel.contextWindow > 0
						? snapModel.contextWindow
						: 0;
				if (folded.contextWindow === 0 && snapContextWindow > 0) {
					return {
						...folded,
						contextWindow: snapContextWindow,
						percent: (folded.tokens / snapContextWindow) * 100,
					};
				}
				return folded;
			} catch {
				return null;
			}
		}
		const stats = live.agentSession.getSessionStats();
		const usage = stats.contextUsage ?? null;
		if (!usage) return usage;
		// Visible-window timing fold for the composer stats row
		// (性能与用量 activity pill). The fold answers "what is in
		// the log now"; token figures stay on the durable projection
		// above, so paging/compaction never moves them.
		const windowStats = deriveWindowStats(live.agentSession.sessionManager.getEntries());
		const snapcompact = estimateSnapcompactSavings(live.agentSession);
		// Full category breakdown (TUI /context panel parity) for the
		// GUI's native /context dialog — the ring only needs the
		// aggregate, but the breakdown is already computed server-side.
		const breakdown = live.agentSession.getContextBreakdown({ contextWindow: usage.contextWindow }) ?? undefined;
		const m = live.agentSession.model;
		// Provider-qualified reference ("provider/id"): the model selector
		// highlights by exact row, so a bare id would match the FIRST
		// same-id model (opencode-go vs b-ai deepseek-v4-flash-vision-exp)
		// and the check would light the wrong provider's row.
		const modelRef = m ? (m.provider ? `${m.provider}/${m.id}` : m.id) : undefined;
		// Autocompact buffer + free tokens (TUI /context panel parity):
		// the buffer is the reserve the compaction strategy keeps below
		// the threshold; free is what's left after used + buffer.
		const cw = usage.contextWindow;
		const used = breakdown?.usedTokens ?? usage.tokens;
		let autoCompactBufferTokens = 0;
		let freeTokens = 0;
		// Effective compaction threshold in force (issue #42): the GUI
		// renders it as a percentage of the window so one setting keeps
		// working across models with different context lengths. The
		// per-model `compaction.modelThresholds` entry is applied here —
		// the popover must describe the policy this session actually
		// runs, not the global setting behind an override.
		let thresholdTokens: number | null = null;
		let thresholdPercent: number | null = null;
		let thresholdMode: "auto" | "percent" | "fixed" | null = null;
		let thresholdScope: "global" | "model" | null = null;
		let thresholdValuePercent: number | null = null;
		let thresholdModelKey: string | null = null;
		if (cw > 0) {
			const comp = live.agentSession.settings.getGroup("compaction");
			const projection = projectCompactionThreshold(comp, cw, live.agentSession.model);
			if (projection) {
				thresholdTokens = projection.thresholdTokens;
				thresholdPercent = projection.thresholdPercent;
				thresholdMode = projection.thresholdMode;
				thresholdScope = projection.thresholdScope;
				thresholdValuePercent = projection.thresholdValuePercent;
				thresholdModelKey = projection.thresholdModelKey;
				autoCompactBufferTokens = Math.max(0, cw - projection.thresholdTokens);
			} else if (comp?.enabled) {
				autoCompactBufferTokens = effectiveReserveTokens(cw, comp);
			}
			autoCompactBufferTokens = Math.min(autoCompactBufferTokens, Math.max(0, cw - used));
			freeTokens = Math.max(0, cw - used - autoCompactBufferTokens);
		}
		// Session token/cost summary + prompt-cache hit rate (issue #8,
		// TUI `cache_hit` segment parity). The GUI has no other source
		// for either: the context ring is window-percentage only, and
		// settings → agent stats is easy to miss. Hit rate is computed
		// here with the TUI's own helper so the two cannot disagree.
		const tokenStats = live.agentSession.sessionManager?.getUsageStatistics?.() ?? null;
		const hitRate = cacheHitRate(tokenStats);
		const tokenSummary =
			tokenStats || hitRate !== null
				? {
						input: tokenStats?.input ?? 0,
						output: tokenStats?.output ?? 0,
						cacheRead: tokenStats?.cacheRead ?? 0,
						cacheWrite: tokenStats?.cacheWrite ?? 0,
						totalTokens: tokenStats?.totalTokens ?? 0,
						cost: tokenStats?.cost ?? 0,
						cacheHitRate: hitRate,
						// Spend of off-transcript calls (compaction per method, recaps)
						// folded into `cost`; the panel breaks it out so compaction is
						// not hidden inside the session total.
						...(tokenStats?.offTranscriptCost && Object.keys(tokenStats.offTranscriptCost).length > 0
							? { offTranscriptCost: tokenStats.offTranscriptCost }
							: {}),
					}
				: null;
		return snapcompact ||
			breakdown ||
			modelRef ||
			autoCompactBufferTokens > 0 ||
			tokenSummary ||
			thresholdMode !== null
			? {
					...usage,
					...(modelRef ? { model: modelRef } : {}),
					...(snapcompact ? { snapcompact } : {}),
					...(breakdown ? { breakdown } : {}),
					...(tokenSummary ? { usage: tokenSummary } : {}),
					...(thresholdMode !== null
						? {
								thresholdTokens,
								thresholdPercent,
								thresholdMode,
								thresholdScope,
								thresholdValuePercent,
								thresholdModelKey,
							}
						: {}),
					autoCompactBufferTokens,
					freeTokens,
					windowStats,
				}
			: { ...usage, windowStats };
	}

	async thinkingInfo(params: unknown): Promise<unknown> {
		// Per-model thinking ceiling (TUI parity: some models cap the
		// effort ladder). Powers the GUI selector's disabled levels.
		const p = (params ?? {}) as { sessionId: string };
		const live = this.host.get(p.sessionId);
		if (!live) {
			// Pure-read fallback: answer from the persisted snapshot state
			// (level/model/efforts ladder) instead of forcing an activation
			// just to read the thinking controls. Ceiling/resolved are
			// live-only signals and stay undefined until activation.
			const snap = await this.host.snapshot(p.sessionId, { tailEntries: 200 });
			const header = (snap.header ?? {}) as { model?: string; thinkingLevel?: string };
			const state = (snap.state ?? {}) as {
				model?: { id?: string; provider?: string; name?: string; api?: string };
				thinkingLevel?: string;
			};
			const entries = Array.isArray(snap.entries) ? (snap.entries as unknown as Record<string, unknown>[]) : [];
			const derived = deriveHistoryModelAndThinking(entries, header);
			const rawHeaderModel = typeof header.model === "string" && header.model.trim() ? header.model.trim() : null;
			const rawStateModel = state.model?.id
				? `${state.model.provider ? `${state.model.provider}/` : ""}${state.model.id}`
				: null;
			const rawDerivedModel = derived.model?.id
				? `${derived.model.provider ? `${derived.model.provider}/` : ""}${derived.model.id}`
				: null;
			const rawModelRef = rawHeaderModel ?? rawStateModel ?? rawDerivedModel;
			const slashIdx = rawModelRef ? rawModelRef.indexOf("/") : -1;
			const parsedProvider = rawModelRef && slashIdx > 0 ? rawModelRef.slice(0, slashIdx) : undefined;
			const parsedId = rawModelRef ? (slashIdx > 0 ? rawModelRef.slice(slashIdx + 1) : rawModelRef) : undefined;

			const available = (await this.host.ensureRegistry?.())?.getAvailable() ?? [];
			const catalogModel = parsedId
				? parsedProvider
					? resolveProviderModelReference(parsedProvider, parsedId, available)
					: available.find(m => m.id === parsedId)
				: undefined;

			const resolvedModel = catalogModel
				? { id: catalogModel.id, name: catalogModel.name ?? catalogModel.id, provider: catalogModel.provider }
				: parsedId
					? {
							id: parsedId,
							name:
								state.model?.id === parsedId && state.model?.provider === parsedProvider && state.model?.name
									? state.model.name
									: parsedId,
							provider: parsedProvider,
						}
					: null;

			let efforts: string[] = [];
			if (catalogModel) {
				try {
					efforts = getSupportedEfforts(catalogModel as never).map(e => String(e));
				} catch {
					efforts = [];
				}
			} else if (state.model?.id) {
				try {
					efforts = getSupportedEfforts(state.model as never).map(e => String(e));
				} catch {
					efforts = [];
				}
			}

			let resolvedLevel: string | undefined;
			const rawHeaderThinking =
				typeof header.thinkingLevel === "string" && header.thinkingLevel.trim()
					? header.thinkingLevel.trim()
					: null;
			const rawStateThinking =
				typeof state.thinkingLevel === "string" && state.thinkingLevel.trim() ? state.thinkingLevel.trim() : null;
			let foundTranscriptThinking = false;
			let transcriptThinking: string | undefined;
			for (let i = entries.length - 1; i >= 0; i--) {
				const entry = entries[i];
				if (entry?.type === "thinking_level_change") {
					foundTranscriptThinking = true;
					const configured = typeof entry.configured === "string" ? entry.configured.trim() : "";
					const concrete = typeof entry.thinkingLevel === "string" ? entry.thinkingLevel.trim() : "";
					const raw = configured || concrete;
					transcriptThinking = raw && raw !== "off" ? raw : undefined;
					break;
				}
			}

			if (rawHeaderThinking !== null) {
				resolvedLevel = rawHeaderThinking === "off" ? undefined : rawHeaderThinking;
			} else if (rawStateThinking !== null) {
				resolvedLevel = rawStateThinking === "off" ? undefined : rawStateThinking;
			} else if (foundTranscriptThinking) {
				resolvedLevel = transcriptThinking;
			} else if (efforts.length > 0) {
				const candidate =
					catalogModel?.thinking?.defaultLevel ??
					(this.host.settings?.()?.get as ((k: string) => unknown) | undefined)?.("defaultThinkingLevel");
				if (typeof candidate === "string" && (candidate === "auto" || efforts.includes(candidate))) {
					resolvedLevel = candidate;
				}
			}

			return {
				ceiling: undefined,
				level: resolvedLevel,
				auto: resolvedLevel === "auto",
				resolved: undefined,
				efforts,
				model: resolvedModel,
			};
		}
		// AgentSession exposes the live controls on its model bus. The
		// current model rides along so the settings card can label the
		// live session's model without a separate snapshot round-trip.
		const model = live.agentSession.model;
		return {
			ceiling: live.agentSession.thinkingLevelCeiling,
			level: live.agentSession.thinkingLevel,
			auto: live.agentSession.isAutoThinking,
			// The level auto RESOLVED to for the current turn (undefined
			// until the daemon classifies; TUI status-line parity — the
			// GUI chip shows "auto" pending, then the concrete effort).
			resolved: live.agentSession.autoResolvedThinkingLevel(),
			// The current model's exact effort ladder (TUI parity: the
			// selector offers off/auto + getSupportedEfforts(model), not
			// a fixed seven-rung ladder).
			efforts: model ? getSupportedEfforts(model as never).map(e => String(e)) : [],
			model: model ? { id: model.id, name: model.name, provider: model.provider } : null,
		};
	}
}
