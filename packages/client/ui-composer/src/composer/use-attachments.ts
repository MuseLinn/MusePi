import { arrayMove } from "@dnd-kit/sortable";
import type { RpcClient } from "@musepi/client-core";
import { fileUrlFromPath } from "@musepi/client-core";
import {
	imageDataUrlSize,
	readAutoResizeImages,
	readFileAsDataURL,
	resizeImageDataUrl,
} from "@musepi/client-core/src/lib/image-resize";
import { parseSketchScene, type SketchScene, sceneHasImage } from "@musepi/client-core/src/lib/sketch-scene";
import {
	type AddToChatFile,
	type AddToChatImage,
	registerAddToChatFiles,
	registerAddToChatImages,
} from "@musepi/client-ui-composer/src/composer/add-to-chat";
import { ordinalMentionLabel } from "@musepi/client-ui-composer/src/composer/mention-token";
import type { AttachmentPutResult } from "@musepi/pi-wire";
import { useEffect, useRef, useState } from "react";

/**
 * One attachment chip.
 *
 * Images carry a base64 data URL that rides along in session.send.images
 * (model-visible content parts). Every other file keeps its raw File handle
 * (`file`, memory only); at send time its bytes go through `attachment.put`
 * and the prompt references the returned content-addressed
 * `blob://<hash>` URL together with the original file name, which the agent
 * resolves through the daemon's blob protocol. The handle is deliberately not
 * serialized: a restored draft chip knows its metadata but the bytes are gone,
 * so a send with such a chip fails with a re-attach hint instead of silently
 * sending nothing.
 */
export interface ComposerAttachment {
	id: number;
	kind: "image" | "file";
	/** Image preview data URL; empty for file chips. */
	dataUrl: string;
	mimeType: string;
	name: string;
	size: number;
	/** Pixel size of the image behind an image chip, when known.
	 *
	 * The wire marker the model reads carries it — `[Image #1, 800x600]`, the
	 * same form the TUI's composer writes — so a model can reason about
	 * resolution before opening the attachment. Measured once at intake and
	 * carried on the chip; absent means "not measured", and the marker then
	 * falls back to the bare `[Image #N]`. */
	width?: number;
	height?: number;
	/** Raw bytes for file chips (not persisted with the draft). */
	file?: File;
	/** Workspace path for chips staged from the file menu ("Add to chat"):
	 *  the bytes stay on the daemon's disk and upload through
	 *  `attachment.putFile`. Memory-only, like `file`. */
	sourcePath?: string;
	/** Collapsed-paste marker: the chip opens the text editor on click. */
	paste?: boolean;
	/** Full text behind a collapsed-paste chip. */
	editText?: string;
	/** Upload started when the chip was staged, so send waits only for the tail
	 *  of work that is usually finished. Memory-only, like `file`. A failure is
	 *  recorded as `{ error }`; the send path retries by path then inline. */
	staged?: Promise<AttachmentPutResult | { error: string } | null>;
	/** Send-time upload in flight → progress ring overlay. */
	uploading?: boolean;
	/** Board-drawn chip (SketchPad): clicking it reopens the canvas for
	 *  editing instead of the plain image lightbox (Codex parity). */
	sketch?: boolean;
	/** Editable board content behind a `sketch` chip (its strokes, not its
	 *  pixels). Reopening the chip restores THESE objects, so a re-edit can
	 *  move / rescale / erase one earlier stroke instead of painting over a
	 *  flat copy of the exported PNG. Absent → the chip falls back to the old
	 *  "mount the PNG as the base layer" reopen. */
	sketchScene?: SketchScene;
}

/** One module sequence for chip ids: a restored draft re-seeds chips into a
 *  possibly non-empty composer, and two live chips must never share an id
 *  (React key + remove-by-id). Per-instance counters collide there. */
let attachSeq = 0;

/** Chips from a stashed payload; malformed entries are dropped rather than
 *  rendered (a stored value can outlive a shape change). */
