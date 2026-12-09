import type { AgentSnapshot, SessionEntry } from "@musepi/pi-wire";
import { OctagonX, RotateCcw, SendHorizontal, X } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "../../i18n/index.js";
import type { SessionClient } from "../../lib/client";
import { fmtCost, fmtDuration, fmtTokens } from "../../lib/format";
import { isTopModal, useModalFocus } from "../../lib/modal-focus";
import { decideTranscriptPoll } from "../../lib/transcript-poll";
import { usePeerSelector } from "../../lib/use-peer";
import { SessionErrorDock } from "../transcript/session-error-dock";
import type { TranscriptProps } from "../transcript/Transcript";
import { Transcript } from "../transcript/Transcript";
import { agentStatusKey } from "./status";

const EMPTY_TOOLS: TranscriptProps["activeTools"] = new Map();
const POLL_MS = 1200;

export function AgentDrawer(props: {
	agent: AgentSnapshot;
	client: SessionClient;
	/** View-link peers: hide kill/revive/chat (the host rejects them anyway). */
	readOnly?: boolean;
	/** Forwarded to tool renderers so nested task cards can drill further. */
	host?: TranscriptProps["host"];
	onClose(): void;
}): ReactNode {
	const { agent, client, readOnly, host, onClose } = props;
	// Live subagent progress — subscribed here so shell frames don't churn
	// the drawer's transcript while progress ticks.
	const progress = usePeerSelector(client, s => s.progress.get(agent.id));
	const [entries, setEntries] = useState<readonly SessionEntry[]>([]);
	const [fetchError, setFetchError] = useState<string | null>(null);
	const [draft, setDraft] = useState("");
	const drawerRef = useModalFocus<HTMLElement>(true);

	useEffect(() => {
		const onKey = (event: KeyboardEvent): void => {
			const drawer = drawerRef.current;
			if (event.key !== "Escape" || !drawer || !isTopModal(drawer)) return;
			event.preventDefault();
			event.stopPropagation();
			onClose();
		};
		document.addEventListener("keydown", onKey, true);
		return () => document.removeEventListener("keydown", onKey, true);
	}, [onClose, drawerRef]);

	/**
	 * The live poll, hoisted so the session dock's no-reply check can re-read the
	 * transcript on demand. It is the same reader the interval uses, so the check
	 * cannot disagree with what the panel is showing.
	 */
	const pollRef = useRef<(() => Promise<void>) | null>(null);
	const verifyTranscript = useCallback(async (): Promise<void> => {
		await pollRef.current?.();
	}, []);

	// Live transcript: poll the host-side session file while the drawer is
	// open, appending parsed JSONL entries. State resets when the agent
	// changes; the interval and any in-flight reply are dropped on cleanup.
	// A frame-level host error is terminal: stop polling and show it (the
	// host replies with an unchanged cursor, so retrying would loop hot).
	useEffect(() => {
		setEntries([]);
		setFetchError(null);
		if (!agent.hasSessionFile) return;
		let disposed = false;
		let inFlight = false;
		let cursor = 0;
		let carry = "";
		let acc: readonly SessionEntry[] = [];
		let timer: Timer | null = null;
		const stopPolling = () => {
			if (timer !== null) {
				clearInterval(timer);
				timer = null;
			}
		};
		const poll = async (): Promise<void> => {
			if (disposed || inFlight) return;
			inFlight = true;
			try {
				const reply = await client.fetchTranscript(agent.id, cursor);
				if (disposed) return;
				const decision = decideTranscriptPoll(reply, carry);
				switch (decision.action) {
					case "retry":
						return; // timeout/transient → keep polling from the same cursor
					case "stop":
						stopPolling();
						setFetchError(decision.message);
						return;
					case "advance":
						cursor = decision.newSize;
						carry = decision.carry;
						if (decision.fresh.length > 0) {
							acc = [...acc, ...decision.fresh];
							setEntries(acc);
						}
						return;
				}
			} finally {
				inFlight = false;
			}
		};
		// The poll is the only reader of this transcript, so the session dock's
		// no-reply check re-runs it rather than opening a second reader on the same
		// file. Held in a ref because the poll's lifetime is the effect's.
		pollRef.current = poll;
		void poll();
		timer = setInterval(() => {
			void poll();
		}, POLL_MS);
		return () => {
			disposed = true;
			stopPolling();
		};
	}, [agent.id, agent.hasSessionFile, client]);

	const sendChat = () => {
		const text = draft.trim();
		if (!text) return;
		client.sendAgentCmd("chat", agent.id, text);
		setDraft("");
	};

	const p = progress?.progress;
	const model = p?.resolvedModel;
	const ctxPct =
		p?.contextTokens !== undefined && p.contextWindow
			? Math.min(100, (p.contextTokens / p.contextWindow) * 100)
			: null;
	// The drawer must say what this agent was asked to do and where it sits in the
	// fleet: the TUI hub has Task/Current/Lineage sections and the drawer had none, so
	// a subagent's transcript opened with no statement of its assignment.
	const task = p?.description ?? progress?.assignment ?? p?.task ?? agent.activity;
	const current = p?.currentTool
		? `${p.currentTool}${p.currentToolArgs ? ` ${p.currentToolArgs}` : ""}`
		: p?.lastIntent;

	return (
		<aside ref={drawerRef} className="ag-drawer" role="dialog" aria-modal="true" aria-label={agent.displayName}>
			<header className="ag-drawer-head">
				<div className="ag-drawer-title">
					<span className="ag-drawer-name">{agent.displayName}</span>
					<span className={`ag-chip ag-chip--${agent.status}`}>{t(agentStatusKey(agent.status))}</span>
					{p?.awaitingApproval ? (
						<span className="ag-chip ag-chip--waiting">{t("agents.awaitingApproval")}</span>
					) : null}
					{model ? <span className="ag-chip ag-chip--model">{model}</span> : null}
				</div>
				<div className="ag-drawer-actions">
					{agent.status === "running" && !readOnly ? (
						<button
							type="button"
							className="ag-btn ag-btn--danger"
							onClick={() => client.sendAgentCmd("kill", agent.id)}
						>
							<OctagonX size={13} aria-hidden />
							{t("settings.kill")}
						</button>
					) : null}
					{(agent.status === "parked" || agent.status === "aborted") && !readOnly ? (
						<button type="button" className="ag-btn" onClick={() => client.sendAgentCmd("revive", agent.id)}>
							<RotateCcw size={13} aria-hidden />
							{t("settings.revive")}
						</button>
					) : null}
					<button type="button" className="ag-iconbtn" aria-label={t("settings.close")} onClick={onClose}>
						<X size={15} aria-hidden />
					</button>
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
			{task || current || agent.parentId ? (
				<div className="ag-brief">
					{task ? (
						<div className="ag-brief-row">
							<span className="ag-brief-label">{t("agents.task")}</span>
							<span className="ag-brief-value ag-brief-value--wrap" title={task}>
								{task}
							</span>
						</div>
					) : null}
					{current ? (
						<div className="ag-brief-row">
							<span className="ag-brief-label">{t("agents.current")}</span>
							<span className="ag-brief-value ag-brief-value--mono" title={current}>
								{current}
							</span>
						</div>
					) : null}
					{agent.parentId ? (
						<div className="ag-brief-row">
							<span className="ag-brief-label">{t("agents.spawnedBy")}</span>
							<span className="ag-brief-value ag-brief-value--mono">{agent.parentId}</span>
						</div>
					) : null}
				</div>
			) : null}
			<div className="ag-drawer-body">
				{agent.hasSessionFile ? (
					<>
						<Transcript
							compact
							entries={entries}
							stream={null}
							streamDone={false}
							activeTools={EMPTY_TOOLS}
							working={agent.status === "running" && fetchError === null}
							host={host}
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
			{!readOnly && (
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
			)}
		</aside>
	);
}
