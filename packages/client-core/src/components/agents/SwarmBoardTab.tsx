import { motionDisabled } from "@musepi/client-motion/client";
import { SearchField } from "@musepi/client-ui-primitives/client";
import type { AgentSnapshot } from "@musepi/pi-wire";
import { MessageSquare } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t } from "../../i18n/index.js";
import { relTime } from "../../lib/format";
import { agentHandle, extractBoardMentions, type SwarmBoardMessage, tokenizeBoardText } from "./status";

export interface SwarmBoardTabProps {
	messages: readonly SwarmBoardMessage[];
	/** True when messages were synthesized from live agent activity rather than an explicit board feed. */
	isDerived: boolean;
	agents: readonly AgentSnapshot[];
	/** Optional external request to jump to & highlight a specific post sequence number. */
	jumpSeq?: number | null;
	onClearJumpSeq?(): void;
	onSelectAgent?(id: string): void;
}

function postKindLabel(kind: SwarmBoardMessage["kind"]): string | null {
	switch (kind) {
		case "done":
			return t("agents.swarmBoardPostDone");
		case "review":
			return t("agents.swarmBoardPostReview");
		case "alert":
			return t("agents.swarmBoardPostAlert");
		case "handoff":
			return t("agents.swarmBoardPostHandoff");
		default:
			return null;
	}
}

function formatBoardTimestamp(ts: number | string | undefined): string {
	if (ts === undefined) return "";
	if (typeof ts === "string") return ts;
	if (!Number.isFinite(ts) || ts <= 0) return "";
	return relTime(ts);
}

