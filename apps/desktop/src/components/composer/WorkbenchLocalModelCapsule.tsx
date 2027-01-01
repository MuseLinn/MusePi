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
import { foldAcpModelFamilies, splitAcpModelVariant } from "@musepi/client-core/src/lib/acp-model-variants";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import {
	inheritLabel,
	localEngineDefaultModelLabel,
	localEngineEffortSelector,
	localEngineRouteParts,
	openLocalAgentSettings,
	useLocalEngineRows,
} from "@musepi/client-ui-agents/src/client/model-picker";
import { useModelLadder } from "@musepi/client-ui-agents/src/client/use-model-ladder";
import { type ThinkingLevel, ThinkingSection } from "@musepi/client-ui-composer/src/composer/ThinkingSelector";
import { useFloatingMenu } from "@musepi/client-ui-primitives";
import { thinkingLabel } from "@musepi/client-ui-settings-form";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AcpCheckSvg, AcpChevronSvg, AcpLockSvg, useSessionEngineState } from "./workbench-engine-shared";
import type { SessionEngineResponse } from "./WorkbenchEngineSwitcher";
import "../../styles/gui-acp-switcher.css";

const WELCOME_THINKING_STORAGE_KEY = "musepi-gui-welcome-thinking";

function readWelcomeThinking(): string | null {
	try {
		const raw = localStorage.getItem(WELCOME_THINKING_STORAGE_KEY)?.trim();
		return raw && raw !== "auto" ? raw : null;
	} catch {
		return null;
	}
}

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
	const [thinkingLevel, setThinkingLevel] = useState<string | null>(() => (sessionId ? null : readWelcomeThinking()));
	const { activeEngine, localAgent, setInternalEngine, setLocalAgent } = useSessionEngineState(
		rpc,
		sessionId,
		controlledEngine,
	);
	const triggerRef = useRef<HTMLButtonElement | null>(null);

	const parts = useMemo(() => localEngineRouteParts(activeEngine), [activeEngine]);
	const isLocal = parts !== null;
	// The runtime engine itself locks once messages exist, but concrete models
	// within the SAME ACP/local runtime stay live-switchable via `session.setModel`
	// (`syncLocalSessionModel` -> `acp-driver.setModel`). Only unsetting back to
	// unspecified CLI default is unavailable after start because ACP `set_model`
	// requires a concrete model id.
	const defaultLocked = Boolean(sessionId && hasMessages);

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
		if (!open) setQuery("");
	}, [open]);

	const effortSelector = useMemo(() => localEngineEffortSelector(activeEngine), [activeEngine]);
	const modelLadder = useModelLadder(isLocal ? rpc : null, effortSelector);

	useEffect(() => {
		if (!isLocal) return;
		if (!sessionId) {
			setThinkingLevel(readWelcomeThinking());
			return;
		}
		let alive = true;
		void rpc
			.request<{ level?: string | null }>("session.thinkingInfo", { sessionId })
			.then(info => {
				if (!alive) return;
				const raw = typeof info?.level === "string" ? info.level.trim() : "";
				setThinkingLevel(raw && raw !== "auto" ? raw : null);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [isLocal, rpc, sessionId, activeEngine]);

	const handleThinkingCommit = useCallback(
		(level: ThinkingLevel | null): void => {
			const next = level && level !== "auto" ? level : null;
			setThinkingLevel(next);
			if (!sessionId) {
				try {
					if (next) localStorage.setItem(WELCOME_THINKING_STORAGE_KEY, next);
					else localStorage.removeItem(WELCOME_THINKING_STORAGE_KEY);
				} catch {
					// storage unavailable
				}
				return;
			}
			void rpc.request("session.setThinkingLevel", { sessionId, thinkingLevel: next }).catch(error => {
				pushActionToast({
					kind: "error",
					message: t("agents.workbenchEngineSwitchFailed"),
					details: error instanceof Error ? error.message : String(error),
				});
			});
		},
		[rpc, sessionId],
	);

	const activeRow = useMemo(() => (parts ? rows.find(row => row.id === parts.engineId) : undefined), [parts, rows]);
	const defaultModelLabel = useMemo(() => {
		const fromRow = localEngineDefaultModelLabel(activeRow);
		if (fromRow) return fromRow;
		return modelLadder?.defaultModel?.label?.trim() || modelLadder?.defaultModel?.id?.trim() || null;
	}, [activeRow, modelLadder?.defaultModel]);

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

	const families = useMemo(() => foldAcpModelFamilies(models), [models]);

	const filteredFamilies = useMemo(() => {
		const needle = query.trim().toLowerCase();
		if (!needle) return families;
		return families.filter(
			family =>
				family.id.toLowerCase().includes(needle) ||
				family.label.toLowerCase().includes(needle) ||
				family.variants.some(
					v => v.modelId.toLowerCase().includes(needle) || v.label.toLowerCase().includes(needle),
				),
		);
	}, [families, query]);

	const selectedModelId = parts?.model ?? localAgent?.currentModelId ?? localAgent?.modelId;
	const activeVariant = useMemo(() => splitAcpModelVariant(selectedModelId, families), [selectedModelId, families]);
	const sliderEfforts = useMemo(() => {
		if (activeVariant?.family.folded) {
			return activeVariant.family.variants.map(v => v.effort);
		}
		return modelLadder?.efforts ?? [];
	}, [activeVariant, modelLadder?.efforts]);
	const sliderValue = useMemo(() => {
		if (activeVariant?.family.folded) return activeVariant.effort;
		if (thinkingLevel && sliderEfforts.includes(thinkingLevel)) return thinkingLevel;
		return null;
	}, [activeVariant, thinkingLevel, sliderEfforts]);
	const sliderCeiling = activeVariant?.family.folded
		? (sliderEfforts[sliderEfforts.length - 1] ?? null)
		: (modelLadder?.ceiling ?? null);
	const showThinkingSlider = sliderEfforts.length > 0;
	const triggerLabel = useMemo(() => {
		const base = !selectedModelId
			? inheritLabel(t("agents.botEngineCliDefault"), defaultModelLabel)
			: activeVariant?.family.folded
				? `${activeVariant.family.label} · ${activeVariant.effort}`
				: (models.find(m => m.id === selectedModelId)?.label ?? selectedModelId);
		if (!activeVariant?.family.folded && showThinkingSlider && sliderValue) {
			const levelText = ["minimal", "low", "medium", "high", "xhigh", "max"].includes(sliderValue)
				? thinkingLabel(sliderValue)
				: sliderValue;
			return `${base} · ${levelText}`;
		}
		return base;
	}, [selectedModelId, defaultModelLabel, activeVariant, models, showThinkingSlider, sliderValue]);

	const handleOpenSettings = useCallback((): void => {
		setOpen(false);
		if (onOpenLocalSettings) onOpenLocalSettings();
		else openLocalAgentSettings();
	}, [onOpenLocalSettings]);

	const selectModel = useCallback(
		async (nextRoute: string, modelId?: string): Promise<void> => {
			if (!parts || busy) return;
			if (!modelId && defaultLocked) {
				setOpen(false);
				onStartNewSession?.(nextRoute);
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
				if (hasMessages && modelId) {
					await rpc.request("session.setModel", {
						sessionId,
						model: { id: modelId, provider: "local" },
					});
					setInternalEngine(nextRoute);
					onEngineChange?.(nextRoute);
				} else {
					const res = await rpc.request<SessionEngineResponse>("session.setEngine", {
						sessionId,
						engine: nextRoute,
					});
					const resolved = typeof res?.engine === "string" ? res.engine : nextRoute;
					setInternalEngine(resolved);
					setLocalAgent(res?.localAgent ?? null);
					onEngineChange?.(resolved);
				}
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
		[
			parts,
			busy,
			defaultLocked,
			hasMessages,
			activeEngine,
			sessionId,
			rpc,
			onEngineChange,
			onStartNewSession,
			setInternalEngine,
			setLocalAgent,
		],
	);

	const handleModeSelect = useCallback(
		async (modeId: string): Promise<void> => {
			if (!sessionId || !localAgent || busy || modeId === localAgent.currentModeId) return;
			setBusy(true);
			try {
				await rpc.request("session.setMode", { sessionId, modeId });
				setLocalAgent({ ...localAgent, currentModeId: modeId });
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
		[busy, localAgent, rpc, sessionId, setLocalAgent],
	);

	if (!parts) return null;
	const defaultRoute = `local:${parts.engineId}`;
	const isDefaultSelected = !selectedModelId;
	const availableModes = localAgent?.availableModes ?? [];
	const showModeSelector = Boolean(sessionId && availableModes.length > 1);

	return (
		<div className="gui-acp-switcher" data-workbench-local-model-capsule="" data-locked="false">
			<button
				ref={attachTrigger}
				type="button"
				className="gui-acp-trigger"
				data-workbench-local-model-trigger=""
				data-engine={activeEngine}
				data-locked="false"
				data-open={open ? "true" : "false"}
				aria-haspopup="listbox"
				aria-expanded={open}
				aria-label={`${t("agents.workbenchEngineModelLabel")}: ${triggerLabel}`}
				title={`${t("agents.workbenchEngineModelLabel")}: ${triggerLabel}`}
				disabled={busy}
				onClick={() => setOpen(prev => !prev)}
			>
				<span className="gui-acp-trigger-label">{triggerLabel}</span>
				<AcpChevronSvg />
			</button>

			{renderMenu(
				<div
					className="gui-picker-body gui-acp-popover-body"
					role="listbox"
					aria-label={t("agents.workbenchEngineModelLabel")}
					data-workbench-local-model-popover=""
					data-locked="false"
				>
					<div className="gui-acp-popover-head">
						<span className="gui-acp-popover-title">{t("agents.workbenchEngineModelLabel")}</span>
						<button
							type="button"
							className="gui-acp-popover-refresh"
							data-workbench-local-model-refresh=""
							disabled={busy}
							onClick={() => reload(true)}
						>
							{t("agents.workbenchEngineRefresh")}
						</button>
					</div>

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
								disabled={busy || (defaultLocked && !isDefaultSelected)}
								onClick={() => void selectModel(defaultRoute)}
							>
								<span className="gui-acp-option-body">
									<span className="gui-acp-option-name">{t("agents.botEngineCliDefault")}</span>
									{defaultModelLabel ? (
										<span className="gui-acp-option-desc">{defaultModelLabel}</span>
									) : models.length === 0 ? (
										<span className="gui-acp-option-desc">{t("agents.botEngineDefaultSource")}</span>
									) : defaultLocked && !isDefaultSelected ? (
										<span className="gui-acp-option-desc">{t("sessions.runtimeLockedHint")}</span>
									) : null}
								</span>
								{isDefaultSelected ? <AcpCheckSvg /> : defaultLocked ? <AcpLockSvg /> : null}
							</button>
						</div>

						{filteredFamilies.map(family => {
							if (!family.folded) {
								const model = family.variants[0]!;
								const route = `local:${parts.engineId}/${model.modelId}`;
								const selected = selectedModelId === model.modelId;
								return (
									<div
										key={family.id}
										className="gui-acp-option-card"
										data-selected={selected ? "true" : "false"}
									>
										<button
											type="button"
											role="option"
											aria-selected={selected}
											className="gui-acp-option-btn"
											data-workbench-local-model-option={route}
											disabled={busy}
											onClick={() => void selectModel(route, model.modelId)}
										>
											<span className="gui-acp-option-body">
												<span className="gui-acp-option-name">{family.label}</span>
												{family.label !== model.modelId ? (
													<span className="gui-acp-option-desc">{model.modelId}</span>
												) : null}
											</span>
											{selected ? <AcpCheckSvg /> : null}
										</button>
									</div>
								);
							}
							const selectedVariant = family.variants.find(v => v.modelId === selectedModelId);
							const familySelected = Boolean(selectedVariant);
							const primaryVariant = selectedVariant ?? family.variants[0]!;
							const primaryRoute = `local:${parts.engineId}/${primaryVariant.modelId}`;
							return (
								<div
									key={family.id}
									className="gui-acp-option-card"
									data-selected={familySelected ? "true" : "false"}
									data-workbench-local-model-family={family.id}
								>
									<button
										type="button"
										role="option"
										aria-selected={familySelected}
										className="gui-acp-option-btn"
										data-workbench-local-model-option={primaryRoute}
										disabled={busy}
										onClick={() => void selectModel(primaryRoute, primaryVariant.modelId)}
									>
										<span className="gui-acp-option-body">
											<span className="gui-acp-option-name">{family.label}</span>
											{family.label !== family.id ? (
												<span className="gui-acp-option-desc">{family.id}</span>
											) : null}
										</span>
										{familySelected ? <AcpCheckSvg /> : null}
									</button>
									<div className="gui-acp-effort-row" role="group" aria-label={family.label}>
										{family.variants.map(variant => {
											const active = selectedModelId === variant.modelId;
											const route = `local:${parts.engineId}/${variant.modelId}`;
											return (
												<button
													key={variant.modelId}
													type="button"
													className="gui-acp-effort-pill"
													data-active={active ? "true" : "false"}
													data-workbench-local-model-option={route}
													disabled={busy}
													onClick={() => void selectModel(route, variant.modelId)}
												>
													{variant.effort}
												</button>
											);
										})}
									</div>
								</div>
							);
						})}
					</div>

					{showModeSelector ? (
						<div className="gui-model-menu-think" data-workbench-local-mode="">
							<div className="gui-acp-popover-head">
								<span className="gui-acp-popover-title">{t("agents.workbenchEngineModeLabel")}</span>
							</div>
							<div className="gui-acp-effort-row" role="group" aria-label={t("agents.workbenchEngineModeLabel")}>
								{availableModes.map(mode => {
									const active = localAgent?.currentModeId === mode.id;
									return (
										<button
											key={mode.id}
											type="button"
											className="gui-acp-effort-pill"
											data-active={active ? "true" : "false"}
											data-workbench-local-mode-option={mode.id}
											title={mode.description ?? mode.label}
											disabled={busy}
											onClick={() => void handleModeSelect(mode.id)}
										>
											{mode.label}
										</button>
									);
								})}
							</div>
						</div>
					) : null}

					{showThinkingSlider ? (
						<div className="gui-model-menu-think" data-workbench-local-thinking="">
							<ThinkingSection
								value={sliderValue}
								efforts={sliderEfforts}
								ceiling={sliderCeiling}
								offLabel={t("agents.botEngineEffortDefault")}
								showAuto={false}
								modelHint={selectedModelId ?? parts.engineId}
								onCommit={next => {
									if (activeVariant?.family.folded && parts) {
										const target =
											activeVariant.family.variants.find(v => v.effort === next) ??
											activeVariant.family.variants[0];
										if (target) void selectModel(`local:${parts.engineId}/${target.modelId}`, target.modelId);
										return;
									}
									handleThinkingCommit(next);
								}}
							/>
						</div>
					) : null}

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
