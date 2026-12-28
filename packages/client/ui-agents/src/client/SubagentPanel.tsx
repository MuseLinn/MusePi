import type { RpcClient } from "@musepi/client-core";
import { SessionErrorDock } from "@musepi/client-core";
import { agentStatusKey } from "@musepi/client-core/src/components/agents/status";
import { Transcript, type TranscriptProps } from "@musepi/client-core/src/components/transcript/Transcript";
import { t } from "@musepi/client-core/src/i18n/index.js";
import {
	agentTranscriptEntries,
	isAgentTranscriptSeeded,
	retainAgentTranscript,
	seedAgentTranscript,
	subscribeAgentTranscripts,
} from "@musepi/client-core/src/lib/agent-transcripts";
import { fmtCost, fmtDuration, fmtTokens } from "@musepi/client-core/src/lib/format";
import { decideTranscriptPoll } from "@musepi/client-core/src/lib/transcript-poll";
import { useFocusTrap } from "@musepi/client-core/src/lib/use-focus-trap";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import type { AgentSnapshot, SessionEntry } from "@musepi/pi-wire";
import { ExternalLink, OctagonX, RotateCcw, SendHorizontal, X } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

const EMPTY_TOOLS: TranscriptProps["activeTools"] = new Map();
/** A stable empty list: useSyncExternalStore compares by reference, and a fresh
 *  array per call would re-render forever. */
const EMPTY_ENTRIES: readonly SessionEntry[] = [];
/** A just-spawned subagent may have no file yet; retry a few times, then stop.
 *  This is a seed, not a poll — a live agent streams through events alone. */
const SEED_RETRY_MS = 700;
const SEED_MAX_ATTEMPTS = 6;

/** Keep the tail of a model id — the variant suffix is what tells models
 *  apart — instead of letting the chip clip it off. */
function shortenModel(model: string, max = 26): string {
	if (model.length <= max) return model;
	const head = Math.ceil((max - 1) / 2);
	return `${model.slice(0, head)}…${model.slice(-(max - 1 - head))}`;
}

/** RPC mirror of the collab client's TranscriptResult (not exported from
 *  transcript-poll.ts; the shape is the contract both sides share). */
type TranscriptResult = { kind: "rows"; text: string; newSize: number } | { kind: "error"; message: string };

/** Stats strip values, as GuiSessionState carries them per agent. */
export interface SubagentSessionProgress {
	tokens: number;
	cost: number;
	toolCount: number;
	durationMs: number;
	resolvedModel?: string;
	contextTokens?: number;
	contextWindow?: number;
}

/**
 * Live subagent conversation: header actions, stats strip, incremental
 * transcript, error dock and the chat form. This is the content both hosts
 * render — the docked drawer (SubagentPanel) and the agent panel tab — so they
 * can never disagree about polling or actions.
 *
 * RPC-backed: the daemon's agents.transcript incremental read mirrors the
 * collab host's fetch-transcript frame, and the same pure polling decision
 * (transcript-poll.ts) drives the cursor. kill/revive/chat go through the
 * existing agents.* RPCs.
 */