export function parseAttachmentDraft(raw: string | null): ComposerAttachment[] {
	if (!raw) return [];
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return [];
	}
	if (!Array.isArray(parsed)) return [];
	// Stored entries are untrusted (a value can outlive a shape change), so
	// the loop reads a widened shape: `scene` is board content this build may
	// or may not understand, and `parseSketchScene` is the gate.
	type StoredChip = Partial<ComposerAttachment> & { scene?: unknown };
	const out: ComposerAttachment[] = [];
	for (const entry of parsed as StoredChip[]) {
		if (typeof entry?.dataUrl !== "string" || typeof entry.mimeType !== "string") continue;
		const kind = entry.kind === "file" ? "file" : "image";
		// A restored scene brings the strokes back; junk is dropped and the
		// chip degrades to the flat-image reopen.
		const scene = parseSketchScene(entry.scene);
		// A file chip without its raw handle cannot be uploaded anymore —
		// keep it visible (the user attached it for a reason) but mark it
		// so the send path can refuse it with a re-attach hint.
		out.push({
			id: attachSeq++,
			kind,
			dataUrl: kind === "image" ? entry.dataUrl : "",
			mimeType: entry.mimeType,
			name: typeof entry.name === "string" ? entry.name : kind === "file" ? "file" : "image",
			size: typeof entry.size === "number" ? entry.size : 0,
			// Preserve the board-drawn marker so a restored chip still opens
			// the sketch pad rather than the plain lightbox.
			...(entry.sketch === true ? { sketch: true } : {}),
			...(scene ? { sketchScene: scene } : {}),
		});
	}
	return out;
}

/**
 * Rebuild image chips from the wire images a popped queued message carries.
 *
 * `session.queuedPop` returns the attachments that were queued alongside the
 * text (`{ type, data, mimeType }`, `data` = bare base64). Dropping them made
 * 取回 silently lose the user's images — the text came back, the files did
 * not — so every re-edit had to be re-attached by hand.
 *
 * The data URL is assembled by string concatenation rather than
 * `fetch(dataUrl)`: the renderer CSP's connect-src has no `data:`, so a
 * fetch on one is blocked and throws.
 */
export function attachmentsFromWireImages(
	images: readonly { type?: string; data?: string; mimeType?: string }[] | undefined | null,
): ComposerAttachment[] {
	if (!images) return [];
	const out: ComposerAttachment[] = [];
	for (const img of images) {
		if (typeof img?.data !== "string" || img.data.length === 0) continue;
		const mimeType = typeof img.mimeType === "string" && img.mimeType ? img.mimeType : "application/octet-stream";
		out.push({
			id: attachSeq++,
			kind: "image",
			dataUrl: `data:${mimeType};base64,${img.data}`,
			mimeType,
			name: mimeType.startsWith("image/") ? `image.${mimeType.slice(6)}` : "attachment",
			// Byte length of the base64 payload (3 bytes per 4 chars) — the
			// chip only shows it, so an estimate is enough and avoids
			// decoding the whole payload just to size the label.
			size: Math.floor((img.data.length * 3) / 4),
		});
	}
	return out;
}

/** Read a File as bare base64 (no data-URL prefix) for the
 *  `attachment.put` upload path — FileReader.readAsDataURL + prefix strip, no
 *  manual byte-loop (btoa would choke on multi-MB binaries). */
export function readFileAsBase64(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result ?? "").split(",")[1] ?? "");
		reader.onerror = () => reject(reader.error ?? new Error("file read failed"));
		reader.readAsDataURL(file);
	});
}

/**
 * Dedupe an incoming chip's name against the chips already staged (and the
 * rest of its batch): pasted screenshots all arrive as "image.png", and a
 * name-mention token resolves to the FIRST chip with that name — two
 * same-named chips made every mention point at the first one. Suffixes
 * `-2`/`-3` before the extension, the same convention the upload path uses
 * for same-name collisions.
 */
