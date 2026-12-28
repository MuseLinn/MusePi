import type { OfficeQuoteAnchor, PdfQuoteAnchor } from "@musepi/pi-wire";
import type { EditorHistoryDirection, EditorLocation } from "./editor-navigation";

function shellPlatform(): string {
	if (typeof window === "undefined" || !("electronAPI" in window)) return "";
	const api = (window as unknown as { electronAPI?: { platform?: string } }).electronAPI;
	return (api?.platform ?? "").toLowerCase();
}

/** The file surface keeps its persisted id while its renderer is plugin-owned. */
export const FILE_WORKSPACE_SURFACE = "files";
export const FILE_WORKSPACE_SLOT = "panel.tab.files";

export interface WorkspaceEntry {
	name: string;
	path: string;
	isDir: boolean;
	/** The entry itself is a symbolic link. A directory link reports `isDir`
	 *  when the daemon could follow it inside the workspace. */
	isSymlink?: boolean;
	/** Raw link target text as stored on disk, for the row tooltip. */
	linkTarget?: string;
	size: number;
	mtime: number;
	depth: number;
}

export interface FilePreviewOpenRequest {
	path: string;
	nonce: number;
	pdf?: PdfQuoteAnchor;
	office?: OfficeQuoteAnchor;
	imageAnnotationId?: string;
	quote?: string;
	line?: number;
	column?: number;
	pin?: boolean;
}

export interface FilePreviewBuffer {
	text: string;
	saved: string;
}

/** Host-owned draft lifecycle. The plugin must never bundle a second cache. */
export interface FilePreviewBufferStore {
	get(path: string): FilePreviewBuffer | undefined;
	set(path: string, buffer: FilePreviewBuffer): void;
	delete(path: string): void;
	stash(path: string, buffer: FilePreviewBuffer): void;
	restore(path: string): FilePreviewBuffer | null;
	discard(cwd: string, path: string): void;
}

/** Strip a URL-style leading slash before a Windows drive letter (`/D:/...` → `D:/...`). */
function stripLeadingWindowsDriveSlash(path: string): string {
	return /^\/[A-Za-z]:[\\/]/.test(path) ? path.slice(1) : path;
}

/** Monaco and file tabs can spell the same Windows path with different slash
 * directions and drive-letter casing. Cache identity must not depend on either. */
function filePreviewBufferKey(path: string): string {
	const normalized = stripLeadingWindowsDriveSlash(path).replace(/\\/g, "/");
	return /^[A-Za-z]:\//.test(normalized) ? `${normalized.charAt(0).toLowerCase()}${normalized.slice(1)}` : normalized;
}

/** Resolve tree-relative paths without treating Windows or UNC absolute paths
 * as workspace children. Preview state and the unsaved cache use this form. */