export function SubagentSessionView(props: {
	agent: AgentSnapshot;
	progress?: SubagentSessionProgress | null;
	rpc: RpcClient;
	/** Forwarded to tool renderers so nested task cards can drill further. */
	host?: TranscriptProps["host"];
	/** Child session id of this agent — when present, the header shows an
	 *  upgrade action that opens the sub conversation as the main chat
	 *  surface (openchamber mini-chat parity: embedded preview → full view). */
	sessionId?: string | null;
	/** Owning (parent) session: the daemon resolves the transcript from its
	 *  product directory when the agent is no longer in the registry. */
	parentSessionId?: string | null;
	onOpenSession?(id: string): void;
	/** Drawer hosts close first; a tab body has no close affordance. */
	onClose?(): void;
	/** Drives the transcript poll. False keeps the rows already read but
	 *  stops the interval (closed drawer / folded panel). */
	pollEnabled?: boolean;
}): ReactNode {
	const {
		agent,
		progress: p,
		rpc,
		host,
		sessionId,
		parentSessionId,
		onOpenSession,
		onClose,
		pollEnabled = true,
	} = props;
	const [fetchError, setFetchError] = useState<string | null>(null);
	const [draft, setDraft] = useState("");

	/**
	 * The session dock's no-reply check re-reads the transcript on demand. The
	 * rows now stream in through `agent-event`, so there is no reader to hand it
	 * — the check sees whatever has already been projected.
	 */
	const verifyTranscript = useCallback(async (): Promise<void> => {}, []);

	// Live transcript: the daemon forwards the subagent's own conversation
	// frames (`agent-event`) and lib/agent-transcripts projects them, so rows
	// arrive as they are produced instead of on a timer. History is read once
	// through the same RPC the old poll used — it seeds the view so a finished
	// or already-running agent opens with its earlier turns. The read is not a
	// poll: one attempt, retried only if it failed transiently while the view
	// is still open.
	const agentId = agent.id;
	const hasSessionFile = agent.hasSessionFile;
	// Subscribing to the projected rows directly (rather than to a version
	// counter) is what makes a streamed frame re-render: snapshot() hands back
	// the same array reference while nothing changed, so an unrelated agent's
	// frame cannot churn this view.
	const entries = useSyncExternalStore(
		subscribeAgentTranscripts,
		() => agentTranscriptEntries(agentId),
		() => EMPTY_ENTRIES,
	);

	useEffect(() => {
		if (!pollEnabled) return;
		// Retain before the first frame can arrive: an un-retained agent drops
		// its frames, and those are exactly the ones a just-opened view needs.
		return retainAgentTranscript(agentId);
	}, [agentId, pollEnabled]);

	useEffect(() => {
		if (!pollEnabled || !hasSessionFile) return;
		if (isAgentTranscriptSeeded(agentId)) return;
		let disposed = false;
		let cursor = 0;
		let carry = "";
		let acc: SessionEntry[] = [];
		let retry: Timer | null = null;
		let attempts = 0;
		setFetchError(null);

		const read = async (): Promise<void> => {
			if (disposed) return;
			attempts += 1;
			try {
				const res = await rpc.request<{ text: string; newSize: number; error?: string }>("agents.transcript", {
					agentId,
					parentSessionId: parentSessionId ?? undefined,
					fromByte: cursor,
				});
				if (disposed) return;
				const reply: TranscriptResult | null = res
					? typeof res.error === "string" && res.error !== ""
						? { kind: "error", message: res.error }
						: { kind: "rows", text: res.text, newSize: res.newSize }
					: null;
				const decision = decideTranscriptPoll(reply, carry);
				switch (decision.action) {
					case "retry":
						// Transient (file not written yet / a race with the child):
						// a fresh subagent legitimately has nothing on disk. Back off
						// instead of polling flat out.
						if (disposed) return;
						if (attempts < SEED_MAX_ATTEMPTS) retry = setTimeout(() => void read(), SEED_RETRY_MS);
						return;
					case "stop":
						// A terminal refusal (no transcript available) is not a
						// failure: a live agent streams through events alone.
						if (entries.length === 0 && decision.message !== "no transcript available") {
							setFetchError(decision.message);
						}
						return;
					case "advance": {
						cursor = decision.newSize;
						carry = decision.carry;
						if (decision.fresh.length > 0) acc = [...acc, ...decision.fresh];
						// A short read means the file is not done growing yet; keep
						// reading until it returns nothing new.
						if (decision.fresh.length > 0 && attempts < SEED_MAX_ATTEMPTS) {
							retry = setTimeout(() => void read(), 0);
							return;
						}
						seedAgentTranscript(agentId, acc);
						return;
					}
				}
			} catch (error) {
				if (disposed) return;
				setFetchError(error instanceof Error ? error.message : String(error));
			}
		};
		void read();
		return () => {
			disposed = true;
			if (retry !== null) clearTimeout(retry);
		};
		// `entries.length` is read for the empty-guard only; reseeding is gated
		// by isAgentTranscriptSeeded, not by this effect re-running.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [pollEnabled, agentId, hasSessionFile, rpc, parentSessionId]);

	const sendChat = (): void => {
		const text = draft.trim();
		if (!text) return;
		void rpc.request("agents.chat", { agentId, text }).catch(() => {});
		setDraft("");
	};

	const model = p?.resolvedModel;
	const ctxPct =
		p?.contextTokens !== undefined && p.contextWindow
			? Math.min(100, (p.contextTokens / p.contextWindow) * 100)
			: null;

	return (
		<>
			<header className="ag-drawer-head">
				<div className="ag-drawer-title">
					<span className="ag-drawer-name" title={agent.displayName}>
						{agent.displayName}
					</span>
					{agent.agentName ? <span className="ag-chip">{agent.agentName}</span> : null}
					<span className={`ag-chip ag-chip--${agent.status}`}>{t(agentStatusKey(agent.status))}</span>
					{model ? (
						<span className="ag-chip ag-chip--model" title={model}>
							{shortenModel(model)}
						</span>
					) : null}
				</div>
				<div className="ag-drawer-actions">
					{agent.status === "running" && (agent.capabilities?.canKill ?? true) ? (
						<button
							type="button"
							className="ag-btn ag-btn--danger"
							onClick={() => void rpc.request("agents.kill", { agentId }).catch(() => {})}
						>
							<OctagonX size={13} aria-hidden />
							{t("settings.kill")}
						</button>
					) : null}
					{(agent.status === "parked" || agent.status === "aborted") && (agent.capabilities?.canRevive ?? true) ? (
						<button
							type="button"
							className="ag-btn"
							onClick={() => void rpc.request("agents.revive", { agentId }).catch(() => {})}
						>
							<RotateCcw size={13} aria-hidden />
							{t("settings.revive")}
						</button>
					) : null}
					{sessionId && onOpenSession ? (
						<button
							type="button"
							className="ag-iconbtn"
							title={t("general.openSubagentSession")}
							aria-label={t("general.openSubagentSession")}
							onClick={() => {
								onClose?.();
								if (sessionId) onOpenSession(sessionId);
							}}
						>
							<ExternalLink size={14} aria-hidden />
						</button>
					) : null}
					{onClose ? (
						<button type="button" className="ag-iconbtn" aria-label={t("settings.close")} onClick={onClose}>
							<X size={15} aria-hidden />
						</button>
					) : null}
				</div>
			</header>
			{p ? (
				<div className="ag-stats">
					<span className="ag-stat">
						<span className="ag-stat-label">{t("settings.tok")}</span>
						<span className="ag-stat-value">{fmtTokens(p.tokens)}</span>
					</span>
					{ctxPct !== null ? (
						<span
							className="ag-stat"
							title={t("agents.contextWithCount", { count: fmtTokens(p.contextTokens ?? 0) })}
						>
							<span className="ag-stat-label">{t("settings.ctx")}</span>
							<span className="ag-gauge">
								<span
									className={ctxPct > 80 ? "ag-gauge-fill ag-gauge-fill--warn" : "ag-gauge-fill"}
									style={{ width: `${ctxPct}%` }}
								/>
							</span>
						</span>
					) : null}
					<span className="ag-stat">
						<span className="ag-stat-label">{t("settings.cost")}</span>
						<span className="ag-stat-value">{fmtCost(p.cost)}</span>
					</span>
					<span className="ag-stat">
						<span className="ag-stat-label">{t("settings.tools")}</span>
						<span className="ag-stat-value">{p.toolCount}</span>
					</span>
					<span className="ag-stat">
						<span className="ag-stat-value">{fmtDuration(p.durationMs)}</span>
					</span>
				</div>
			) : null}
			<div className="ag-drawer-body">
				{agent.hasSessionFile ? (
					<>
						<Transcript
							compact
							lane="workbench"
							entries={entries}
							stream={null}
							streamDone={false}
							activeTools={EMPTY_TOOLS}
							working={agent.status === "running" && fetchError === null}
							host={host}
							// Same orb the main chat paints: a subagent transcript is a
							// session transcript, and reading it without an avatar made
							// the drawer look like a different, unfinished surface.
							agentGutter={
								localStorage.getItem("musepi-gui-avatars") === "0" ? (
									""
								) : (
									<AgentAvatar
										state={agent.status === "running" ? "working" : "listening"}
										size={32}
										seed={agent.id ?? agentId}
									/>
								)
							}
						/>
						<SessionErrorDock
							entries={entries}
							working={agent.status === "running" && fetchError === null}
							verifyTranscript={verifyTranscript}
						/>
						{fetchError !== null ? (
							<div className="ag-fetch-error" role="alert">
								{t("agents.transcriptUnavailableWithReason", { reason: fetchError })}
							</div>
						) : null}
					</>
				) : (
					<div className="ag-empty">{t("agents.noTranscriptAvailable")}</div>
				)}
			</div>
			{(agent.capabilities?.canChat ?? true) ? (
				<form
					className="ag-chat"
					onSubmit={e => {
						e.preventDefault();
						sendChat();
					}}
				>
					<input
						className="ag-chat-input"
						value={draft}
						placeholder={t("agents.messageWithName", { name: agent.displayName })}
						onChange={e => setDraft(e.target.value)}
					/>
					<button
						type="submit"
						className="ag-iconbtn"
						aria-label={t("settings.send2")}
						disabled={draft.trim().length === 0}
					>
						<SendHorizontal size={15} aria-hidden />
					</button>
				</form>
			) : null}
		</>
	);
}

/**
 * Subagent trajectory detail docked over the agents pane (kimiwork parity: a
 * swarm-card member row opens the subagent's own transcript).
 *
 * Hosts dock this layer and keep it mounted, driving it with `open` (the
 * DialogFrame rule): closing plays the same slide as opening. Because the
 * host clears its selection on close, the last snapshot is retained here so
 * the exiting layer never blanks.
 */
export function SubagentPanel(props: {
	/** null while the host is closed — the previous snapshot is retained. */
	agent: AgentSnapshot | null;
	/** Drives the transcript poll, Esc and the focus trap; position/motion
	 *  live in the host's .gui-agent-dock wrapper. */
	open: boolean;
	rpc: RpcClient;
	progress?: SubagentSessionProgress | null;
	host?: TranscriptProps["host"];
	sessionId?: string | null;
	parentSessionId?: string | null;
	onOpenSession?(id: string): void;
	onClose(): void;
}): ReactNode {
	const { agent, open, rpc, progress: p, host, sessionId, parentSessionId, onOpenSession, onClose } = props;
	// Written during render (not in an effect) so the snapshot is already
	// retained in the commit that clears it.
	const retained = useRef<{ agent: AgentSnapshot; progress: typeof p; sessionId: string | null | undefined } | null>(
		null,
	);
	if (agent !== null) retained.current = { agent, progress: p, sessionId };
	const shownAgent = agent ?? retained.current?.agent ?? null;
	const shownProgress = agent !== null ? p : (retained.current?.progress ?? null);
	const shownSessionId = agent !== null ? sessionId : (retained.current?.sessionId ?? null);

	// Esc closes the layer (modal panel parity with TaskModal) — gated on
	// open, since the layer stays mounted through the exit animation.
	useEffect(() => {
		if (!open) return;
		const onKey = (e: KeyboardEvent): void => {
			if (e.key === "Escape") onClose();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [open, onClose]);

	// Focus trap: Tab stays inside the layer while it is open.
	const trapRef = useFocusTrap<HTMLElement>(open);
	if (shownAgent === null) return null;
	return (
		<aside ref={trapRef} className="ag-drawer" role="dialog" aria-hidden={!open} aria-label={shownAgent.displayName}>
			<SubagentSessionView
				agent={shownAgent}
				progress={shownProgress}
				rpc={rpc}
				host={host}
				sessionId={shownSessionId}
				parentSessionId={parentSessionId}
				onOpenSession={onOpenSession}
				onClose={onClose}
				pollEnabled={open}
			/>
		</aside>
	);
}