export function uniqueAttachmentName(name: string, taken: ReadonlySet<string>): string {
	if (!taken.has(name)) return name;
	const dot = name.lastIndexOf(".");
	const stem = dot > 0 ? name.slice(0, dot) : name;
	const ext = dot > 0 ? name.slice(dot) : "";
	let n = 2;
	let candidate = `${stem}-${n}${ext}`;
	while (taken.has(candidate)) {
		n++;
		candidate = `${stem}-${n}${ext}`;
	}
	return candidate;
}

/** Upload one batch of non-image files through `attachment.putFile` (path on
 *  this machine) or `attachment.put` (inline bytes), and return the
 *  `[Attachment] blob://<hash> (name)` reference lines for the prompt.
 *
 *  ONE implementation for both composers: the session composer has a cwd at
 *  send time, the empty-state composer only gets one after the session it
 *  creates exists — but the channel and the reference format must not drift
 *  between them. Throws on the first failure so the caller can abort the send
 *  (a message whose attachments never landed just confuses the agent). */
type AttachmentUploadResult = AttachmentPutResult | { error: string } | null;

/** Upload one file: by path when this machine can name it, inline otherwise.
 *  Throws only when the RPC itself fails; a daemon-side rejection comes back
 *  as `{ error }` so the caller can try the next channel. */
export async function uploadOneAttachment(rpc: RpcClient, file: File, name: string): Promise<AttachmentUploadResult> {
	const mimeType = file.type || "application/octet-stream";
	// Same-machine fast path: the daemon reads the file itself, so the bytes
	// never enter the RPC frame (a base64 body is capped at ~12 MiB by the
	// 16 MiB frame limit).
	const localPath = localFilePath(file);
	if (localPath) {
		const byPath = await rpc.request<AttachmentPutResult | { error: string }>("attachment.putFile", {
			path: localPath,
			name,
			mimeType,
		});
		if (byPath && !("error" in byPath)) return byPath;
	}
	const content = await readFileAsBase64(file);
	return rpc.request<AttachmentPutResult | { error: string }>("attachment.put", { name, mimeType, content });
}

/** Upload one workspace-path chip: the daemon reads the file itself, so a
 *  large or binary file never crosses the frame boundary. Unlike a picked
 *  file there is no `File` to fall back to, hence the separate call. */
function uploadOneAttachmentByPath(rpc: RpcClient, path: string, name: string): Promise<AttachmentUploadResult> {
	return rpc.request<AttachmentUploadResult>("attachment.putFile", { path, name });
}

export async function uploadAttachmentFiles(
	rpc: RpcClient,
	_cwd: string | null | undefined,
	files: readonly {
		file?: File;
		sourcePath?: string;
		name: string;
		staged?: Promise<AttachmentUploadResult>;
	}[],
): Promise<string[]> {
	const refs: string[] = [];
	for (const chip of files) {
		// A restored draft chip has neither bytes nor a path — the send refuses
		// it rather than claiming an attachment that never landed.
		if (!chip.file && !chip.sourcePath) throw new Error("attachment expired re-add");
		// A staged upload started when the chip appeared; send only waits for
		// whatever is left of it. A stale failure falls through to a fresh one.
		let res = chip.staged ? await chip.staged : null;
		if (!res || "error" in res) {
			res = chip.file
				? await uploadOneAttachment(rpc, chip.file, chip.name)
				: await uploadOneAttachmentByPath(rpc, chip.sourcePath!, chip.name);
		}
		if (!res || "error" in res) throw new Error(res?.error ?? "attachment upload failed");
		refs.push(`[Attachment] ${res.url} (${chip.name})`);
	}
	return refs;
}

/** Filesystem path of a picked or dropped file, when the desktop bridge can
 *  name one. Clipboard and board blobs have none, and neither does a plain
 *  browser. */
function localFilePath(file: File): string {
	if (typeof window === "undefined") return "";
	const bridge = (window as unknown as { electronAPI?: { getDroppedFilePath?: (f: File) => string } }).electronAPI;
	return bridge?.getDroppedFilePath?.(file) ?? "";
}

