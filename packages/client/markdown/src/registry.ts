/**
 * The markdown block seam.
 *
 * A message's markdown is rendered block by block. Each block kind is owned by
 * one component from this registry, and a kind with no entry falls back to the
 * renderer's HTML path — so a new block can be adopted one kind at a time
 * instead of requiring the whole pipeline to change at once.
 *
 * Contributions arrive the same way widget types do (`widgets/registry.ts`):
 * built-ins live here, extension-provided entries are registered later and win
 * a kind collision, and hosts subscribe so a late plugin load re-renders what
 * is already on screen.
 */

import type { ComponentType } from "react";
import { MarkdownCodeBlock } from "./blocks/code";
import { MarkdownMathBlock } from "./blocks/math";
import { MarkdownMermaidBlock } from "./blocks/mermaid";
import { MarkdownTableBlock } from "./blocks/table";

/** A table's parsed payload. */
export interface MarkdownTablePayload {
	align: ReadonlyArray<"center" | "left" | "right" | null>;
	header: ReadonlyArray<MarkdownTableCellPayload>;
	rows: ReadonlyArray<ReadonlyArray<MarkdownTableCellPayload>>;
}

export interface MarkdownTableCellPayload {
	/** The cell's inline markup, already rendered by the pipeline (emphasis,
	 *  code spans, links, inline math). Only this goes through `innerHTML`; the
	 *  table, rows and cells are React nodes, which is what keeps a finished
	 *  table's DOM — and its scroll position — stable across stream ticks. */
	html: string;
	/** Plain text, for CSV / clipboard output. */
	text: string;
}

/**
 * Labels a block draws. The host resolves them (the package carries no locale
 * dictionary), which is the same contract `AnnotationOverlayLabels` uses.
 */
export interface MarkdownBlockLabels {
	readonly close: string;
	readonly copied: string;
	readonly copy: string;
	readonly download: string;
	readonly expand: string;
	readonly lineNumbers: string;
	readonly moreFormats: string;
	readonly renderingDiagram: string;
	readonly diagramFailed?: string;
	readonly copyFailed?: string;
	readonly resetWidth: string;
	readonly widen: string;
	readonly wrapLines: string;
	readonly zoomIn: string;
	readonly zoomOut: string;
	readonly resetZoom?: string;
	readonly viewCards?: string;
	readonly viewGrid?: string;
	readonly viewMode?: string;
	formatRows?(count: number): string;
}

export interface MarkdownBlockProps {
	/** The block's source markdown. */
	readonly source: string;
	/** Rendered HTML for the block, when the renderer produced one. */
	readonly html: string | null;
	/** Present for `table`. */
	readonly table?: MarkdownTablePayload;
	/** Present for `code`: raw fence source. */
	readonly code?: string;
	/** Present for `code`: the fence's info string (`ts`). */
	readonly lang?: string;
	/** Present for `code`: header label (`TypeScript`). */
	readonly label?: string;
	/** Present for `code`: highlighted inner markup, when the host produced it. */
	readonly highlighted?: string | null;
	/** Present for `math`: KaTeX-rendered markup. */
	readonly rendered?: string;
	/** Present for `math`: the LaTeX source the copy control hands over. */
	readonly latex?: string;
	/** Present for `diagram`: the fenced source. */
	readonly diagram?: string;
	/** Present for `diagram`: synchronous SVG markup (or an ASCII `<pre>`). */
	readonly svg?: string | null;
	/** Present for `diagram`: whether `svg` is a usable diagram. */
	readonly usable?: boolean;
	/** Present for `diagram`: the async renderer for diagram types the sync
	 *  renderer cannot draw. */
	renderAsync?(source: string): Promise<string>;
	/** Present for `diagram`: last-resort markup (the source as a fence). */
	fallback?(source: string): string;
	/** Content hash, stable while the block's content is unchanged. */
	readonly hash: string;
	/** Whether the reply that holds this block is still streaming. */
	readonly streaming: boolean;
	readonly labels: MarkdownBlockLabels;
	/** Shared-element flight (the host owns the one-take motion tokens). */
	fly?(
		element: HTMLElement,
		from: DOMRect,
		to: DOMRect,
		options?: { reverse?: boolean; fill?: FillMode },
	): Animation | null;
	/** Whether the host asks for reduced motion. */
	motionDisabled?(): boolean;
}

export interface MarkdownBlockDef {
	readonly kind: string;
	readonly Component: ComponentType<MarkdownBlockProps>;
}

/** Kinds the pipeline routes to a component. A kind absent here keeps the
 *  renderer's HTML output. */
const BUILTIN_BLOCKS: readonly MarkdownBlockDef[] = [
	{ kind: "table", Component: MarkdownTableBlock },
	{ kind: "code", Component: MarkdownCodeBlock },
	{ kind: "math", Component: MarkdownMathBlock },
	{ kind: "diagram", Component: MarkdownMermaidBlock },
];

let externalBlocks: MarkdownBlockDef[] = [];
const listeners = new Set<() => void>();

export function registerMarkdownBlocks(defs: readonly MarkdownBlockDef[]): void {
	externalBlocks = [...defs];
	for (const listener of listeners) listener();
}

export function markdownBlockDefs(): readonly MarkdownBlockDef[] {
	if (externalBlocks.length === 0) return BUILTIN_BLOCKS;
	const byKind = new Map(BUILTIN_BLOCKS.map(def => [def.kind, def]));
	// External entries win a collision, so a plugin can replace a built-in block
	// without forking the registry.
	for (const def of externalBlocks) byKind.set(def.kind, def);
	return [...byKind.values()];
}

export function markdownBlockDef(kind: string): MarkdownBlockDef | undefined {
	return externalBlocks.find(def => def.kind === kind) ?? BUILTIN_BLOCKS.find(def => def.kind === kind);
}

export function subscribeMarkdownBlocks(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}
