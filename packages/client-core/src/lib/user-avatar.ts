/**
 * Chat-bubble avatar source (设置 → Git → 用户头像来源), shared by the
 * settings control and every mounted bubble.
 *
 * The bubble renders once per message row, so it reads these keys
 * synchronously instead of asking the daemon; one reader/writer per key keeps
 * the two surfaces from drifting, and a same-window event is required because
 * `storage` does not fire in the window that wrote it. Mirrors `git-prefs.ts`.
 */

export const USER_AVATAR_URL_KEY = "musepi-gui-user-avatar";
export const USER_AVATAR_CUSTOM_KEY = "musepi-gui-user-avatar-custom";
export const USER_AVATAR_MODE_KEY = "musepi-gui-user-avatar-mode";

/** Fired after the source mode or the GitHub/custom picture changes. `omp-` is the
 *  pre-rename alias, kept dispatched so an out-of-tree listener still hears it. */
export const USER_AVATAR_EVENT = "musepi-user-avatar-changed";
/** @deprecated Pre-rename alias. Dispatched for compatibility only. */
const LEGACY_USER_AVATAR_EVENT = "omp-avatar-changed";

/** Strict raster data-URL gate for custom uploaded avatars (bounded to 180 KiB). */
const MAX_CUSTOM_AVATAR_DATA_URL_LENGTH = 180 * 1024;
const CUSTOM_AVATAR_DATA_URL_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

/** `auto` = GitHub photo → custom upload → identity pixel face → initial;
 *  `github` = linked GitHub photo; `custom` = user-uploaded 128×128 image;
 *  `punk` = the user-chosen pixel face; `initial` = the letter chip only. */
export type UserAvatarMode = "auto" | "github" | "custom" | "punk" | "initial";

export interface UserAvatarPrefs {
	mode: UserAvatarMode;
	url: string | null;
}

const VALID_AVATAR_MODES: ReadonlySet<string> = new Set(["auto", "github", "custom", "punk", "initial"]);

/**
 * Stored source, normalised: a missing, unknown, or corrupt value reads as
 * `auto`, so the settings control never mounts with no segment selected.
 */
export function readUserAvatarMode(): UserAvatarMode {
	try {
		const stored = localStorage.getItem(USER_AVATAR_MODE_KEY);
		return stored && VALID_AVATAR_MODES.has(stored) ? (stored as UserAvatarMode) : "auto";
	} catch {
		return "auto";
	}
}

/** Read the synced GitHub avatar URL, if linked. */
export function readGithubAvatarUrl(): string | null {
	try {
		return localStorage.getItem(USER_AVATAR_URL_KEY) || null;
	} catch {
		return null;
	}
}

/** Read the user-uploaded custom avatar data URL, validated for safety and size. */
export function readCustomAvatarUrl(): string | null {
	try {
		const stored = localStorage.getItem(USER_AVATAR_CUSTOM_KEY);
		if (!stored || stored.length > MAX_CUSTOM_AVATAR_DATA_URL_LENGTH) return null;
		return CUSTOM_AVATAR_DATA_URL_RE.test(stored) ? stored : null;
	} catch {
		return null;
	}
}

/** Both keys in one read — resolves the active image URL for the current mode
 *  so mounted avatar consumers render GitHub or custom uploads directly. */
export function readUserAvatarPrefs(): UserAvatarPrefs {
	try {
		const mode = readUserAvatarMode();
		const githubUrl = readGithubAvatarUrl();
		const customUrl = readCustomAvatarUrl();
		const url =
			mode === "custom"
				? customUrl
				: mode === "github"
					? githubUrl
					: mode === "auto"
						? (githubUrl ?? customUrl)
						: githubUrl;
		return { mode, url };
	} catch {
		return { mode: "auto", url: null };
	}
}

/** Broadcast both spellings: `musepi-` is canonical, `omp-` is the alias. */
export function dispatchUserAvatarChanged(): void {
	window.dispatchEvent(new CustomEvent(USER_AVATAR_EVENT));
	window.dispatchEvent(new CustomEvent(LEGACY_USER_AVATAR_EVENT));
}

export function writeUserAvatarMode(mode: UserAvatarMode): void {
	try {
		localStorage.setItem(USER_AVATAR_MODE_KEY, mode);
	} catch {
		// storage unavailable — the in-memory state still drives this render
	}
	dispatchUserAvatarChanged();
}