/** Board/lightbox PNG → File so a finished sketch reuses the normal
 *  image-attachment pipeline (addFiles → data URL chip → send images).
 *
 *  Decoded by hand rather than `fetch(dataUrl)`: fetch on a data: URL is
 *  governed by the renderer CSP's connect-src, which lists ws/wss/http/
 *  https/file but NOT data:. The fetch was therefore blocked, the await
 *  threw, and a finished sketch silently produced no chip ("confirm does
 *  nothing") in both composers. atob is not CSP-governed, so this form
 *  cannot be broken by a policy edit. */
export function dataUrlToFile(dataUrl: string, name: string): File {
	const comma = dataUrl.indexOf(",");
	const header = comma >= 0 ? dataUrl.slice(0, comma) : "";
	const body = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
	const mimeType = /^data:([^;,]+)/.exec(header)?.[1] ?? "application/octet-stream";
	// base64 payload → bytes; a non-base64 data URL falls back to its raw text.
	const bytes = header.includes(";base64")
		? Uint8Array.from(atob(body), ch => ch.charCodeAt(0))
		: new TextEncoder().encode(decodeURIComponent(body));
	return new File([bytes], name, { type: mimeType });
}

/** Sequence for board-drawn chip names. Board chips are identified by name
 *  across two awaits (addFiles → setAttachments), so the name must be unique
 *  per finish: two sketches saved in the same millisecond would otherwise be
 *  marked together and a re-edit would target the wrong one. */
let sketchSeq = 0;

/** Name for the chip a finished board will produce. */
export function nextSketchFileName(now: number = Date.now()): string {
	return `sketch-${now.toString(36)}-${sketchSeq++}.png`;
}

/**
 * Mark ONE image chip — identified by its exact filename — as board-drawn,
 * and hang the board's editable scene on it.
 *
 * The name argument is not a convenience. Matching on the `sketch-` prefix
 * (the original form) marked *every* so-named chip: a re-edit ran against
 * several chips at once and every later sketch re-flagged older ones. Exact
 * name + image kind keeps the call idempotent and single-target.
 *
 * `scene` is what makes the chip reopen as A0 instead of as a pasted copy of
 * A1: without it the board would mount its own exported PNG and every object
 * would be fused into one un-editable bitmap.
 */
export function markSketchChip<T extends { kind: "image" | "file"; name: string }>(
	chips: readonly T[],
	fileName: string,
	scene?: SketchScene | null,
): (T & { sketch?: boolean; sketchScene?: SketchScene })[] {
	return chips.map(c =>
		c.kind !== "file" && c.name === fileName ? { ...c, sketch: true, ...(scene ? { sketchScene: scene } : {}) } : c,
	);
}

/** Wire image parts for the staged chips, IN CHIP ORDER — the chip array's
 *  order IS the send order (drag-reorder works by moving chips in the state
 *  array; every send path projects the wire shape from it). The payload is
 *  the bare base64 (no data-URL prefix). One shared implementation for both
 *  composers: the session and welcome sends used to inline drifted copies
 *  of this filter/map (the welcome one guarded against an empty dataUrl,
 *  the session one didn't). */
export function attachmentImageParts(
	attachments: readonly { kind: "image" | "file"; dataUrl: string; mimeType: string }[],
): { type: "image"; data: string; mimeType: string }[] {
	return attachments
		.filter(a => a.kind !== "file" && a.dataUrl)
		.map(a => ({ type: "image" as const, data: a.dataUrl.split(",")[1] ?? "", mimeType: a.mimeType }));
}

/**
 * Video-file chips become native `video` parts instead of workspace refs.
 * A chip only qualifies when the desktop bridge
 * can read its filesystem path — a pasted blob has none and stays a file chip,
 * so the bytes are never silently dropped. `url` is a `file://` URL: the
 * transcript plays it and providers that take URLs consume it directly.
 */
