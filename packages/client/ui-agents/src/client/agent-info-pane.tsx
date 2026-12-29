/**
 * Agent info pane — the session's own tab.
 *
 * Opened by the chat island: the one place that answers "who is this agent
 * and what is it running with". Identity head, the current model (shown as the
 * `provider/id` reference, never a bare id), the model's real thinking ladder,
 * and the session metadata that used to sit in the composer as chips.
 *
 * Writes are limited to the two controls the pane owns (model, thinking
 * level); everything else is a readout or an entrance to a surface that
 * already exists.
 */

import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { ModelBrandIcon } from "@musepi/client-core/src/components/model-brand-icon";
import { useAgentIdentity } from "@musepi/client-core/src/lib/agent-identity";
import { agentSignalsFromSnapshot } from "@musepi/client-core/src/lib/agent-signals";
import { fmtCost } from "@musepi/client-core/src/lib/format";
import { pathBaseName } from "@musepi/client-core/src/lib/project-label";
import type { GuiSessionState } from "@musepi/client-core/src/lib/session-store";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { ModelSelector } from "@musepi/client-ui-composer/src/composer/ModelSelector";
import { orchestratorBadgeLabel } from "@musepi/client-ui-composer/src/composer/ModelThinkingCapsule";
import { useModeToggles } from "@musepi/client-ui-composer/src/composer/use-mode-toggles";
import { Icon, type IconName, Reveal, ScrollFloatingHeader } from "@musepi/client-ui-primitives";
import { clampLadderValue, ThinkingLadderSlider as LadderSlider, thinkingLabel } from "@musepi/client-ui-settings-form";
import type { ContextUsageProjection } from "@musepi/pi-wire";
import type { ReactNode } from "react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

interface ThinkingInfo {
	ceiling?: string | null;
	efforts?: string[];
	level?: string | null;
	auto?: boolean;
	resolved?: string | null;
	model?: { id: string; name?: string; provider?: string } | null;
}