export function SwarmBoardTab(props: SwarmBoardTabProps): ReactNode {
	const { messages, isDerived, agents, jumpSeq, onClearJumpSeq, onSelectAgent } = props;
	const [query, setQuery] = useState("");
	const [memberFilter, setMemberFilter] = useState<string | null>(null);
	const [flashingSeq, setFlashingSeq] = useState<number | null>(null);
	const [pendingScrollSeq, setPendingScrollSeq] = useState<number | null>(null);
	const listRef = useRef<HTMLOListElement | null>(null);
	const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(() => {
		return () => {
			if (flashTimerRef.current !== null) clearTimeout(flashTimerRef.current);
		};
	}, []);

	// Build canonical handle lookup from agents + board authors.
	const agentByHandle = useMemo(() => {
		const map = new Map<string, AgentSnapshot>();
		for (const a of agents) {
			map.set(a.id.toLowerCase(), a);
			map.set(a.displayName.toLowerCase(), a);
			map.set(agentHandle(a).toLowerCase(), a);
		}
		return map;
	}, [agents]);

	const seqSet = useMemo(() => new Set(messages.map(m => m.seq)), [messages]);

	// Unique participants ordered by first appearance with post counts.
	const participants = useMemo(() => {
		const counts = new Map<string, { handle: string; label: string; count: number }>();
		for (const msg of messages) {
			const key = msg.agent.toLowerCase();
			const existing = counts.get(key);
			if (existing) {
				existing.count++;
			} else {
				const matched = agentByHandle.get(key);
				counts.set(key, {
					handle: msg.agent,
					label: msg.agentName ?? matched?.displayName ?? msg.agent,
					count: 1,
				});
			}
		}
		return [...counts.values()];
	}, [messages, agentByHandle]);

	const filtered = useMemo(() => {
		const trimmed = query.trim().toLowerCase();
		const memberKey = memberFilter?.toLowerCase() ?? null;
		return messages.filter(msg => {
			if (memberKey !== null) {
				const authorMatch =
					msg.agent.toLowerCase() === memberKey || (msg.agentName?.toLowerCase() ?? "") === memberKey;
				const mentionMatch = extractBoardMentions(msg.text).some(
					m => m.toLowerCase() === memberKey || m.toLowerCase() === "all",
				);
				if (!authorMatch && !mentionMatch) return false;
			}
			if (trimmed.length > 0) {
				const seqStr = `#${msg.seq}`;
				const hay = `${seqStr} ${msg.agent} ${msg.agentName ?? ""} ${msg.text}`.toLowerCase();
				if (!hay.includes(trimmed)) return false;
			}
			return true;
		});
	}, [messages, query, memberFilter]);

	const triggerScrollAndFlash = useCallback((seq: number) => {
		const list = listRef.current;
		const target = list?.querySelector<HTMLElement>(`[data-board-seq="${seq}"]`) ?? null;
		if (target && typeof target.scrollIntoView === "function") {
			target.scrollIntoView({ behavior: motionDisabled() ? "auto" : "smooth", block: "center" });
		}
		setFlashingSeq(seq);
		if (flashTimerRef.current !== null) clearTimeout(flashTimerRef.current);
		flashTimerRef.current = setTimeout(() => {
			setFlashingSeq(prev => (prev === seq ? null : prev));
			flashTimerRef.current = null;
		}, 1600);
	}, []);

	const jumpToSeq = useCallback(
		(seq: number) => {
			if (!seqSet.has(seq)) return;
			const visibleNow = filtered.some(m => m.seq === seq);
			if (!visibleNow) {
				// Reveal the cited post before scrolling to it.
				setQuery("");
				setMemberFilter(null);
				setPendingScrollSeq(seq);
				return;
			}
			triggerScrollAndFlash(seq);
		},
		[seqSet, filtered, triggerScrollAndFlash],
	);

	// Respond to external jump requests (e.g. clicking the event caption in Graph tab).
	useEffect(() => {
		if (jumpSeq !== undefined && jumpSeq !== null && seqSet.has(jumpSeq)) {
			jumpToSeq(jumpSeq);
			onClearJumpSeq?.();
		}
	}, [jumpSeq, seqSet, jumpToSeq, onClearJumpSeq]);

	// Complete deferred scroll once cleared filters have rendered the target row.
	useEffect(() => {
		if (pendingScrollSeq === null) return;
		if (filtered.some(m => m.seq === pendingScrollSeq)) {
			triggerScrollAndFlash(pendingScrollSeq);
			setPendingScrollSeq(null);
		}
	}, [pendingScrollSeq, filtered, triggerScrollAndFlash]);

	const toggleMember = (handle: string) => {
		setMemberFilter(prev => (prev?.toLowerCase() === handle.toLowerCase() ? null : handle));
	};

	return (
		<div className="ag-board">
			<div className="ag-board-controls">
				<SearchField
					size="compact"
					value={query}
					onChange={setQuery}
					placeholder={t("agents.swarmBoardSearchPlaceholder")}
					className="ag-board-search"
				/>
				{participants.length > 0 ? (
					<div className="ag-board-filters" role="group" aria-label={t("agents.swarmBoardFilterAll")}>
						<button
							type="button"
							className={`ag-filter-pill${memberFilter === null ? " ag-filter-pill--active" : ""}`}
							aria-pressed={memberFilter === null}
							onClick={() => setMemberFilter(null)}
						>
							{t("agents.swarmRosterAll")}
						</button>
						{participants.map(p => {
							const active = memberFilter?.toLowerCase() === p.handle.toLowerCase();
							return (
								<button
									key={p.handle}
									type="button"
									className={`ag-filter-pill${active ? " ag-filter-pill--active" : ""}`}
									aria-pressed={active}
									onClick={() => toggleMember(p.handle)}
								>
									<span>@{p.handle}</span>
									<span className="ag-filter-pill-count">{p.count}</span>
								</button>
							);
						})}
					</div>
				) : null}
				{isDerived && messages.length > 0 ? (
					<div className="ag-board-hint">{t("agents.swarmBoardDerivedHint")}</div>
				) : null}
			</div>

			{messages.length === 0 ? (
				<div className="ag-board-empty">
					<MessageSquare size={18} className="ag-board-empty-icon" aria-hidden />
					<span>{t("agents.swarmBoardEmpty")}</span>
				</div>
			) : filtered.length === 0 ? (
				<div className="ag-board-empty">
					<span>{t("agents.swarmBoardNoMatches")}</span>
					<button
						type="button"
						className="ag-btn"
						onClick={() => {
							setQuery("");
							setMemberFilter(null);
						}}
					>
						{t("agents.swarmBoardClearFilter")}
					</button>
				</div>
			) : (
				<ol ref={listRef} className="ag-board-list">
					{filtered.map(msg => {
						const tokens = tokenizeBoardText(msg.text);
						const kindLabel = postKindLabel(msg.kind);
						const when = formatBoardTimestamp(msg.timestamp);
						const authorAgent = agentByHandle.get(msg.agent.toLowerCase());
						const flashing = flashingSeq === msg.seq;

						return (
							<li
								key={msg.seq}
								data-board-seq={msg.seq}
								className={`ag-board-post${flashing ? " ag-board-post--flash" : ""}`}
							>
								<div className="ag-board-post-head">
									<span className="ag-board-seq">#{msg.seq}</span>
									<button
										type="button"
										className="ag-board-author"
										title={msg.agentName ?? msg.agent}
										onClick={() => {
											if (authorAgent && onSelectAgent) onSelectAgent(authorAgent.id);
											else toggleMember(msg.agent);
										}}
									>
										{msg.agentName ?? msg.agent}
									</button>
									{kindLabel ? (
										<span className={`ag-chip ag-chip--board-${msg.kind}`}>{kindLabel}</span>
									) : null}
									{when ? <span className="ag-board-time">{when}</span> : null}
								</div>
								<div className="ag-board-body">
									{tokens.map((tok, i) => {
										if (tok.kind === "text") {
											return <span key={i}>{tok.value}</span>;
										}
										if (tok.kind === "mention") {
											if (tok.isAll) {
												return (
													<span key={i} className="ag-mention ag-mention--all">
														@{tok.handle}
													</span>
												);
											}
											return (
												<button
													key={i}
													type="button"
													className="ag-mention"
													onClick={() => toggleMember(tok.handle)}
												>
													@{tok.handle}
												</button>
											);
										}
										if (seqSet.has(tok.seq)) {
											return (
												<button
													key={i}
													type="button"
													className="ag-cite"
													aria-label={t("agents.swarmBoardJumpToSeq", { seq: tok.seq })}
													onClick={() => jumpToSeq(tok.seq)}
												>
													{tok.raw}
												</button>
											);
										}
										return <span key={i}>{tok.raw}</span>;
									})}
								</div>
							</li>
						);
					})}
				</ol>
			)}
		</div>
	);
}