export function attachmentVideoSelection(attachments: readonly ComposerAttachment[]): {
	chipIds: ReadonlySet<number>;
	parts: { type: "video"; mimeType: string; url: string }[];
} {
	const chipIds = new Set<number>();
	const parts: { type: "video"; mimeType: string; url: string }[] = [];
	const bridge = (window as unknown as { electronAPI?: { getDroppedFilePath?: (file: File) => string } }).electronAPI;
	for (const a of attachments) {
		if (a.kind !== "file" || !a.file || !a.mimeType.startsWith("video/")) continue;
		const path = bridge?.getDroppedFilePath?.(a.file) ?? "";
		if (!path) continue;
		chipIds.add(a.id);
		parts.push({ type: "video", mimeType: a.mimeType, url: fileUrlFromPath(path) });
	}
	return { chipIds, parts };
}

/** Non-image chips in chip order — the `uploadAttachmentFiles` input. */
export function attachmentFileChips<T extends { kind: "image" | "file" }>(attachments: readonly T[]): T[] {
	return attachments.filter(a => a.kind === "file");
}

/** Raw file handles for non-image chips, in chip order (the welcome
 *  submit's `files` list; the session composer uploads via fs.write). */
export function attachmentFiles(attachments: readonly { kind: "image" | "file"; file?: File }[]): File[] {
	return attachmentFileChips(attachments)
		.map(a => a.file)
		.filter((f): f is File => f !== undefined);
}

/** Drag-reorder: move chip `fromId` to the position of
 *  `toId`, everything else shifting by one. No-op (reference-stable) when
 *  either id is unknown or both are equal — the dnd-kit drag-end already
 *  filters same-target drops, this keeps the state layer honest too. */
export function reorderAttachmentChips<T extends { id: number }>(
	chips: readonly T[],
	fromId: number,
	toId: number,
): T[] {
	const from = chips.findIndex(c => c.id === fromId);
	const to = chips.findIndex(c => c.id === toId);
	if (from === -1 || to === -1 || from === to) return chips as T[];
	return arrayMove(chips as T[], from, to);
}

/** Draft-stash size ceiling for the chip payload, scenes included. The chips
 *  themselves are multi-MB base64 PNGs and localStorage is ~5MB, so a scene
 *  is only carried while the whole payload still fits; past that the scenes
 *  are dropped and the chips survive (a plain-image reopen beats losing the
 *  attachment to a quota error). */
const ATTACHMENT_DRAFT_BUDGET = 1_500_000;

/**
 * The chip stash payload: chips always, scenes when they fit.
 *
 * Scenes holding an imported picture are never stashed — such a scene carries
 * a second full-resolution base64 payload, so the only thing gained by
 * keeping it would be a quota error. Those chips come back from a draft as
 * flat images (the in-memory chip keeps its scene for the live session).
 */
/** One chip as it goes into the draft stash. Mirrors the fields
 *  `parseAttachmentDraft` reads back; `scene` is the optional board content. */
interface DraftChipPayload {
	dataUrl: string;
	mimeType: string;
	name: string;
	sketch?: boolean;
	scene?: SketchScene;
}

export function attachmentDraftPayload(attachments: readonly ComposerAttachment[]): string {
	const entries: DraftChipPayload[] = attachments.map(({ dataUrl, mimeType, name, sketch, sketchScene }) => {
		const base: DraftChipPayload = { dataUrl, mimeType, name, sketch };
		const keep = sketch === true && sketchScene !== undefined && !sceneHasImage(sketchScene);
		return keep ? { ...base, scene: sketchScene } : base;
	});
	const full = JSON.stringify(entries);
	if (full.length <= ATTACHMENT_DRAFT_BUDGET) return full;
	// Over budget: drop every scene rather than risk the whole write failing
	// on a quota error (which would take the chips with it).
	return JSON.stringify(entries.map(({ scene: _scene, ...rest }) => rest));
}