/** Persist or clear a user-uploaded custom avatar data URL and broadcast. */
export function writeCustomAvatarUrl(dataUrl: string | null): void {
	let changed = false;
	try {
		const previous = localStorage.getItem(USER_AVATAR_CUSTOM_KEY);
		if (dataUrl) {
			if (dataUrl.length > MAX_CUSTOM_AVATAR_DATA_URL_LENGTH || !CUSTOM_AVATAR_DATA_URL_RE.test(dataUrl)) {
				throw new Error("Invalid avatar image data URL");
			}
			if (previous !== dataUrl) {
				localStorage.setItem(USER_AVATAR_CUSTOM_KEY, dataUrl);
				changed = true;
			}
		} else if (previous !== null) {
			localStorage.removeItem(USER_AVATAR_CUSTOM_KEY);
			changed = true;
		}
	} catch (err) {
		if (err instanceof Error && err.message === "Invalid avatar image data URL") throw err;
		// storage unavailable — nothing to publish
	}
	if (changed) dispatchUserAvatarChanged();
}

/**
 * Center-crop and resize an uploaded image file once via an offscreen `<canvas>`
 * (zero continuous rAF) into a compact `size × size` WebP (or PNG fallback)
 * data URL ready for local persistence.
 */
export async function resizeAvatarImageToDataUrl(file: Blob, size = 128): Promise<string> {
	const rawDataUrl = await new Promise<string>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			if (typeof reader.result === "string") resolve(reader.result);
			else reject(new Error("Failed to read image file"));
		};
		reader.onerror = () => reject(new Error("Failed to read image file"));
		reader.readAsDataURL(file);
	});
	const img = await new Promise<HTMLImageElement>((resolve, reject) => {
		const el = new Image();
		el.onload = () => resolve(el);
		el.onerror = () => reject(new Error("Unsupported or corrupt image"));
		el.src = rawDataUrl;
	});
	const width = img.naturalWidth || img.width;
	const height = img.naturalHeight || img.height;
	if (!width || !height) throw new Error("Image has zero dimensions");
	const side = Math.min(width, height);
	const sx = Math.floor((width - side) / 2);
	const sy = Math.floor((height - side) / 2);
	const canvas = document.createElement("canvas");
	canvas.width = size;
	canvas.height = size;
	const ctx = canvas.getContext("2d");
	if (!ctx) throw new Error("Canvas 2D context unavailable");
	ctx.imageSmoothingEnabled = true;
	ctx.imageSmoothingQuality = "high";
	ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
	let encoded = canvas.toDataURL("image/webp", 0.86);
	if (!encoded.startsWith("data:image/webp;base64,")) {
		encoded = canvas.toDataURL("image/png");
	}
	if (encoded.length > MAX_CUSTOM_AVATAR_DATA_URL_LENGTH || !CUSTOM_AVATAR_DATA_URL_RE.test(encoded)) {
		encoded = canvas.toDataURL("image/jpeg", 0.82);
	}
	return encoded;
}

/**
 * Publish the GitHub avatar to the chat bubbles. They read the key
 * synchronously and re-render on {@link USER_AVATAR_EVENT}, so writing
 * storage alone leaves every mounted bubble — and every bubble until the next
 * unrelated re-render — on the previous picture. Connecting, disabling, and
 * logging out all land here.
 *
 * The event fires only on a real change: the settings tab refreshes auth on
 * every open, and a needless broadcast re-renders the whole transcript.
 */
export function syncUserAvatarUrl(url: string | null): void {
	let changed = false;
	try {
		const previous = localStorage.getItem(USER_AVATAR_URL_KEY);
		if (url) {
			if (previous !== url) {
				localStorage.setItem(USER_AVATAR_URL_KEY, url);
				changed = true;
			}
		} else if (previous !== null) {
			localStorage.removeItem(USER_AVATAR_URL_KEY);
			changed = true;
		}
	} catch {
		// storage unavailable — nothing to publish
	}
	if (changed) dispatchUserAvatarChanged();
}

/** Subscribe to changes: the same-window event plus `storage` for other
 *  windows. Returns the unsubscribe handle. */
export function onUserAvatarChanged(listener: () => void): () => void {
	const onStorage = (event: StorageEvent): void => {
		if (
			!event.key ||
			event.key === USER_AVATAR_URL_KEY ||
			event.key === USER_AVATAR_CUSTOM_KEY ||
			event.key === USER_AVATAR_MODE_KEY
		) {
			listener();
		}
	};
	window.addEventListener(USER_AVATAR_EVENT, listener);
	window.addEventListener("storage", onStorage);
	return () => {
		window.removeEventListener(USER_AVATAR_EVENT, listener);
		window.removeEventListener("storage", onStorage);
	};
}
