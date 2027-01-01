import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { onDaemonEvent } from "@musepi/client-core/src/lib/daemon-events-hub";
import { ensureDeferredDesktopCss } from "@musepi/client-core/src/lib/lazy-css";
import { Button, DialogFrame, Icon, IconSwap } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";

export type PairConfirmPlatform = "android" | "harmonyos" | "ios" | "web" | "unknown";

export interface PairConfirmRequest {
	requestId: string;
	deviceName: string;
	platform: PairConfirmPlatform;
	peerAddress: string;
	verifyCode: string;
	createdAt: number;
	expiresAt: number;
}

export interface PairConfirmDialogProps {
	rpc: RpcClient | null;
	/** Deterministic preview queue (tests and gui-probe scenarios). */
	previewRequests?: readonly PairConfirmRequest[];
	/** Preview callback when Decline / Allow is clicked. */
	onPreviewDecide?: (requestId: string, approve: boolean) => void | Promise<void>;
}

type ActionPhase = "idle" | "approving" | "declining" | "approved" | "error";

function formatVerifyCode(code: string): string {
	const digits = code.replace(/\D/g, "").slice(0, 6);
	if (digits.length === 6) return `${digits.slice(0, 3)} ${digits.slice(3)}`;
	return code;
}

function platformLabel(platform: PairConfirmPlatform): string {
	switch (platform) {
		case "android":
			return t("settings.pairConfirmPlatformAndroid");
		case "harmonyos":
			return t("settings.pairConfirmPlatformHarmony");
		case "ios":
			return t("settings.pairConfirmPlatformIos");
		case "web":
			return t("settings.pairConfirmPlatformWeb");
		default:
			return t("settings.pairConfirmPlatformUnknown");
	}
}

