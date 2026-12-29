import { closestCenter, DndContext, type DragEndEvent, PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { playGenie, playPoof } from "@musepi/client-core";
import { t } from "@musepi/client-core/src/i18n/index.js";
import { animateFlip, captureRectsByKey, type FlipPoint } from "@musepi/client-core/src/lib/flip";
import type { QueuedMessageItem, QueueGroup, QueueSnapshot } from "@musepi/client-core/src/lib/message-queue";
import { Icon } from "@musepi/client-ui-primitives";
import { Pause as PauseIconData, Play as PlayIconData } from "lucide";
import { MorphIcon } from "morphicons/react";
import { type ReactNode, useLayoutEffect, useRef } from "react";

/** Pending-message queue with durable ids, pause control and in-group reordering. */
export function QueuePanel({
	queued,
	inline = false,
	expanded = true,
	onToggleExpanded,
	onSend,
	onPop,
	onEdit,
	onDelete,
	onClear,
	onReorder,
	onTogglePause,
}: {
	queued: QueueSnapshot;
	/** Inline card above the composer: expanded by default, morphs into a pill when collapsed. */
	inline?: boolean;
	expanded?: boolean;
	onToggleExpanded?(): void;
	onSend(group: QueueGroup, id: string): void;
	onPop(group?: QueueGroup, id?: string): void;
	onEdit(group: QueueGroup, id: string): void;
	onDelete(group: QueueGroup, id: string): void;
	onClear(): void;
	onReorder(group: QueueGroup, fromId: string, toId: string): void;
	onTogglePause(): void;
}): ReactNode {
	const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }));
	// FLIP settle after a drag reorder: item rects are captured at dragEnd
	// (the dragged item still wears its drop transform, siblings their
	// shifted slots) and played once the parent commits the new order.
	// dnd-kit transitions the siblings during the drag itself; this covers
	// the dropped item's own landing; the capture expires if no reorder lands.
	const panelRef = useRef<HTMLDivElement | null>(null);
	const flipPendingRef = useRef<{ root: HTMLElement; rects: Map<string, FlipPoint>; at: number } | null>(null);
	useLayoutEffect(() => {
		const pending = flipPendingRef.current;
		if (!pending) return;
		flipPendingRef.current = null;
		if (Date.now() - pending.at > 1_000) return;
		animateFlip(pending.root, "[data-queue-item-id]", "data-queue-item-id", pending.rects);
	}, [queued]);
	const handleDragEnd =
		(group: QueueGroup) =>
		(event: DragEndEvent): void => {
			const over = event.over;
			if (!over || event.active.id === over.id) return;
			const root = panelRef.current;
			if (root) {
				flipPendingRef.current = {
					root,
					rects: captureRectsByKey(root, "[data-queue-item-id]", "data-queue-item-id"),
					at: Date.now(),
				};
			}
			onReorder(group, String(event.active.id), String(over.id));
		};
	const renderGroup = (group: QueueGroup, items: readonly QueuedMessageItem[]): ReactNode => {
		if (items.length === 0) return null;
		return (
			<>
				<div className="gui-queue-group">
					{t(group === "steering" ? "general.steering" : "general.afterYield")} · {items.length}
				</div>
				<DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd(group)}>
					<SortableContext items={items.map(item => item.id)} strategy={verticalListSortingStrategy}>
						{items.map(item => (
							<SortableQueueItem
								key={item.id}
								item={item}
								onPop={() => onPop(group, item.id)}
								onEdit={() => onEdit(group, item.id)}
								onDelete={() => onDelete(group, item.id)}
								onSend={() => onSend(group, item.id)}
							/>
						))}
					</SortableContext>
				</DndContext>
			</>
		);
	};
	const total = queued.steering.length + queued.followUp.length;
	const hasBothGroups = queued.steering.length > 0 && queued.followUp.length > 0;
	const renderInlineGroup = (group: QueueGroup, items: readonly QueuedMessageItem[]): ReactNode => {
		if (items.length === 0) return null;
		return (
			<>
				{hasBothGroups && (
					<div className="gui-queue-group">
						{t(group === "steering" ? "general.steering" : "general.afterYield")} · {items.length}
					</div>
				)}
				<DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd(group)}>
					<SortableContext items={items.map(item => item.id)} strategy={verticalListSortingStrategy}>
						{items.map(item => (
							<SortableQueueItem
								key={item.id}
								item={item}
								onPop={() => onPop(group, item.id)}
								onEdit={() => onEdit(group, item.id)}
								onDelete={() => onDelete(group, item.id)}
								onSend={() => onSend(group, item.id)}
							/>
						))}
					</SortableContext>
				</DndContext>
			</>
		);
	};
	const itemsAndActions = (
		<>
			{inline ? renderInlineGroup("steering", queued.steering) : renderGroup("steering", queued.steering)}
			{inline ? renderInlineGroup("followUp", queued.followUp) : renderGroup("followUp", queued.followUp)}
			<div className="gui-queue-panel-actions">
				<button type="button" className="gui-pane-action !w-auto px-2" onClick={onTogglePause}>
					<MorphIcon
						icon={queued.paused ? PlayIconData : PauseIconData}
						size={12}
						spring="snappy"
						reducedMotion="user"
						className="h-3 w-3"
					/>
					<span>{t(queued.paused ? "general.resumeQueue" : "general.pauseQueue")}</span>
				</button>
				<button type="button" className="gui-pane-action !w-auto px-2" onClick={() => void onPop()}>
					<Icon name="arrow-go-back" className="h-3 w-3" />
					<span>{t("general.takeBackNewest")}</span>
				</button>
				<button type="button" className="gui-pane-action !w-auto px-2" onClick={() => void onClear()}>
					<Icon name="delete-bin" className="h-3 w-3" />
					<span>{t("general.clearQueue")}</span>
				</button>
			</div>
		</>
	);
	if (inline) {
		return (
			<div
				ref={panelRef}
				className={`gui-queue-inline${expanded ? " gui-queue-inline--open" : " gui-queue-inline--collapsed"}`}
				data-queue-expanded={expanded ? "true" : "false"}
				data-count={Math.min(total, 3)}
				role="region"
				aria-label={t("general.queuedMessages")}
			>
				<button
					type="button"
					className="gui-queue-inline__header"
					aria-expanded={expanded}
					onClick={event => {
						if (expanded) {
							const body = panelRef.current?.querySelector<HTMLElement>(".gui-queue-inline__body");
							const countPill = event.currentTarget.querySelector<HTMLElement>(".gui-queue-inline__count");
							if (body && countPill) playGenie(body, countPill, { durationMs: 260 });
						}
						onToggleExpanded?.();
					}}
				>
					<span className="gui-queue-inline__title">{t("general.queuedMessages")}</span>
					<span className="gui-queue-inline__count">{total}</span>
					{queued.paused ? (
						<span className="gui-queue-inline__hint">{t("general.queuePausedHint")}</span>
					) : expanded ? (
						<span className="gui-queue-inline__hint">{t("general.afterYield")}</span>
					) : null}
					<span className="gui-queue-inline__spacer" />
					<Icon
						name="arrow-down-s"
						className={`gui-queue-inline__chevron${expanded ? " gui-queue-inline__chevron--open" : ""}`}
					/>
				</button>
				<div className="gui-queue-inline__body" aria-hidden={!expanded}>
					<div className="gui-queue-inline__inner">{itemsAndActions}</div>
				</div>
			</div>
		);
	}
	return (
		// The stack cue (the reference centre's queue stack): queued panels
		// sit on two scaled shells peeking above the top edge, so the pile
		// reads as cards behind the front one before it is even opened. The
		// list itself is unchanged — every item stays visible and draggable.
		<div ref={panelRef} className="gui-queue-stack" data-count={Math.min(total, 3)}>
			<div className="gui-queue-stack-shell" data-depth="2" aria-hidden="true" />
			<div className="gui-queue-stack-shell" data-depth="1" aria-hidden="true" />
			<div className="gui-queue-panel" role="region" aria-label={t("general.queuedMessages")}>
				{itemsAndActions}
			</div>
		</div>
	);
}

