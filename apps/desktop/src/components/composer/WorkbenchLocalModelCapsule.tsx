/**
 * Enumerated model picker for non-native (ACP / Codex / Claude) Workbench
 * runtimes, reusing the exact `local:<engineId>[/<modelId>]` route contract
 * and `useLocalEngineRows` catalog hook used by Bot mode (DS Bot parity).
 *
 * - Empty Workbench (`sessionId === null`): picks `pendingEngine` model before
 *   `session.create` runs, so the first prompt binds `local:<id>/<model>`.
 * - Active Workbench session (`sessionId !== null`): reads `session.getEngine`
 *   + live `session-engine` stream updates; switches via `session.setEngine`
 *   while empty (`!hasMessages`), and stays read-only once messages exist.
 */
import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import {
	localEngineRouteParts,
	openLocalAgentSettings,
	useLocalEngineRows,
} from "@musepi/client-ui-agents/src/client/model-picker";
import { useFloatingMenu } from "@musepi/client-ui-primitives";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SessionEngineResponse, SessionLocalAgentInfo } from "./WorkbenchEngineSwitcher";
import "../../styles/gui-acp-switcher.css";

interface ModelOption {
	id: string;
	label: string;
	route: string;
}

export interface WorkbenchLocalModelCapsuleProps {
	rpc: RpcClient;
	sessionId: string | null;
	/** Optional controlled route (`"native"` or `"local:<id>[/<model>]"`). */
	engine?: string | null;
	/** True once the session has messages — locks model switching read-only. */
	hasMessages?: boolean;
	/** Called when the user selects a route (`local:<id>` or `local:<id>/<model>`). */
	onEngineChange?: (nextRoute: string) => void;
	/** Invoked from the locked popover to start a new session with another runtime/model. */
	onStartNewSession?: (engine?: string) => void;
	/** Optional settings navigation override (tests). */
	onOpenLocalSettings?: () => void;
}