export function resolveFilePreviewPath(cwd: string, path: string): string {
	const trimmed = stripLeadingWindowsDriveSlash(path.trim());
	if (isInlineImagePreviewPath(trimmed)) return trimmed;
	if (trimmed.startsWith("/") || trimmed.startsWith("\\\\") || /^[A-Za-z]:[\\/]/.test(trimmed)) return trimmed;
	const rel = trimmed.replace(/^(?:\.[\\/])+/, "");
	const windowsCwd = /^[A-Za-z]:[\\/]/.test(cwd) || cwd.startsWith("\\\\");
	const sep = windowsCwd ? "\\" : "/";
	const normalizedRel = windowsCwd ? rel.replace(/\//g, "\\") : rel;
	return `${cwd.replace(/[\\/]+$/, "")}${sep}${normalizedRel}`;
}

/**
 * Absolute path for OS-level file actions (copy path, open with). Tree paths
 * are POSIX-style while a Windows cwd is native; join them with the host's
 * separator so Explorer and the clipboard receive one canonical path.
 */
export function resolveNativeFilePath(cwd: string, path: string): string {
	const absolute = resolveFilePreviewPath(cwd, path);
	if (shellPlatform() !== "win32" && !/^[A-Za-z]:[\\/]/.test(cwd) && !cwd.startsWith("\\\\")) return absolute;
	const normalized = absolute.replace(/\//g, "\\");
	return normalized.startsWith("\\\\") ? `\\\\${normalized.slice(2)}` : normalized;
}

/**
 * Canonical URL for a local file preview in the managed browser. The main
 * process serves `musepi-file://localhost/<path>` from the managed partition;
 * Windows drive paths need the leading slash so its URL parser can strip it
 * before `pathToFileURL`.
 */
export function panelBrowserPreviewUrl(absolutePath: string): string {
	const normalized = absolutePath.replace(/\\/g, "/");
	return `musepi-file://localhost${encodeURI(normalized.startsWith("/") ? normalized : `/${normalized}`)}`;
}

/** fs.write accepts workspace-relative paths only. Monaco normalizes Windows
 * paths to lowercase drive letters and backslashes, so compare Windows roots
 * case-insensitively and return slash-separated paths to the daemon. Paths
 * outside the workspace stay absolute and are rejected by the file service. */
export function filePreviewWorkspacePath(cwd: string, path: string): string {
	if (isInlineImagePreviewPath(path)) return path;
	const root = cwd.replace(/\\/g, "/").replace(/\/+$/, "");
	const candidate = stripLeadingWindowsDriveSlash(path).replace(/\\/g, "/");
	const prefix = `${root}/`;
	const windows = /^[A-Za-z]:[\\/]/.test(cwd) || cwd.startsWith("\\\\");
	const inside = windows ? candidate.toLowerCase().startsWith(prefix.toLowerCase()) : candidate.startsWith(prefix);
	return inside ? candidate.slice(prefix.length) : stripLeadingWindowsDriveSlash(path);
}

/** Compare canonical workspace-relative paths, including Windows drive case. */
export function filePreviewPathEquals(cwd: string, left: string, right: string): boolean {
	const a = filePreviewWorkspacePath(cwd, left);
	const b = filePreviewWorkspacePath(cwd, right);
	const windows = /^[A-Za-z]:[\\/]/.test(cwd) || cwd.startsWith("\\\\");
	return windows ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export function createFilePreviewBufferStore(): FilePreviewBufferStore {
	const unsaved = new Map<string, FilePreviewBuffer>();
	const discarded = new Set<string>();
	return {
		get(path) {
			return unsaved.get(filePreviewBufferKey(path));
		},
		set(path, buffer) {
			unsaved.set(filePreviewBufferKey(path), buffer);
		},
		delete(path) {
			unsaved.delete(filePreviewBufferKey(path));
		},
		stash(path, buffer) {
			if (buffer.text !== buffer.saved && !discarded.has(filePreviewBufferKey(path))) {
				unsaved.set(filePreviewBufferKey(path), buffer);
			}
		},
		restore(path) {
			discarded.delete(filePreviewBufferKey(path));
			return unsaved.get(filePreviewBufferKey(path)) ?? null;
		},
		discard(cwd, path) {
			const absolute = resolveFilePreviewPath(cwd, path);
			unsaved.delete(filePreviewBufferKey(absolute));
			discarded.add(filePreviewBufferKey(absolute));
		},
	};
}

/** The desktop host's single draft owner, shared by every file-plugin mount. */
export const filePreviewBuffers = createFilePreviewBufferStore();

/** Compatibility entry for non-component hosts and focused contract tests. */
export function discardFilePreviewBuffer(cwd: string, path: string): void {
	filePreviewBuffers.discard(cwd, path);
}

export function stashFilePreviewBuffer(path: string, buffer: FilePreviewBuffer): void {
	filePreviewBuffers.stash(path, buffer);
}

export function restoreFilePreviewBuffer(path: string): FilePreviewBuffer | null {
	return filePreviewBuffers.restore(path);
}

/** Host operations supplied to panel.tab.files. All state remains in the host;
 * the compiled plugin receives this object through SlotComponentMount. */
export interface FileWorkspaceHost {
	buffers: FilePreviewBufferStore;
	openRequest: FilePreviewOpenRequest | null;
	openFile(path: string, name: string, options: { pin: boolean; newTab?: boolean }): void;
	setDirty(path: string, dirty: boolean): void;
	closeTab(id: string): void;
	onNewSession?(text: string): void;
	canNavigateBack: boolean;
	canNavigateForward: boolean;
	navigateHistory(direction: EditorHistoryDirection): EditorLocation | null;
	onEditorNavigate(source: EditorLocation, target: EditorLocation): void;
	onEditorPositionChange(location: EditorLocation): void;
}

export const INLINE_IMAGE_PREVIEW_PREFIX = "musepi-image://";
const INLINE_IMAGE_STORAGE_KEY = "musepi-inline-image-previews";
const INLINE_IMAGE_STORAGE_MAX_CHARS = 1_500_000;

export interface InlineImagePreview {
	src: string;
	name: string;
}

const inlineImagePreviews = new Map<string, InlineImagePreview>();
const inlineImagePathBySrc = new Map<string, string>();
let inlineImageSeq = 0;
let inlineImageHydrated = false;

function hydrateInlineImagePreviews(): void {
	if (inlineImageHydrated || typeof sessionStorage === "undefined") return;
	inlineImageHydrated = true;
	try {
		const raw = sessionStorage.getItem(INLINE_IMAGE_STORAGE_KEY);
		if (!raw) return;
		const parsed = JSON.parse(raw) as Array<[string, InlineImagePreview]>;
		if (!Array.isArray(parsed)) return;
		for (const [path, entry] of parsed) {
			if (typeof path !== "string" || typeof entry?.src !== "string" || typeof entry?.name !== "string") continue;
			inlineImagePreviews.set(path, entry);
			inlineImagePathBySrc.set(entry.src, path);
			const match = /^musepi-image:\/\/(\d+)\//.exec(path);
			if (match) inlineImageSeq = Math.max(inlineImageSeq, Number(match[1]) || 0);
		}
	} catch {
		// Ignore storage read failures.
	}
}

function persistInlineImagePreviews(): void {
	if (typeof sessionStorage === "undefined") return;
	try {
		const entries: Array<[string, InlineImagePreview]> = [];
		let budget = INLINE_IMAGE_STORAGE_MAX_CHARS;
		for (const entry of Array.from(inlineImagePreviews.entries()).reverse()) {
			const cost = entry[0].length + entry[1].src.length + entry[1].name.length;
			if (cost > budget) continue;
			budget -= cost;
			entries.push(entry);
		}
		entries.reverse();
		sessionStorage.setItem(INLINE_IMAGE_STORAGE_KEY, JSON.stringify(entries));
	} catch {
		// Ignore quota errors cleanly.
	}
}

export function isInlineImagePreviewPath(path: string): boolean {
	return path.startsWith(INLINE_IMAGE_PREVIEW_PREFIX);
}

/** Register an in-memory transcript image (data:/blob:/http:) under a stable
 *  virtual file-tab path so clicking it opens in the right-side FilePane tab. */
export function registerInlineImagePreview(src: string, name?: string): string {
	hydrateInlineImagePreviews();
	const existing = inlineImagePathBySrc.get(src);
	if (existing && inlineImagePreviews.has(existing)) return existing;
	const clean = (name?.trim() || "image.png").replace(/[\\/:*?"<>|]+/g, "_");
	const fileName = /\.[a-z0-9]{2,5}$/i.test(clean) ? clean : `${clean.slice(0, 36)}.png`;
	const path = `${INLINE_IMAGE_PREVIEW_PREFIX}${++inlineImageSeq}/${fileName}`;
	inlineImagePreviews.set(path, { src, name: fileName });
	inlineImagePathBySrc.set(src, path);
	if (inlineImagePreviews.size > 120) {
		const oldest = inlineImagePreviews.keys().next().value;
		if (oldest) {
			const entry = inlineImagePreviews.get(oldest);
			if (entry) inlineImagePathBySrc.delete(entry.src);
			inlineImagePreviews.delete(oldest);
		}
	}
	persistInlineImagePreviews();
	return path;
}

export function getInlineImagePreview(path: string): InlineImagePreview | null {
	hydrateInlineImagePreviews();
	return inlineImagePreviews.get(path) ?? null;
}
