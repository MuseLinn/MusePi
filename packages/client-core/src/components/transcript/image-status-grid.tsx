import type { ReactNode } from "react";
import { t } from "../../i18n/index.js";

export type ImageSlotState = "queued" | "generating" | "done" | "error";

export interface ImageStatusSlot {
	readonly id: string;
	readonly state: ImageSlotState;
	readonly src?: string;
	readonly alt?: string;
	readonly prompt?: string;
	readonly error?: string;
	readonly aspectRatio?: string;
}

/**
 * Per-slot status grid for concurrent image generation.
 *
 * Adaptive layout:
 * - 1 image: single hero column.
 * - 2 images: 2 equal columns.
 * - 3 images: 3 equal columns (avoids an awkward half-row orphan).
 * - 4 images: balanced 2×2 grid.
 * - 5+ images: compact 2×2 grid with a `+N` overflow badge on the 4th tile
 *   (opening the full gallery lightbox on click).
 */
export function ImageStatusGrid({
	slots,
	onOpen,
}: {
	readonly slots: readonly ImageStatusSlot[];
	onOpen?(index: number, items: { src: string; alt: string }[], element?: HTMLElement | null): void;
}): ReactNode {
	if (slots.length === 0) return null;
	const gallery = slots
		.map((slot, index) => ({ slot, index }))
		.filter(({ slot }) => slot.state === "done" && Boolean(slot.src))
		.map(({ slot, index }) => ({
			src: slot.src!,
			alt: slot.alt ?? t("tools.toolResultWithCount", { count: String(index + 1) }),
			slotIndex: index,
		}));

	const overflowCount = slots.length > 4 ? slots.length - 4 : 0;
	const visibleSlots = overflowCount > 0 ? slots.slice(0, 4) : slots;
	const layout = slots.length === 1 ? "1" : slots.length === 3 ? "3" : "2";

	return (
		<div className="tr-img-status-grid" data-cols={layout} role="group" aria-label={t("settings.previewImage")}>
			{visibleSlots.map((slot, index) => {
				const aspectRatio = (slot.aspectRatio ?? "1:1").replace(":", "/");
				const galleryIdx = gallery.findIndex(item => item.slotIndex === index);
				const showOverflow = overflowCount > 0 && index === visibleSlots.length - 1;
				const hiddenErrors = showOverflow ? slots.slice(4).filter(item => item.state === "error").length : 0;
				const hiddenGenerating = showOverflow
					? slots.slice(4).filter(item => item.state === "generating" || item.state === "queued").length
					: 0;

				const overflowText = `+${overflowCount}${hiddenGenerating > 0 ? ` · ${hiddenGenerating}…` : ""}${hiddenErrors > 0 ? ` · ${hiddenErrors}!` : ""}`;
				const overflowBadge = showOverflow ? (
					slot.state !== "done" && gallery.length > 0 && onOpen ? (
						<button
							type="button"
							className="tr-img-status-overflow"
							aria-label={t("settings.previewImage")}
							onClick={() =>
								onOpen(
									0,
									gallery.map(({ src, alt: itemAlt }) => ({ src, alt: itemAlt })),
								)
							}
						>
							{overflowText}
						</button>
					) : (
						<span className="tr-img-status-overflow" aria-hidden="true">
							{overflowText}
						</span>
					)
				) : null;

				if (slot.state === "done" && slot.src) {
					const alt = slot.alt ?? t("tools.toolResultWithCount", { count: String(index + 1) });
					return (
						<button
							key={slot.id}
							type="button"
							className="tr-img-status-tile tr-img-status-tile--done"
							style={{ aspectRatio }}
							onClick={event => {
								if (galleryIdx >= 0 && onOpen) {
									onOpen(
										galleryIdx,
										gallery.map(({ src, alt: itemAlt }) => ({ src, alt: itemAlt })),
										event.currentTarget.querySelector<HTMLElement>("img"),
									);
								}
							}}
						>
							<img src={slot.src} alt={alt} loading="lazy" decoding="async" />
							{overflowBadge}
						</button>
					);
				}

				if (slot.state === "error") {
					return (
						<div
							key={slot.id}
							className="tr-img-status-tile tr-img-placeholder tr-img-placeholder--error"
							style={{ aspectRatio }}
						>
							<div className="tr-img-ph-title">{t("tools.error")}</div>
							{slot.error && <div className="tr-img-ph-prompt">{slot.error}</div>}
							{overflowBadge}
						</div>
					);
				}

				return (
					<div
						key={slot.id}
						className={`tr-img-status-tile tr-img-placeholder${slot.state === "queued" ? " tr-img-status-tile--queued" : ""}`}
						style={{ aspectRatio }}
					>
						{slot.state === "generating" && <div className="tr-img-shimmer" aria-hidden="true" />}
						<div className="tr-img-ph-title">
							{slot.state === "queued" ? t("tools.jobsQueued") : t("settings.generatingImage")}
						</div>
						{slot.prompt && <div className="tr-img-ph-prompt">{slot.prompt}</div>}
						{overflowBadge}
					</div>
				);
			})}
		</div>
	);
}