function SortableQueueItem({
	item,
	onPop,
	onEdit,
	onDelete,
	onSend,
}: {
	item: QueuedMessageItem;
	onPop(): void;
	onEdit(): void;
	onDelete(): void;
	onSend(): void;
}): ReactNode {
	const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
		id: item.id,
	});
	return (
		<div
			ref={setNodeRef}
			data-queue-item-id={item.id}
			className={`gui-queue-item${isDragging ? " gui-queue-item--dragging" : ""}`}
			style={transform ? { transform: CSS.Transform.toString(transform), transition } : undefined}
		>
			<button
				type="button"
				ref={setActivatorNodeRef}
				className="gui-queue-grip"
				title={t("general.dragReorderQueuedMessage")}
				aria-label={t("general.dragReorderQueuedMessage")}
				{...attributes}
				{...listeners}
			>
				<Icon name="draggable" className="h-3 w-3" />
			</button>
			<span className="gui-queue-item-text" title={item.text}>
				{item.text}
			</span>
			{item.imageCount > 0 && (
				<span
					className="gui-queue-item-attachments"
					title={t("general.queuedAttachmentCount", { count: item.imageCount })}
				>
					<Icon name="attachment-2" className="h-3 w-3" />
					{item.imageCount}
				</span>
			)}
			<button
				type="button"
				className="gui-queue-send"
				title={t("general.takeBack")}
				aria-label={t("general.takeBack")}
				onClick={onPop}
			>
				<Icon name="arrow-go-back" className="h-3 w-3" />
			</button>
			<button
				type="button"
				className="gui-queue-send"
				title={t("settings.edit")}
				aria-label={t("settings.edit")}
				onClick={onEdit}
			>
				<Icon name="edit-2" className="h-3 w-3" />
			</button>
			<button
				type="button"
				className="gui-queue-send"
				title={t("settings.delete")}
				aria-label={t("settings.delete")}
				onClick={event => {
					const row = event.currentTarget.closest(".gui-queue-item") ?? event.currentTarget;
					playPoof(row, { mode: "vanish" });
					onDelete();
				}}
			>
				<Icon name="delete-bin" className="h-3 w-3" />
			</button>
			<button
				type="button"
				className="gui-queue-send"
				title={t("general.sendNow")}
				aria-label={t("general.sendNow")}
				onClick={onSend}
			>
				<Icon name="arrow-up" className="h-3 w-3" />
			</button>
		</div>
	);
}
