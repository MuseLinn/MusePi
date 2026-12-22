import { canOpenFileInPanel, openFileInPanel } from "../lib/open-file-panel.js";

export interface ImageActionItem {
	src: string;
	alt?: string;
	/** Local filesystem path when the image originated from disk (enables "Open in tab"). */
	localPath?: string;
}

/** True when this image can be opened in the host's right-side preview panel tab. */
export function canOpenImageInTab(item: ImageActionItem): boolean {
	return Boolean(item.localPath && canOpenFileInPanel());
}

/** Open a local image inside the host's right-side file preview panel tab. */
export async function openImageItemInTab(item: ImageActionItem): Promise<boolean> {
	if (!item.localPath || !canOpenFileInPanel()) return false;
	const result = await openFileInPanel(item.localPath, { pin: true });
	return result.ok;
}

function fileExtensionForMime(mime: string): string {
	if (mime.includes("jpeg")) return "jpg";
	if (mime.includes("webp")) return "webp";
	if (mime.includes("gif")) return "gif";
	if (mime.includes("svg")) return "svg";
	return "png";
}

function timestampSuffix(): string {
	const d = new Date();
	const p2 = (n: number): string => String(n).padStart(2, "0");
	return `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
}

/**
 * Download an image src (data URL, blob URL, or remote URL) with a mime-matched
 * filename. Falls back to opening the source in a new tab if fetching fails.
 */
export function downloadImageItem(item: ImageActionItem): void {
	void (async () => {
		try {
			const res = await fetch(item.src);
			const blob = await res.blob();
			const ext = fileExtensionForMime(blob.type);
			const url = URL.createObjectURL(blob);
			const a = document.createElement("a");
			a.href = url;
			a.download = `musepi-image-${timestampSuffix()}.${ext}`;
			a.click();
			setTimeout(() => URL.revokeObjectURL(url), 4000);
		} catch {
			window.open(item.src, "_blank");
		}
	})();
}

/** Convert an arbitrary image blob to `image/png` so `ClipboardItem` succeeds across formats. */
async function blobToPng(blob: Blob): Promise<Blob> {
	if (blob.type === "image/png") return blob;
	const url = URL.createObjectURL(blob);
	try {
		const img = await new Promise<HTMLImageElement>((resolve, reject) => {
			const el = new Image();
			el.onload = () => resolve(el);
			el.onerror = () => reject(new Error("Image decode failed"));
			el.src = url;
		});
		const canvas = document.createElement("canvas");
		canvas.width = img.naturalWidth || img.width;
		canvas.height = img.naturalHeight || img.height;
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error("Canvas context unavailable");
		ctx.drawImage(img, 0, 0);
		return await new Promise<Blob>((resolve, reject) => {
			canvas.toBlob(out => {
				if (out) resolve(out);
				else reject(new Error("PNG encode failed"));
			}, "image/png");
		});
	} finally {
		URL.revokeObjectURL(url);
	}
}

/** Copy an image to the system clipboard as PNG. Returns `true` on success. */
export async function copyImageItem(item: ImageActionItem): Promise<boolean> {
	try {
		if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) return false;
		const res = await fetch(item.src);
		const blob = await res.blob();
		const png = await blobToPng(blob);
		await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
		return true;
	} catch {
		return false;
	}
}