function cleanPeerAddress(raw: string): string {
	return raw.replace(/^::ffff:/i, "");
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function parsePairRequest(raw: unknown): PairConfirmRequest | null {
	if (!isRecord(raw)) return null;
	if (typeof raw.requestId !== "string" || !raw.requestId) return null;
	if (typeof raw.verifyCode !== "string" || !raw.verifyCode) return null;
	const createdAt = typeof raw.createdAt === "number" ? raw.createdAt : Date.now();
	const expiresAt = typeof raw.expiresAt === "number" ? raw.expiresAt : createdAt + 60_000;
	const platformRaw = typeof raw.platform === "string" ? raw.platform : "unknown";
	const platform: PairConfirmPlatform =
		platformRaw === "android" || platformRaw === "harmonyos" || platformRaw === "ios" || platformRaw === "web"
			? platformRaw
			: "unknown";
	return {
		requestId: raw.requestId,
		deviceName: typeof raw.deviceName === "string" && raw.deviceName.trim() ? raw.deviceName : "Nearby device",
		platform,
		peerAddress: typeof raw.peerAddress === "string" && raw.peerAddress.trim() ? raw.peerAddress : "LAN",
		verifyCode: raw.verifyCode,
		createdAt,
		expiresAt,
	};
}

/**
 * Push-to-approve LAN pairing confirmation modal for the desktop shell.
 *
 * Subscribes to `pair.request.changed` daemon events and hydrates initial
 * pending entries via `remote-access.pair.pending`. Renders unconditionally
 * so DialogFrame preserves its two-phase enter/exit glass animation.
 */
export function PairConfirmDialog({ rpc, previewRequests, onPreviewDecide }: PairConfirmDialogProps): ReactNode {
	const [liveRequests, setLiveRequests] = useState<PairConfirmRequest[]>([]);
	const [now, setNow] = useState(() => Date.now());
	const [actionPhase, setActionPhase] = useState<ActionPhase>("idle");
	const [errorMsg, setErrorMsg] = useState<string | null>(null);
	const mountedRef = useRef(true);
	const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const activeIdRef = useRef<string | null>(null);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
		};
	}, []);

	const isPreview = previewRequests !== undefined;
	const queue = isPreview ? [...previewRequests] : liveRequests;
	const visibleQueue = queue.filter(req => isPreview || req.expiresAt > now);
	const active = visibleQueue[0] ?? null;
	if (active) ensureDeferredDesktopCss();
	const extraCount = Math.max(0, visibleQueue.length - 1);

	// Reset per-request transient feedback whenever the head request changes.
	useEffect(() => {
		const nextId = active?.requestId ?? null;
		if (activeIdRef.current !== nextId) {
			activeIdRef.current = nextId;
			setActionPhase("idle");
			setErrorMsg(null);
		}
	}, [active?.requestId]);

	// Hydrate & subscribe to daemon push-pair events when not in preview mode.
	useEffect(() => {
		if (isPreview || !rpc) {
			if (!isPreview) setLiveRequests([]);
			return;
		}
		let alive = true;
		const loadPending = (): void => {
			void rpc
				.request<{ requests?: unknown[] }>("remote-access.pair.pending", {})
				.then(res => {
					if (!alive) return;
					const parsed = Array.isArray(res?.requests)
						? res.requests.map(parsePairRequest).filter((item): item is PairConfirmRequest => item !== null)
						: [];
					setLiveRequests(parsed);
					setNow(Date.now());
				})
				.catch(() => {
					// Keep current queue on transient RPC failure; next event or visibility tick reconciles.
				});
		};
		loadPending();
		const off = onDaemonEvent(rpc, "pair.request.changed", event => {
			if (!alive || !isRecord(event.payload)) return;
			const action = event.payload.action;
			if (action === "pending") {
				const parsed = parsePairRequest(event.payload.request);
				if (!parsed) return;
				setLiveRequests(current => {
					if (current.some(item => item.requestId === parsed.requestId)) return current;
					return [...current, parsed];
				});
				setNow(Date.now());
				return;
			}
			if (action === "resolved" && typeof event.payload.requestId === "string") {
				const resolvedId = event.payload.requestId;
				const status = event.payload.status;
				if (status === "approved" && activeIdRef.current === resolvedId) {
					return;
				}
				setLiveRequests(current => current.filter(item => item.requestId !== resolvedId));
			}
		});
		const onVisible = (): void => {
			if (!document.hidden) loadPending();
		};
		document.addEventListener("visibilitychange", onVisible);
		return () => {
			alive = false;
			off();
			document.removeEventListener("visibilitychange", onVisible);
		};
	}, [isPreview, rpc]);

	// Run a 1s countdown ticker ONLY while a request is visible.
	useEffect(() => {
		if (queue.length === 0) return;
		const timer = setInterval(() => {
			const ts = Date.now();
			setNow(ts);
			if (!isPreview) {
				setLiveRequests(current => {
					const next = current.filter(item => item.expiresAt > ts);
					return next.length === current.length ? current : next;
				});
			}
		}, 1000);
		return () => clearInterval(timer);
	}, [isPreview, queue.length]);

	const decide = useCallback(
		async (requestId: string, approve: boolean): Promise<void> => {
			if (actionPhase === "approving" || actionPhase === "declining" || actionPhase === "approved") return;
			setErrorMsg(null);
			setActionPhase(approve ? "approving" : "declining");
			try {
				if (isPreview) {
					await onPreviewDecide?.(requestId, approve);
					if (!mountedRef.current) return;
					setActionPhase(approve ? "approved" : "idle");
					return;
				}
				if (!rpc) {
					throw new Error(t("settings.pairConfirmFailed"));
				}
				const res = await rpc.request<{ ok?: boolean; status?: string }>("remote-access.pair.decide", {
					requestId,
					approve,
				});
				if (!mountedRef.current) return;
				if (!approve || res?.status === "expired") {
					setLiveRequests(current => current.filter(item => item.requestId !== requestId));
					setActionPhase("idle");
					return;
				}
				if (res?.ok && res.status === "approved") {
					setActionPhase("approved");
					if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
					resetTimerRef.current = setTimeout(() => {
						if (!mountedRef.current) return;
						setLiveRequests(current => current.filter(item => item.requestId !== requestId));
						setActionPhase("idle");
					}, 520);
					return;
				}
				throw new Error(t("settings.pairConfirmFailed"));
			} catch (err) {
				if (!mountedRef.current) return;
				setActionPhase("error");
				setErrorMsg(err instanceof Error ? err.message : t("settings.pairConfirmFailed"));
			}
		},
		[actionPhase, isPreview, onPreviewDecide, rpc],
	);

	const handleDismiss = useCallback((): void => {
		if (!active) return;
		if (actionPhase === "approving" || actionPhase === "approved") return;
		void decide(active.requestId, false);
	}, [actionPhase, active, decide]);

	const totalMs = active ? Math.max(1000, active.expiresAt - active.createdAt) : 60_000;
	const remainingMs = active ? Math.max(0, active.expiresAt - now) : 0;
	const remainingSec = Math.ceil(remainingMs / 1000);
	const progressRatio = Math.max(0, Math.min(1, remainingMs / totalMs));
	const busy = actionPhase === "approving" || actionPhase === "declining" || actionPhase === "approved";

	const allowLabel =
		actionPhase === "approving"
			? t("settings.pairConfirmApproving")
			: actionPhase === "approved"
				? t("settings.pairConfirmApproved")
				: t("settings.pairConfirmAllow");

	return (
		<DialogFrame
			open={active !== null}
			onClose={handleDismiss}
			label={t("settings.pairConfirmTitle")}
			className="gui-pair-confirm-dialog"
		>
			{active && (
				<div
					className="gui-pair-confirm"
					data-pair-confirm-dialog="true"
					data-pair-phase={actionPhase}
					data-request-id={active.requestId}
				>
					<div className="gui-pair-confirm-head">
						<div className="gui-pair-confirm-bridge" aria-hidden="true">
							<span className="gui-pair-confirm-node gui-pair-confirm-node--phone">
								<Icon name={active.platform === "web" ? "global" : "smartphone"} />
							</span>
							<span className="gui-pair-confirm-dots">
								<span className="gui-pair-confirm-dot" />
								<span className="gui-pair-confirm-dot" />
								<span className="gui-pair-confirm-dot" />
							</span>
							<span className="gui-pair-confirm-node gui-pair-confirm-node--host">
								<Icon name="computer" />
							</span>
						</div>
						<div className="gui-pair-confirm-title-wrap">
							<h2 className="gui-pair-confirm-title">{t("settings.pairConfirmTitle")}</h2>
							<p className="gui-pair-confirm-subtitle">{t("settings.pairConfirmSubtitle")}</p>
						</div>
						{extraCount > 0 && (
							<span className="gui-pair-confirm-queue">
								{t("settings.pairConfirmQueue", { count: String(extraCount) })}
							</span>
						)}
					</div>

					<div className="gui-pair-confirm-device">
						<span className="gui-pair-confirm-device-ico" aria-hidden="true">
							<Icon name={active.platform === "web" ? "global" : "smartphone"} />
						</span>
						<div className="gui-pair-confirm-device-meta">
							<div className="gui-pair-confirm-device-name-row">
								<span className="gui-pair-confirm-device-name">{active.deviceName}</span>
								<span className="gui-pair-confirm-platform">{platformLabel(active.platform)}</span>
							</div>
							<span className="gui-pair-confirm-ip">{cleanPeerAddress(active.peerAddress)}</span>
						</div>
					</div>

					<div className="gui-pair-confirm-code-card">
						<span className="gui-pair-confirm-code-label">
							<Icon name="shield-check" />
							<span>{t("settings.pairConfirmCodeLabel")}</span>
						</span>
						<div className="gui-pair-confirm-code" data-pair-confirm-code="true">
							{formatVerifyCode(active.verifyCode)}
						</div>
						<p className="gui-pair-confirm-code-hint">{t("settings.pairConfirmCodeHint")}</p>
					</div>

					<div className="gui-pair-confirm-timer">
						<div className="gui-pair-confirm-track" aria-hidden="true">
							<div
								className={`gui-pair-confirm-fill${remainingSec <= 12 ? " is-urgent" : ""}`}
								style={{ transform: `scaleX(${progressRatio})` }}
							/>
						</div>
						<span className="gui-pair-confirm-countdown">
							{t("settings.pairConfirmCountdown", { seconds: String(remainingSec) })}
						</span>
					</div>

					{errorMsg && (
						<p className="gui-pair-confirm-error" role="alert">
							<Icon name="error-warning" />
							<span>{errorMsg}</span>
						</p>
					)}

					<div className="gui-pair-confirm-actions">
						<Button
							variant="secondary"
							disabled={busy}
							data-pair-decline="true"
							onClick={() => void decide(active.requestId, false)}
						>
							{t("settings.pairConfirmDecline")}
						</Button>
						<Button
							variant="primary"
							disabled={busy}
							data-pair-allow="true"
							leadingIcon={
								<IconSwap
									swapped={actionPhase === "approved"}
									primary={
										<Icon
											name={actionPhase === "approving" ? "loader-4" : "shield-check"}
											className={actionPhase === "approving" ? "gui-pair-confirm-spin" : undefined}
										/>
									}
									secondary={<Icon name="check" />}
								/>
							}
							onClick={() => void decide(active.requestId, true)}
						>
							{allowLabel}
						</Button>
					</div>
				</div>
			)}
		</DialogFrame>
	);
}