/**
 * Attachment intake (openchamber parity, generalized): paste/drop/pick any
 * file. Images become data-URL chips (front-resized, images.autoResize-
 * governed); other files become file chips whose bytes ride in the state
 * until send. The chips are the attachment half of the per-session draft:
 * use-draft-persistence stashes the payload under its own key, and a
 * session switch must bring the images back with the text.
 */
/** Structural clipboard shape: both React's synthetic event and the native
 *  CodeMirror DOM event satisfy it. */
export interface ComposerClipboardEvent {
	clipboardData: DataTransfer | null;
	preventDefault(): void;
}

/** Structural drag shape, same reason. */
export interface ComposerDragEvent {
	dataTransfer: DataTransfer | null;
	preventDefault(): void;
}

export function useAttachments(
	rpc: RpcClient,
	options: {
		/** Start the send-time upload when a file chip appears (session mode).
		 *  The draft composer has no session to send into yet and passes its
		 *  raw handles to the create flow instead, so it opts out. */
		stageFiles?: boolean;
	} = {},
): {
	attachments: ComposerAttachment[];
	setAttachments(next: ComposerAttachment[] | ((prev: ComposerAttachment[]) => ComposerAttachment[])): void;
	/** Resolves with the chips appended by this call — callers that mirror
	 *  the intake into the draft (paste-image mentions) need their final
	 *  names and order. */
	addFiles(files: File[]): Promise<ComposerAttachment[]>;
	/** File-menu "Add to chat": stage a workspace path as a chip and resolve
	 *  with its ordinal mention label; null when this intake has no session. */
	addWorkspaceFile(file: AddToChatFile): Promise<string | null>;
	onPaste(e: ComposerClipboardEvent): Promise<ComposerAttachment[]>;
	onDragOver(e: ComposerDragEvent): void;
	onDrop(e: ComposerDragEvent): Promise<ComposerAttachment[]>;
} {
	const { stageFiles = true } = options;
	const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
	// Mirror for name dedupe and the returned batch: the state updater runs
	// later, and the caller needs the appended chips as a value.
	const attachmentsRef = useRef(attachments);
	attachmentsRef.current = attachments;

	const addFiles = async (files: File[]): Promise<ComposerAttachment[]> => {
		if (files.length === 0) return [];
		const imgs = files.filter(f => f.type.startsWith("image/"));
		const others = files.filter(f => !f.type.startsWith("image/"));
		const autoResize = imgs.length > 0 ? await readAutoResizeImages(rpc) : false;
		const entries = await Promise.all([
			...imgs.map(async f => {
				const dataUrl = await readFileAsDataURL(f);
				const resized = autoResize ? await resizeImageDataUrl(dataUrl, f.type) : null;
				const finalDataUrl = resized?.dataUrl ?? dataUrl;
				// Measure the bytes that actually travel: the marker names the
				// resolution the model will process, not the original file's.
				const measured = await imageDataUrlSize(finalDataUrl);
				return {
					id: attachSeq++,
					kind: "image" as const,
					dataUrl: finalDataUrl,
					mimeType: resized?.mimeType ?? f.type,
					name: f.name,
					size: f.size,
					...(measured ? { width: measured.width, height: measured.height } : {}),
				};
			}),
			...others.map(f => ({
				id: attachSeq++,
				kind: "file" as const,
				dataUrl: "",
				mimeType: f.type || "application/octet-stream",
				name: f.name,
				size: f.size,
				file: f,
				// Start the upload with the chip, not with the send: a large file
				// then overlaps with the time the user spends writing. An unsent
				// chip leaves an unreferenced blob, which the blob GC reclaims.
				...(stageFiles ? { staged: uploadOneAttachment(rpc, f, f.name).catch(() => null) } : {}),
			})),
		]);
		// Dedupe against the staged chips AND within the batch: name-mention
		// tokens resolve by name (first match), so same-named chips would
		// all point at the first one.
		const taken = new Set(attachmentsRef.current.map(p => p.name));
		const named = entries.map(e => {
			const name = uniqueAttachmentName(e.name, taken);
			taken.add(name);
			return name === e.name ? e : { ...e, name };
		});
		setAttachments(prev => [...prev, ...named]);
		return named;
	};

	/** File-menu "Add to chat": stage a workspace path as a `file` chip. The
	 *  bytes stay on the daemon's disk (`sourcePath` → `attachment.putFile`),
	 *  so no read crosses the RPC frame and large files work unchanged. The
	 *  returned label is the chip's ordinal `@文件N` token — the same style the
	 *  chip's own mention button inserts. */
	const addWorkspaceFile = async (file: AddToChatFile): Promise<string | null> => {
		// The welcome skin stages chips into a draft it cannot upload from; it
		// registers no capability, so the menu never half-works there.
		if (!stageFiles) return null;
		const taken = new Set(attachmentsRef.current.map(p => p.name));
		const name = uniqueAttachmentName(file.name, taken);
		const ordinal = attachmentsRef.current.filter(a => a.kind === "file").length + 1;
		const chip: ComposerAttachment = {
			id: attachSeq++,
			kind: "file",
			dataUrl: "",
			// The daemon infers the real type from the path; the chip itself
			// only needs to stay out of the image branch.
			mimeType: "application/octet-stream",
			name,
			size: file.size ?? 0,
			sourcePath: file.path,
			staged: uploadOneAttachmentByPath(rpc, file.path, name).catch(() => null),
		};
		setAttachments(prev => [...prev, chip]);
		return ordinalMentionLabel("file", ordinal);
	};
	const addImageDataUrl = async (image: AddToChatImage): Promise<boolean> => {
		const added = await addFiles([dataUrlToFile(image.dataUrl, image.name)]);
		const first = added[0];
		if (!first) return false;
		if (image.scene) {
			setAttachments(prev => markSketchChip(prev, first.name, image.scene));
		}
		return true;
	};
	const addImageDataUrlRef = useRef(addImageDataUrl);
	addImageDataUrlRef.current = addImageDataUrl;
	useEffect(() => {
		return registerAddToChatImages(setAttachments, {
			addImageDataUrl: image => addImageDataUrlRef.current(image),
		});
	}, [setAttachments]);

	// Publish the capability to the file menu. Only this intake (session mode,
	// or the shared entry's intake while a session is live) may stage; the
	// effect withdraws on unmount so the menu cannot target a dead composer.
	// The key is this intake's own setter, the same one the draft half gets,
	// so a chip can never be staged here and referenced in another composer.
	const addWorkspaceFileRef = useRef(addWorkspaceFile);
	addWorkspaceFileRef.current = addWorkspaceFile;
	useEffect(() => {
		if (!stageFiles) return;
		return registerAddToChatFiles(setAttachments, {
			addWorkspaceFile: file => addWorkspaceFileRef.current(file),
		});
	}, [stageFiles, setAttachments]);

	const onPaste = (e: ComposerClipboardEvent): Promise<ComposerAttachment[]> => {
		// Any pasted file (image or not) becomes a chip; plain text is left
		// to the editor / long-paste gate.
		const files = [...(e.clipboardData?.items ?? [])]
			.filter(i => i.kind === "file")
			.map(i => i.getAsFile())
			.filter((f): f is File => f !== null);
		if (files.length === 0) return Promise.resolve([]);
		e.preventDefault();
		return addFiles(files);
	};

	const onDragOver = (e: ComposerDragEvent): void => {
		// Allow the drop: without a preventDefault on dragover the browser
		// never fires drop on the editor (files dragged from the OS would
		// navigate the window instead of attaching).
		if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
	};

	const onDrop = (e: ComposerDragEvent): Promise<ComposerAttachment[]> => {
		const files = [...(e.dataTransfer?.files ?? [])];
		// Full-type parity: a non-image drop used to be ignored (and the
		// browser default — opening the file — was never suppressed).
		if (files.length === 0) return Promise.resolve([]);
		e.preventDefault();
		return addFiles(files);
	};

	return { attachments, setAttachments, addFiles, addWorkspaceFile, onPaste, onDragOver, onDrop };
}
