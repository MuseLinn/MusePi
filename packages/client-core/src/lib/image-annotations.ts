import type { DisplayContext, ImageQuoteAnchor } from "@musepi/pi-wire";
import { useMemo, useSyncExternalStore } from "react";

/**
 * Live mirror of image region annotations currently staged in the active
 * composer draft. Both the right-side `ImagePreview` (persistent selection
 * overlays + click-to-edit popover) and the composer `QuoteCards` (grouped by
 * image attachment + click-to-jump) stay in lockstep through the shared host
 * module (`EXTENSION_HOST_MODULES` → `image-annotations`).
 */
export interface ActiveImageAnnotation {
	id: string;
	/** Display path / file name shown in the model prompt. */
	path: string;
	/** Underlying target path (workspace path or `musepi-image://...`) used to reopen the tab. */
	targetPath: string;
	anchor: ImageQuoteAnchor;
	comment: string;
}

const listeners = new Set<() => void>();
let snapshot: readonly ActiveImageAnnotation[] = [];
let idSeq = 0;

export function nextImageAnnotationId(): string {
	return `img-ann-${Date.now().toString(36)}-${++idSeq}`;
}

function normalizeKey(value: string): string {
	return value.replace(/\\/g, "/").toLowerCase();
}

function emit(): void {
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

function getSnapshot(): readonly ActiveImageAnnotation[] {
	return snapshot;
}

/** Called by the active composer host whenever its staged `quotes` change. */
export function syncImageAnnotations(contexts: readonly DisplayContext[]): void {
	const next: ActiveImageAnnotation[] = [];
	for (let i = 0; i < contexts.length; i++) {
		const ctx = contexts[i];
		if (ctx.kind !== "file-quote" || !ctx.image) continue;
		const id = ctx.image.id ?? `legacy-${i}-${ctx.image.x}-${ctx.image.y}`;
		next.push({
			id,
			path: ctx.path,
			targetPath: ctx.image.targetPath ?? ctx.path,
			anchor: ctx.image,
			comment: ctx.comment ?? "",
		});
	}
	if (
		next.length === snapshot.length &&
		next.every(
			(item, idx) =>
				item.id === snapshot[idx]?.id &&
				item.comment === snapshot[idx]?.comment &&
				item.targetPath === snapshot[idx]?.targetPath &&
				item.anchor.x === snapshot[idx]?.anchor.x &&
				item.anchor.y === snapshot[idx]?.anchor.y &&
				item.anchor.width === snapshot[idx]?.anchor.width &&
				item.anchor.height === snapshot[idx]?.anchor.height,
		)
	) {
		return;
	}
	snapshot = next;
	emit();
}

/** Subscribe to all staged annotations belonging to a given image tab. */
export function useImageAnnotations(targetPath: string, fallbackPath?: string): readonly ActiveImageAnnotation[] {
	const all = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
	return useMemo(() => {
		const targetKey = normalizeKey(targetPath);
		const fallbackKey = fallbackPath ? normalizeKey(fallbackPath) : null;
		return all.filter(item => {
			const itemTarget = normalizeKey(item.targetPath);
			const itemPath = normalizeKey(item.path);
			return (
				itemTarget === targetKey ||
				itemPath === targetKey ||
				(fallbackKey !== null && (itemTarget === fallbackKey || itemPath === fallbackKey))
			);
		});
	}, [all, targetPath, fallbackPath]);
}

/** Update an annotation's comment from the image preview popover. */
export function requestUpdateImageAnnotation(id: string, comment: string): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent("musepi-gui-quote-update", { detail: { imageAnnotationId: id, comment } }));
}

/** Remove an annotation from the image preview popover. */
export function requestRemoveImageAnnotation(id: string): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent("musepi-gui-quote-remove", { detail: { imageAnnotationId: id } }));
}

/** Open the owning image tab in the right panel and highlight the target region. */
export function revealImageAnnotation(targetPath: string, annotationId?: string): void {
	if (typeof window === "undefined" || !targetPath) return;
	window.dispatchEvent(
		new CustomEvent("musepi-open-file", {
			detail: {
				path: targetPath,
				...(annotationId ? { imageAnnotationId: annotationId } : {}),
			},
		}),
	);
}