function ChevronSvg(): ReactNode {
	return (
		<svg viewBox="0 0 16 16" className="gui-acp-chev" aria-hidden="true">
			<path
				d="M4.5 6.5 8 10l3.5-3.5"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.6"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}

function CheckSvg(): ReactNode {
	return (
		<svg viewBox="0 0 16 16" className="gui-acp-option-check" aria-hidden="true">
			<path
				d="m3.5 8.5 3 3 6-7"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.8"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}

function LockSvg(): ReactNode {
	return (
		<svg viewBox="0 0 16 16" className="gui-acp-lock" aria-hidden="true">
			<rect x="3.5" y="7" width="9" height="6.5" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
			<path
				d="M5.5 7V5.25a2.5 2.5 0 0 1 5 0V7"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.4"
				strokeLinecap="round"
			/>
		</svg>
	);
}

export function WorkbenchLocalModelCapsule({
	rpc,
	sessionId,
	engine: controlledEngine,
	hasMessages = false,
	onEngineChange,
	onStartNewSession,
	onOpenLocalSettings,
}: WorkbenchLocalModelCapsuleProps): ReactNode {
	const [open, setOpen] = useState(false);
	const [busy, setBusy] = useState(false);
	const [query, setQuery] = useState("");
	const [internalEngine, setInternalEngine] = useState<string>(() => controlledEngine || "native");
	const [localAgent, setLocalAgent] = useState<SessionLocalAgentInfo | null>(null);
	const triggerRef = useRef<HTMLButtonElement | null>(null);

	const activeEngine = controlledEngine !== undefined ? controlledEngine || "native" : internalEngine;
	const parts = useMemo(() => localEngineRouteParts(activeEngine), [activeEngine]);
	const isLocal = parts !== null;
	const isLocked = Boolean(hasMessages);

	const { rows, reload } = useLocalEngineRows(rpc, isLocal);

	const { anchorRef, renderMenu } = useFloatingMenu(open, setOpen, {
		className: "gui-acp-popover",
		flipMode: "overflow",
		material: false,
		scroll: "inner",
	});

	const attachTrigger = (node: HTMLButtonElement | null): void => {
		triggerRef.current = node;
		anchorRef(node);
	};

	useEffect(() => {
		if (!sessionId) return;
		let alive = true;
		void rpc
			.request<SessionEngineResponse>("session.getEngine", { sessionId })
			.then(res => {
				if (!alive || !res || typeof res.engine !== "string") return;
				setInternalEngine(res.engine || "native");
				setLocalAgent(res.localAgent ?? null);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [rpc, sessionId]);

	useEffect(() => {
		if (!sessionId || typeof rpc.addEventListener !== "function") return;
		return rpc.addEventListener(event => {
			const envelope = event as {
				kind?: string;
				payload?: {
					kind?: string;
					sessionId?: string;
					engine?: string;
					localAgent?: SessionLocalAgentInfo | null;
					payload?: {
						sessionId?: string;
						engine?: string;
						localAgent?: SessionLocalAgentInfo | null;
					};
				};
			};
			const inner =
				envelope.kind === "session-engine"
					? envelope.payload
					: envelope.payload?.kind === "session-engine"
						? (envelope.payload.payload ?? envelope.payload)
						: null;
			if (!inner || inner.sessionId !== sessionId) return;
			if (typeof inner.engine === "string") setInternalEngine(inner.engine || "native");
			if ("localAgent" in inner) setLocalAgent(inner.localAgent ?? null);
		});
	}, [rpc, sessionId]);

	useEffect(() => {
		if (!open) setQuery("");
	}, [open]);

	const activeRow = useMemo(() => (parts ? rows.find(row => row.id === parts.engineId) : undefined), [parts, rows]);

	const models = useMemo<ModelOption[]>(() => {
		if (!parts) return [];
		const seen = new Set<string>();
		const out: ModelOption[] = [];
		const push = (id: string, label?: string): void => {
			const trimmed = id.trim();
			if (!trimmed || seen.has(trimmed)) return;
			seen.add(trimmed);
			out.push({
				id: trimmed,
				label: label?.trim() || trimmed,
				route: `local:${parts.engineId}/${trimmed}`,
			});
		};
		for (const item of localAgent?.availableModels ?? []) {
			push(item.id, item.label);
		}
		for (const item of activeRow?.models ?? []) {
			if (typeof item === "string") push(item, item);
			else push(item.id, item.label ?? item.id);
		}
		return out;
	}, [parts, localAgent?.availableModels, activeRow?.models]);

	const filteredModels = useMemo(() => {
		const needle = query.trim().toLowerCase();
		if (!needle) return models;
		return models.filter(m => m.id.toLowerCase().includes(needle) || m.label.toLowerCase().includes(needle));
	}, [models, query]);

	const selectedModelId = parts?.model ?? localAgent?.currentModelId ?? localAgent?.modelId;
	const triggerLabel = useMemo(() => {
		if (!selectedModelId) return t("agents.botEngineCliDefault");
		const found = models.find(m => m.id === selectedModelId);
		return found?.label ?? selectedModelId;
	}, [selectedModelId, models]);

	const handleOpenSettings = useCallback((): void => {
		setOpen(false);
		if (onOpenLocalSettings) onOpenLocalSettings();
		else openLocalAgentSettings();
	}, [onOpenLocalSettings]);

	const selectModel = useCallback(
		async (nextRoute: string): Promise<void> => {
			if (!parts || busy) return;
			if (isLocked) {
				setOpen(false);
				if (nextRoute !== activeEngine) onStartNewSession?.(nextRoute);
				return;
			}
			if (nextRoute === activeEngine) {
				setOpen(false);
				return;
			}
			if (!sessionId) {
				setInternalEngine(nextRoute);
				onEngineChange?.(nextRoute);
				setOpen(false);
				triggerRef.current?.focus();
				return;
			}
			setBusy(true);
			try {
				const res = await rpc.request<SessionEngineResponse>("session.setEngine", {
					sessionId,
					engine: nextRoute,
				});
				const resolved = typeof res?.engine === "string" ? res.engine : nextRoute;
				setInternalEngine(resolved);
				setLocalAgent(res?.localAgent ?? null);
				onEngineChange?.(resolved);
				setOpen(false);
				triggerRef.current?.focus();
			} catch (error) {
				pushActionToast({
					kind: "error",
					message: t("agents.workbenchEngineSwitchFailed"),
					details: error instanceof Error ? error.message : String(error),
				});
			} finally {
				setBusy(false);
			}
		},
		[parts, busy, isLocked, activeEngine, sessionId, rpc, onEngineChange, onStartNewSession],
	);

	if (!parts) return null;
	const defaultRoute = `local:${parts.engineId}`;
	const isDefaultSelected = !parts.model;

	return (
		<div className="gui-acp-switcher" data-workbench-local-model-capsule="" data-locked={isLocked ? "true" : "false"}>
			<button
				ref={attachTrigger}
				type="button"
				className={`gui-acp-trigger${isLocked ? " gui-acp-trigger--locked" : ""}`}
				data-workbench-local-model-trigger=""
				data-engine={activeEngine}
				data-locked={isLocked ? "true" : "false"}
				data-open={open ? "true" : "false"}
				aria-haspopup="listbox"
				aria-expanded={open}
				aria-readonly={isLocked || undefined}
				aria-label={`${t("agents.workbenchEngineModelLabel")}: ${triggerLabel}`}
				title={
					isLocked
						? `${t("agents.workbenchEngineModelLabel")}: ${triggerLabel} — ${t("sessions.runtimeLockedHint")}`
						: `${t("agents.workbenchEngineModelLabel")}: ${triggerLabel}`
				}
				disabled={busy}
				onClick={() => setOpen(prev => !prev)}
			>
				<span className="gui-acp-trigger-label">{triggerLabel}</span>
				{isLocked ? <LockSvg /> : <ChevronSvg />}
			</button>

			{renderMenu(
				<div
					className="gui-picker-body gui-acp-popover-body"
					role="listbox"
					aria-label={t("agents.workbenchEngineModelLabel")}
					data-workbench-local-model-popover=""
					data-locked={isLocked ? "true" : "false"}
				>
					<div className="gui-acp-popover-head">
						<span className="gui-acp-popover-title">
							{t("agents.workbenchEngineModelLabel")}
							{isLocked ? <span className="gui-acp-locked-tag">{t("sessions.runtimeLockedBadge")}</span> : null}
						</span>
						{!isLocked ? (
							<button
								type="button"
								className="gui-acp-popover-refresh"
								data-workbench-local-model-refresh=""
								disabled={busy}
								onClick={() => reload(true)}
							>
								{t("agents.workbenchEngineRefresh")}
							</button>
						) : null}
					</div>

					{isLocked ? (
						<div className="gui-acp-locked-banner" role="note">
							<p className="gui-acp-locked-hint">{t("sessions.runtimeLockedHint")}</p>
							{onStartNewSession ? (
								<button
									type="button"
									className="gui-acp-start-new-btn"
									onClick={() => {
										setOpen(false);
										onStartNewSession();
									}}
								>
									{t("sessions.startNewWithOtherRuntime")} →
								</button>
							) : null}
						</div>
					) : null}

					{models.length > 6 ? (
						<div className="gui-acp-model-search-wrap">
							<input
								type="search"
								className="gui-acp-model-search"
								value={query}
								onChange={e => setQuery(e.target.value)}
								placeholder={t("settings.searchModels")}
								aria-label={t("settings.searchModels")}
							/>
						</div>
					) : null}

					<div className="gui-picker-list gui-acp-popover-list">
						<div className="gui-acp-option-card" data-selected={isDefaultSelected ? "true" : "false"}>
							<button
								type="button"
								role="option"
								aria-selected={isDefaultSelected}
								className="gui-acp-option-btn"
								data-workbench-local-model-option={defaultRoute}
								disabled={busy}
								onClick={() => void selectModel(defaultRoute)}
							>
								<span className="gui-acp-option-body">
									<span className="gui-acp-option-name">{t("agents.botEngineCliDefault")}</span>
									{models.length === 0 ? (
										<span className="gui-acp-option-desc">{t("agents.botEngineDefaultSource")}</span>
									) : null}
								</span>
								{isDefaultSelected ? <CheckSvg /> : null}
							</button>
						</div>

						{filteredModels.map(model => {
							const selected = parts.model === model.id;
							return (
								<div key={model.id} className="gui-acp-option-card" data-selected={selected ? "true" : "false"}>
									<button
										type="button"
										role="option"
										aria-selected={selected}
										className="gui-acp-option-btn"
										data-workbench-local-model-option={model.route}
										disabled={busy}
										onClick={() => void selectModel(model.route)}
									>
										<span className="gui-acp-option-body">
											<span className="gui-acp-option-name">{model.label}</span>
											{model.label !== model.id ? (
												<span className="gui-acp-option-desc">{model.id}</span>
											) : null}
										</span>
										{selected ? <CheckSvg /> : null}
									</button>
								</div>
							);
						})}
					</div>

					<div className="gui-acp-popover-foot">
						<button type="button" className="gui-acp-popover-manage" onClick={handleOpenSettings}>
							<span>{t("agents.workbenchEngineOpenSettings")}</span>
							<span aria-hidden="true">→</span>
						</button>
					</div>
				</div>,
			)}
		</div>
	);
}