interface AgentInfoPaneProps {
	rpc: RpcClient;
	sessionId: string;
	cwd?: string | null;
	title?: string | null;
	/** Live session snapshot — the pane reads the orb state, the pending
	 *  approvals and the plan/goal flags from it, all of which the chat head
	 *  already subscribes to. */
	snap?: GuiSessionState | null;
	onOpenSurface?(id: string): void;
	onOpenSettings?(section?: string): void;
	/** Open the memory dialog for this session's agent. */
	onOpenMemory?(origin?: HTMLElement | null): void;
	onAddProvider?(): void;
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Two-phase open: `true` on the frame AFTER the first painted one.
 *
 * Opening the island changes the panel's width and mounts this tab in the
 * same click. The shell — identity head, the model card's `provider/id`
 * readout, the session rows — is what the click is asking for, so it renders
 * on that frame; everything that derives from a session read mounts once the
 * frame is on screen. Double `requestAnimationFrame` because a single one
 * still runs before the frame it scheduled is painted.
 */
function useAfterFirstPaint(): boolean {
	const [ready, setReady] = useState(false);
	useEffect(() => {
		if (ready) return;
		let inner = 0;
		const outer = requestAnimationFrame(() => {
			inner = requestAnimationFrame(() => setReady(true));
		});
		return () => {
			cancelAnimationFrame(outer);
			cancelAnimationFrame(inner);
		};
	}, [ready]);
	return ready;
}

/** Compact token count ("128K", "1.2M") for the usage row. */
function formatTokens(n: number | null | undefined): string | null {
	if (n == null || !Number.isFinite(n) || n < 0) return null;
	if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
	if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
	return String(Math.round(n));
}

/** A readout row: label, value, optional leading icon. */
function InfoRow({
	icon,
	label,
	value,
	title,
}: {
	icon: IconName;
	label: string;
	value: ReactNode;
	title?: string;
}): ReactNode {
	return (
		<div className="gui-agent-info-row" title={title}>
			<Icon name={icon} className="gui-agent-info-row-icon" />
			<span className="gui-agent-info-row-label">{label}</span>
			<span className="gui-agent-info-row-value">{value}</span>
		</div>
	);
}

export function AgentInfoPane({
	rpc,
	sessionId,
	cwd = null,
	title = null,
	snap = null,
	onOpenSurface,
	onOpenSettings,
	onOpenMemory,
	onAddProvider,
}: AgentInfoPaneProps): ReactNode {
	const [info, setInfo] = useState<ThinkingInfo | null>(null);
	const [infoError, setInfoError] = useState<string | null>(null);
	const [failed, setFailed] = useState<string | null>(null);
	const [retrying, setRetrying] = useState(false);
	const aliveRef = useRef(true);
	useEffect(() => {
		aliveRef.current = true;
		return () => {
			aliveRef.current = false;
		};
	}, []);

	// Context usage/cost is the host-computed `contextUsage` projection — the
	// same whole value the composer ring and the Context tab read, pushed per
	// committed event. The pane never polls.
	const usage = snap?.projections?.get("contextUsage") as ContextUsageProjection | undefined;
	const modes = useModeToggles(rpc, sessionId);
	const orchestratorArmed = Boolean(modes.state.prewalk.enabled);
	const orchestratorTarget = modes.state.prewalk.target?.name || modes.state.prewalk.target?.id || null;
	const orchestratorPhase = modes.state.prewalk.phase;
	const orchestratorReadOnly = modes.state.prewalk.readOnlyLocked;
	const orchestratorLabel = orchestratorBadgeLabel(orchestratorPhase, orchestratorReadOnly);

	/** Read the thinking ladder. The returned message is the thinking failure
	 *  so a write followed by a failed re-read can say so — the pane must never
	 *  look merely "slow" after a hard failure. */
	const refresh = useCallback(async (): Promise<string | null> => {
		try {
			const thinking = await rpc.request<ThinkingInfo>("session.thinkingInfo", { sessionId });
			if (!aliveRef.current) return null;
			setInfo(thinking ?? null);
			setInfoError(null);
			return null;
		} catch (error) {
			if (!aliveRef.current) return null;
			const failure = errorText(error);
			setInfoError(failure);
			return failure;
		}
	}, [rpc, sessionId]);

	useEffect(() => {
		setInfo(null);
		setInfoError(null);
		void refresh();
	}, [refresh]);

	const retry = useCallback((): void => {
		setFailed(null);
		setRetrying(true);
		void refresh().finally(() => {
			if (aliveRef.current) setRetrying(false);
		});
	}, [refresh]);

	const efforts = useMemo(() => info?.efforts ?? [], [info]);
	const ceiling = info?.ceiling ?? null;
	const configured = info?.auto === true ? "auto" : clampLadderValue(efforts, ceiling, info?.level ?? null);
	const stateModel = snap?.state?.model;
	const stateModelRef = stateModel?.id
		? `${stateModel.provider ? `${stateModel.provider}/` : ""}${stateModel.id}`
		: null;
	const modelRef = info?.model
		? `${info.model.provider ? `${info.model.provider}/` : ""}${info.model.id}`
		: (usage?.model ?? stateModelRef ?? null);
	const modelName = info?.model?.name ?? info?.model?.id ?? stateModel?.name ?? stateModel?.id ?? null;
	// The model catalogue is the one heavy subtree here: the inline list builds
	// a row per model (a real catalog is hundreds) and it used to be mounted
	// behind the folded disclosure from the first frame, so the click that
	// opened the tab paid for all of it. Measured on a 260-model catalog:
	// ~316ms for the commit that mounted the rows, against ~50ms for the whole
	// rest of the pane at any catalog size. It now mounts on the first open and
	// stays mounted afterwards, so the search query, the scroll position and
	// the loaded list survive a fold.
	const [catalogueOpened, setCatalogueOpened] = useState(false);
	// The thinking ladder waits for the tab's first painted frame; the identity
	// shell renders immediately. See useAfterFirstPaint.
	const heavyReady = useAfterFirstPaint();
	// The model card's collapsed readout: the model reference with the level it
	// is running at. Expanding the card is the only way into the picker.
	const [modelOpen, setModelOpen] = useState(false);
	const modelCardRef = useRef<HTMLButtonElement | null>(null);
	const modelListId = useId();
	const collapseModel = useCallback((): void => {
		setModelOpen(false);
		// The disclosure's trigger is the keyboard's next stop, not the list
		// that is folding away.
		modelCardRef.current?.focus();
	}, []);

	const notify = useCallback((message: string): void => {
		setFailed(message);
		window.dispatchEvent(new CustomEvent("musepi-gui-toast", { detail: message }));
	}, []);

	/** A switch that landed still has to re-read the daemon's re-clamped level
	 *  and window; if that read fails the content is stale and the user is told
	 *  instead of being left with a quiet readout. */
	const afterSwitch = useCallback((): void => {
		void refresh().then(error => {
			if (error && aliveRef.current) notify(t("general.agentInfoRefreshFailed", { detail: error }));
		});
	}, [refresh, notify]);

	// Model-switch refusals are reported HERE (the pane can show the message
	// beside the list); the selector rolls its own highlight back.
	const onSwitchError = useCallback(
		(error: unknown): void => {
			if (aliveRef.current) notify(t("general.agentInfoModelSwitchFailed", { detail: errorText(error) }));
		},
		[notify],
	);

	// Level writes are SERIAL: the daemon clamps per model, so two overlapping
	// writes could settle in the order the network answered rather than the
	// order the user moved the knob.
	const thinkingChain = useRef<Promise<void>>(Promise.resolve());
	const thinkingSeq = useRef(0);
	const infoRef = useRef<ThinkingInfo | null>(info);
	infoRef.current = info;
	const setThinking = useCallback(
		(level: string | null): void => {
			const seq = thinkingSeq.current + 1;
			thinkingSeq.current = seq;
			const previous = infoRef.current;
			setFailed(null);
			// Optimistic: the knob and the readout move now; a refusal rolls the
			// whole thinking block back to the daemon's last answer.
			setInfo(current => (current ? { ...current, auto: level === "auto", level } : current));
			thinkingChain.current = thinkingChain.current.then(async () => {
				try {
					await rpc.request("session.setThinkingLevel", { sessionId, thinkingLevel: level });
					const error = await refresh();
					if (error && aliveRef.current && seq === thinkingSeq.current)
						notify(t("general.agentInfoRefreshFailed", { detail: error }));
				} catch (error) {
					// Only the newest write may roll the readout back — an older
					// refusal arriving late must not undo a newer choice.
					if (aliveRef.current && seq === thinkingSeq.current) setInfo(previous);
					if (aliveRef.current) notify(t("general.agentInfoThinkingFailed", { detail: errorText(error) }));
				}
			});
		},
		[rpc, sessionId, refresh],
	);

	const pendingApprovals = snap?.approvals.length ?? 0;
	// One identity contract with the chat island: role, name, lane, live
	// state and the avatar animation all come from the same hook.
	const signals = useMemo(() => agentSignalsFromSnapshot(snap, { now: Date.now() }), [snap]);
	const identity = useAgentIdentity(rpc, sessionId, snap, undefined, signals);
	const { role, displayName, roleLabel, status, orb } = identity;
	const sessionTitle = title?.trim() || t("general.sessionInfoUntitled");

	const contextWindow = usage?.contextWindow ?? null;
	const tokens = usage?.tokens ?? null;
	const percent =
		usage?.percent ?? (tokens != null && contextWindow ? Math.round((tokens / contextWindow) * 100) : null);
	const mode = snap?.state?.planMode
		? t("general.planMode")
		: snap?.state?.goalMode?.enabled
			? t("general.goalMode")
			: t("general.defaultMode");

	return (
		<div className="gui-agent-info">
			{/* Identity head: the agent's avatar, name, lane and live state, stacked
			 * and pinned to the scroller's top so the sections below scroll beneath
			 * it. The chat island carries the same facts in a compact two-line
			 * strip; this is the full reading, with the session title. */}
			<ScrollFloatingHeader>
				<header className="gui-agent-info-head" data-agent-role={role.id}>
					<AgentAvatar state={orb} size={64} seed={sessionId} signals={signals} />
					<div className="gui-agent-info-identity">
						<span className="gui-agent-info-name">{displayName}</span>
						{roleLabel !== displayName ? <span className="gui-agent-role-tag">{roleLabel}</span> : null}
						<span className="gui-agent-info-status" data-state={status.key}>
							{status.label}
						</span>
						<span className="gui-agent-info-title">{sessionTitle}</span>
					</div>
				</header>
			</ScrollFloatingHeader>

			{infoError && (
				<p className="gui-agent-info-note gui-agent-info-error">
					<span role="alert">{t("general.agentInfoUnavailable")}</span>
					<button type="button" className="gui-agent-info-link" onClick={retry} disabled={retrying}>
						<Icon name="refresh" className="gui-agent-info-row-icon" />
						<span>{t("general.retry")}</span>
					</button>
				</p>
			)}

			<section className="gui-agent-info-section">
				<button
					type="button"
					ref={modelCardRef}
					className="gui-agent-model-card"
					aria-expanded={modelOpen}
					aria-controls={modelListId}
					onClick={() => {
						if (modelOpen) {
							collapseModel();
							return;
						}
						setCatalogueOpened(true);
						setModelOpen(true);
					}}
					onKeyDown={event => {
						// Focus can be back on the card while the list is open
						// (shift-Tab); Escape still folds the disclosure and keeps
						// the turn's own Escape for the composer.
						if (event.key === "Escape" && modelOpen) {
							event.preventDefault();
							collapseModel();
						}
					}}
					title={modelRef ?? undefined}
				>
					<span className="gui-agent-model-card-main">
						{modelRef ? (
							<ModelBrandIcon
								provider={info?.model?.provider ?? modelRef.split("/")[0] ?? ""}
								modelId={info?.model?.id ?? modelRef.split("/").pop() ?? ""}
								size={16}
							/>
						) : (
							<Icon name="ai-agent" className="gui-agent-info-row-icon" />
						)}
						<span className="gui-agent-model-card-name">
							{modelName ??
								modelRef ??
								(info === null && !infoError ? t("sessionInfo.loading") : t("sessionInfo.unavailable"))}
						</span>
						{orchestratorArmed && (
							<span
								className="gui-model-capsule-orchestrator"
								title={
									orchestratorTarget ? `编排模式已开启 → 执行模型 ${orchestratorTarget}` : "编排模式已开启"
								}
							>
								<Icon name="git-branch" className="h-3 w-3" />
								<span>{orchestratorLabel}</span>
							</span>
						)}
						<span className="gui-agent-model-card-level" title={t("general.agentInfoThinking")}>
							{info
								? thinkingLabel(configured)
								: infoError
									? t("sessionInfo.unavailable")
									: t("sessionInfo.loading")}
						</span>
						<Icon name="arrow-down-s" className="gui-agent-model-card-caret" />
					</span>
					<span className="gui-agent-model-card-ref" title={modelRef ?? undefined}>
						{modelRef ?? (info === null && !infoError ? t("sessionInfo.loading") : t("sessionInfo.unavailable"))}
					</span>
				</button>
				<Reveal open={modelOpen}>
					{/* Mounted on first open, then kept: a disclosure that is
					 * never opened must not build the catalog, and one that
					 * was opened keeps its query, scroll and loaded list. */}
					<div id={modelListId}>
						{catalogueOpened ? (
							<ModelSelector
								inline
								active={modelOpen}
								rpc={rpc}
								sessionId={sessionId}
								currentModelId={modelRef}
								orchestrator={{
									armed: orchestratorArmed,
									targetLabel: orchestratorTarget,
									phase: orchestratorPhase,
									readOnlyLocked: orchestratorReadOnly,
									onToggle: next => modes.setPrewalk(next),
								}}
								onSelect={() => afterSwitch()}
								onSwitchError={onSwitchError}
								onAddProvider={onAddProvider}
								onDismiss={collapseModel}
							/>
						) : null}
					</div>
				</Reveal>
			</section>

			<section className="gui-agent-info-section">
				{info === null || !heavyReady ? (
					<>
						<div className="gui-agent-info-section-head">
							<span>{t("general.agentInfoThinking")}</span>
						</div>
						<p className="gui-agent-info-note">
							{infoError ? t("sessionInfo.unavailable") : t("sessionInfo.loading")}
						</p>
					</>
				) : (
					<LadderSlider
						efforts={efforts}
						value={configured}
						resolved={info.resolved ?? null}
						ceiling={ceiling}
						onCommit={setThinking}
					/>
				)}
			</section>

			<section className="gui-agent-info-section">
				<div className="gui-agent-info-section-head">
					<span>{t("general.agentInfoSession")}</span>
				</div>
				{cwd ? (
					<InfoRow icon="folder" label={t("general.agentInfoWorkspace")} value={pathBaseName(cwd)} title={cwd} />
				) : null}
				<InfoRow
					icon="donut-chart"
					label={t("general.agentInfoUsage")}
					value={
						tokens != null
							? `${formatTokens(tokens) ?? "0"}${
									contextWindow ? ` / ${formatTokens(contextWindow)}` : ""
								}${percent != null ? ` · ${Math.round(percent)}%` : ""}`
							: t("sessionInfo.unavailable")
					}
				/>
				{usage?.usage && typeof usage.usage.cost === "number" ? (
					<InfoRow icon="bar-chart-2" label={t("general.agentInfoCost")} value={fmtCost(usage.usage.cost)} />
				) : null}
				{pendingApprovals > 0 ? (
					<button
						type="button"
						className="gui-agent-info-row gui-agent-info-row--action"
						onClick={() => window.dispatchEvent(new CustomEvent("musepi-gui-focus-approvals"))}
					>
						<Icon name="alert" className="gui-agent-info-row-icon" />
						<span className="gui-agent-info-row-label">{t("general.agentInfoApprovals")}</span>
						<span className="gui-agent-info-row-value">{pendingApprovals}</span>
					</button>
				) : null}
				<InfoRow icon="fingerprint" label={t("general.agentInfoSessionId")} value={sessionId} title={sessionId} />
				<InfoRow icon="settings-3" label={t("general.agentInfoMode")} value={mode} />
			</section>

			<section className="gui-agent-info-section">
				<div className="gui-agent-info-section-head">
					<span>{t("general.agentInfoOpen")}</span>
				</div>
				<div className="gui-agent-info-links">
					{(
						[
							["agents", "ai-agent", t("general.agents")],
							["context", "donut-chart", t("general.agentInfoContext")],
							["jobs", "task", t("general.agentInfoJobs")],
						] as const
					).map(([surface, icon, label]) => (
						<button
							key={surface}
							type="button"
							className="gui-agent-info-link"
							onClick={() => onOpenSurface?.(surface)}
						>
							<Icon name={icon} className="gui-agent-info-row-icon" />
							<span>{label}</span>
						</button>
					))}
					<button
						type="button"
						className="gui-agent-info-link"
						onClick={event => {
							// The dialog, not the settings page: "what do you remember" is a
							// question about this agent, and sending someone to a settings
							// section to read it puts the answer two navigations away.
							//
							// A window event rather than another prop threaded through three
							// components: `ChatView` owns the dialog, and this pane sits under
							// `ContextPanel`, which has no way to reach it. The codebase already
							// crosses panels this way (the toast, the quote appender).
							// The row element rides along so the dialog morphs out of it.
							if (onOpenMemory) onOpenMemory(event.currentTarget);
							else
								window.dispatchEvent(
									new CustomEvent("musepi-gui-open-memory", { detail: { origin: event.currentTarget } }),
								);
						}}
					>
						<Icon name="brain" className="gui-agent-info-row-icon" />
						<span>{t("general.agentInfoMemory")}</span>
					</button>
				</div>
			</section>

			{failed ? (
				<p className="gui-agent-info-note gui-agent-info-error" role="alert">
					{failed}
				</p>
			) : null}
		</div>
	);
}
