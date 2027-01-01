/**
 * Pure, React-free card models for `image_search` and `reverse_image_search`.
 * Validates raw tool args and recorded `result.details` into normalized
 * gallery items consumed by the `tool.call.images` slot.
 */
import type { ToolResultLike } from "../types";
import { detailsRecord, isRecord, num, resultTextOf, str } from "../util";

export type CardPhase = "running" | "error" | "ready" | "fallback";

export interface ImageGalleryItem {
	readonly id: string;
	readonly title: string | null;
	readonly thumbnailUrl: string | null;
	readonly imageUrl: string | null;
	/** Primary card link (full image for text-to-image; source page for reverse search). */
	readonly mediaHref: string | null;
	/** Title link (source page when available, otherwise image URL). */
	readonly titleHref: string | null;
	/** Secondary "Open image" action link when distinct from the primary title link. */
	readonly openImageHref: string | null;
	readonly domain: string | null;
	/** Optional overlay pill (e.g. `1920×1080` or `95%`). */
	readonly dimensions: string | null;
	readonly similarityPercent: number | null;
	readonly snippet: string | null;
}

export interface ImageSearchCardModel {
	readonly phase: CardPhase;
	readonly query: string | null;
	readonly aspect: string | null;
	readonly provider: string | null;
	readonly items: readonly ImageGalleryItem[];
	readonly notes: readonly string[];
	readonly errorText: string | null;
}

export interface ReverseImageCardModel {
	readonly phase: CardPhase;
	readonly inputLabel: string | null;
	readonly inputRef: string | null;
	readonly inputKind: string | null;
	readonly provider: string | null;
	readonly bestGuess: string | null;
	readonly items: readonly ImageGalleryItem[];
	readonly notes: readonly string[];
	readonly errorText: string | null;
}

export function extractHostname(url: string | null): string | null {
	if (!url) return null;
	try {
		return new URL(url).hostname.replace(/^www\./i, "") || null;
	} catch {
		return null;
	}
}

export function pathBasename(filePath: string): string {
	const normalized = filePath.replace(/\\/g, "/");
	const parts = normalized.split("/").filter(Boolean);
	return parts[parts.length - 1] ?? filePath;
}

function readNotes(details: Record<string, unknown> | null): string[] {
	if (!details || !Array.isArray(details.notes)) return [];
	return details.notes.filter((n): n is string => typeof n === "string" && n.trim().length > 0);
}

/** Derive the normalized `image_search` card model from raw call args and result. */
export function imageSearchCardModel(
	args: Record<string, unknown>,
	result: ToolResultLike | undefined,
	running: boolean,
): ImageSearchCardModel {
	const query = str(args.query);
	const aspect = str(args.aspect);
	const details = detailsRecord(result);
	const provider = details ? str(details.provider) : null;
	const notes = readNotes(details);

	if (running && !details) {
		return { phase: "running", query, aspect, provider, items: [], notes, errorText: null };
	}

	if (result?.isError === true) {
		const errorText = resultTextOf(result).trim() || null;
		return { phase: "error", query, aspect, provider, items: [], notes, errorText };
	}

	if (!details || !Array.isArray(details.results)) {
		return { phase: "fallback", query, aspect, provider, items: [], notes, errorText: null };
	}

	const items: ImageGalleryItem[] = details.results.filter(isRecord).map((item, index) => {
		const imageUrl = str(item.imageUrl);
		const thumbnailUrl = str(item.thumbnailUrl);
		const sourceUrl = str(item.sourceUrl);
		const width = num(item.width);
		const height = num(item.height);
		const titleHref = sourceUrl ?? imageUrl;
		return {
			id: imageUrl ?? sourceUrl ?? `img-${index}`,
			title: str(item.title)?.trim() || null,
			thumbnailUrl,
			imageUrl,
			mediaHref: imageUrl ?? sourceUrl,
			titleHref,
			openImageHref: sourceUrl && imageUrl && sourceUrl !== imageUrl ? imageUrl : null,
			domain: str(item.sourceDomain) ?? extractHostname(sourceUrl ?? imageUrl),
			dimensions: width && height ? `${width}×${height}` : null,
			similarityPercent: null,
			snippet: str(item.snippet)?.trim() || null,
		};
	});

	return { phase: "ready", query, aspect, provider, items, notes, errorText: null };
}

/** Derive the normalized `reverse_image_search` card model from raw call args and result. */
export function reverseImageCardModel(
	args: Record<string, unknown>,
	result: ToolResultLike | undefined,
	running: boolean,
): ReverseImageCardModel {
	const imageUrl = str(args.image_url);
	const imagePath = str(args.image_path);
	const inputRef = imageUrl ?? imagePath;
	const inputLabel = imageUrl ? (extractHostname(imageUrl) ?? imageUrl) : imagePath ? pathBasename(imagePath) : null;
	const details = detailsRecord(result);
	const provider = details ? str(details.provider) : null;
	const bestGuess = details ? str(details.bestGuess) : null;
	const inputObj = details && isRecord(details.input) ? details.input : null;
	const inputKind = inputObj ? str(inputObj.kind) : null;
	const notes = readNotes(details);

	if (running && !details) {
		return {
			phase: "running",
			inputLabel,
			inputRef,
			inputKind,
			provider,
			bestGuess,
			items: [],
			notes,
			errorText: null,
		};
	}

	if (result?.isError === true) {
		const errorText = resultTextOf(result).trim() || null;
		return {
			phase: "error",
			inputLabel,
			inputRef,
			inputKind,
			provider,
			bestGuess,
			items: [],
			notes,
			errorText,
		};
	}

	if (!details || !Array.isArray(details.matches)) {
		return {
			phase: "fallback",
			inputLabel,
			inputRef,
			inputKind,
			provider,
			bestGuess,
			items: [],
			notes,
			errorText: null,
		};
	}

	const items: ImageGalleryItem[] = details.matches.filter(isRecord).map((match, index) => {
		const pageUrl = str(match.pageUrl);
		const matchImageUrl = str(match.imageUrl);
		const thumbnailUrl = str(match.thumbnailUrl);
		const rawSim = num(match.similarity);
		const similarityPercent = rawSim !== null ? (rawSim <= 1 ? rawSim * 100 : rawSim) : null;
		return {
			id: pageUrl ?? matchImageUrl ?? `match-${index}`,
			title: str(match.title)?.trim() || null,
			thumbnailUrl,
			imageUrl: matchImageUrl,
			mediaHref: pageUrl ?? matchImageUrl,
			titleHref: pageUrl ?? matchImageUrl,
			openImageHref: matchImageUrl && matchImageUrl !== pageUrl ? matchImageUrl : null,
			domain: str(match.sourceDomain) ?? extractHostname(pageUrl ?? matchImageUrl),
			dimensions: null,
			similarityPercent,
			snippet: str(match.snippet)?.trim() || null,
		};
	});

	return {
		phase: "ready",
		inputLabel,
		inputRef,
		inputKind,
		provider,
		bestGuess,
		items,
		notes,
		errorText: null,
	};
}
