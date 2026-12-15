/**
 * The peer/narrow bot-manage surface: a SessionsSheet-style card over the
 * chat, with a paged details home (DS-Bot BotDetails / OpenMausBot panel
 * stack). The title opens SessionsSheet; this sheet is opened from a header
 * button when the focused session belongs to a bot.
 */

import { ChevronLeft, X } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "../../i18n/index.js";
import { useBackLayer } from "../../lib/back-stack";
import type { SessionClient } from "../../lib/client";
import { type DragSample, isFlick, settleMs, velocityFrom } from "../../lib/drag-settle";
import { haptic } from "../../lib/haptics";
import { isTopModal, useModalFocus } from "../../lib/modal-focus";
import {
	type BotManageIdentity,
	type BotManagePage,
	BotManagePages,
	botManageTitle,
	parentManagePage,
} from "./BotManagePages";

const DRAG_DISMISS_PX = 120;

function usePrefersReducedMotion(): boolean {
	const [reduced, setReduced] = useState(false);
	useEffect(() => {
		const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
		if (!media) return;
		const update = (): void => setReduced(media.matches);
		update();
		media.addEventListener("change", update);
		return () => media.removeEventListener("change", update);
	}, []);
	return reduced;
}

export function BotManageSheet({
	client,
	bot,
	open,
	onClose,
	readOnly,
	onSaved,
	onOpenDm,
}: {
	client: SessionClient;
	bot: BotManageIdentity;
	open: boolean;
	onClose(): void;
	readOnly?: boolean;
	onSaved?(next: BotManageIdentity): void;
	/** Open one direct room's timeline (host owns the session switch). */
	onOpenDm?(roomId: string): void;
}): ReactNode {
	const [page, setPage] = useState<BotManagePage>({ id: "home" });
	// Direct rooms this bot belongs to (#W392): the entry only renders when
	// such a room actually exists — no fake door to an empty timeline.
	const [dmRooms, setDmRooms] = useState<Array<{ id: string; name: string }>>([]);
	useEffect(() => {
		if (!open || !onOpenDm) {
			setDmRooms([]);
			return;
		}
		let alive = true;
		void client
			.rpc<Array<{ id?: unknown; name?: unknown; dm?: unknown; memberIds?: unknown }>>("group.list")
			.then(rooms => {
				if (!alive || !Array.isArray(rooms)) return;
				setDmRooms(
					rooms
						.filter(
							room =>
								room.dm === true &&
								Array.isArray(room.memberIds) &&
								(room.memberIds as unknown[]).includes(bot.id),
						)
						.map(room => ({ id: String(room.id ?? ""), name: String(room.name ?? room.id ?? "") }))
						.filter(room => room.id !== ""),
				);
			})
			.catch(() => {
				if (alive) setDmRooms([]);
			});
		return () => {
			alive = false;
		};
	}, [client, bot.id, open, onOpenDm]);
	const [stage, setStage] = useState<"hidden" | "open" | "closing">(open ? "open" : "hidden");
	const [dragY, setDragY] = useState(0);
	const [draggingState, setDraggingState] = useState(false);
	const [settle, setSettle] = useState(280);
	const dragging = useRef(false);
	const startY = useRef(0);
	const dragYRef = useRef(0);
	const velocity = useRef(0);
	const lastSample = useRef<DragSample>({ pos: 0, t: 0 });
	const sheetRef = useModalFocus<HTMLDivElement>(stage !== "hidden");
	const prefersReduced = usePrefersReducedMotion();
	const rpc = { call: <T,>(method: string, params?: Record<string, unknown>) => client.rpc<T>(method, params) };

	useEffect(() => {
		if (open) setPage({ id: "home" });
		setStage(prev => (open ? "open" : prev === "open" ? "closing" : "hidden"));
	}, [open]);
	useEffect(() => {
		if (open) return;
		setDragY(0);
		dragYRef.current = 0;
	}, [open]);

	useBackLayer(
		88,
		open,
		useCallback(() => {
			if (page.id !== "home") {
				setPage(parentManagePage(page));
				return true;
			}
			onClose();
			return true;
		}, [onClose, page]),
	);

	useEffect(() => {
		const onKey = (event: KeyboardEvent): void => {
			const sheet = sheetRef.current;
			if (event.key !== "Escape" || !sheet || !isTopModal(sheet)) return;
			event.preventDefault();
			event.stopPropagation();
			if (page.id !== "home") setPage(parentManagePage(page));
			else onClose();
		};
		document.addEventListener("keydown", onKey, true);
		return () => document.removeEventListener("keydown", onKey, true);
	}, [onClose, page, sheetRef]);

	const exitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	useEffect(() => {
		if (stage !== "closing") return;
		exitTimer.current = setTimeout(() => setStage("hidden"), prefersReduced ? 0 : 280);
		return () => {
			if (exitTimer.current !== null) clearTimeout(exitTimer.current);
		};
	}, [stage, prefersReduced]);

	const onExitAnimEnd = useCallback((): void => {
		if (stage === "closing") setStage("hidden");
	}, [stage]);

	const onDragStart = useCallback(
		(event: React.PointerEvent) => {
			if (prefersReduced) return;
			dragging.current = true;
			setDraggingState(true);
			startY.current = event.clientY;
			dragYRef.current = 0;
			velocity.current = 0;
			lastSample.current = { pos: event.clientY, t: event.timeStamp };
		},
		[prefersReduced],
	);
	const onDragMove = useCallback((event: React.PointerEvent) => {
		if (!dragging.current) return;
		const dy = Math.max(0, event.clientY - startY.current);
		dragYRef.current = dy;
		setDragY(dy);
		velocity.current = velocityFrom(lastSample.current, { pos: event.clientY, t: event.timeStamp });
		lastSample.current = { pos: event.clientY, t: event.timeStamp };
	}, []);
	const onDragEnd = useCallback(() => {
		if (!dragging.current) return;
		dragging.current = false;
		setDraggingState(false);
		const dy = dragYRef.current;
		if (dy >= DRAG_DISMISS_PX || isFlick(velocity.current, 1)) {
			setSettle(settleMs(DRAG_DISMISS_PX, velocity.current));
			onClose();
			return;
		}
		setSettle(settleMs(dy, velocity.current));
		dragYRef.current = 0;
		setDragY(0);
	}, [onClose]);

	if (stage === "hidden") return null;

	const closing = stage === "closing";
	const title = botManageTitle(page, bot.name);
	const canBack = page.id !== "home";

	return createPortal(
		<div
			className={`ss-backdrop${closing ? " ss-closing" : ""}`}
			role="presentation"
			data-bot-manage-sheet=""
			onClick={onClose}
		>
			<div
				ref={sheetRef}
				className={`ss-card bm-sheet${closing ? " ss-closing" : ""}`}
				role="dialog"
				aria-modal="true"
				aria-label={title}
				data-bot-manage-sheet-card=""
				style={{
					transform: `translateY(${dragY}px)`,
					transition: draggingState || prefersReduced ? "none" : `transform ${settle}ms var(--spring-bouncy)`,
				}}
				onClick={event => event.stopPropagation()}
				onAnimationEnd={onExitAnimEnd}
			>
				<div
					className="ss-drag"
					onPointerDown={onDragStart}
					onPointerMove={onDragMove}
					onPointerUp={onDragEnd}
					onPointerCancel={onDragEnd}
				>
					<div className="ss-grabber" aria-hidden />
					<div className="ss-card-head">
						{canBack ? (
							<button
								type="button"
								className="ss-close"
								data-bot-manage-back=""
								onClick={() => setPage(parentManagePage(page))}
								title={t("agents.botManageBack")}
								aria-label={t("agents.botManageBack")}
							>
								<ChevronLeft size={16} />
							</button>
						) : (
							<span className="ss-close" aria-hidden />
						)}
						<h2 className="ss-card-title">{title}</h2>
						<button type="button" className="ss-close" onClick={onClose} title={t("settings.close")}>
							<X size={15} />
						</button>
					</div>
				</div>
				<div className="bm-sheet-body">
					<BotManagePages
						bot={bot}
						rpc={rpc}
						page={page}
						onNavigate={next => {
							setPage(next);
							haptic(8);
						}}
						readOnly={readOnly}
						onSaved={onSaved}
						dmSection={
							onOpenDm && dmRooms.length > 0 ? (
								<section className="bm-section" data-bot-manage-dm-section="">
									<div className="bm-card">
										{dmRooms.map(room => (
											<button
												key={room.id}
												type="button"
												className="bm-row"
												data-bot-manage-dm=""
												onClick={() => {
													onClose();
													onOpenDm(room.id);
												}}
											>
												<span className="bm-row-label">{t("agents.directMessageOpen")}</span>
												<span className="bm-row-value">{room.name}</span>
											</button>
										))}
									</div>
								</section>
							) : undefined
						}
					/>
				</div>
			</div>
		</div>,
		document.body,
	);
}
