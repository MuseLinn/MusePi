import { Markdown, t } from "@musepi/client-core";
import { Check as CheckIconData, Copy as CopyIconData } from "lucide";
import { Loader } from "lucide-react";
import { MorphIcon } from "morphicons/react";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { assertCanvasHasContent } from "../lib/rasterize";
import { Icon } from "@musepi/client-ui-primitives";
import { DialogFrame } from "@musepi/client-ui-primitives";

/**
 * 保存为图片 export dialog: a LIVE preview of the message card with three
 * style options (title / border / watermark) applied WYSIWYG, and a copy
 * button that rasterizes the preview DOM (modern-screenshot, scale 2 —
 * same pipeline the old one-shot export used) and pushes the PNG to the
 * clipboard. The copy button morphs Copy → ✓ (morphicons) once the write
 * lands; the transcript row's save button is now just the dialog trigger.
 *
 * The preview card IS the export source, so what you see is what you get —
 * including the watermark, which must sit INSIDE the captured node.
 */
export function SaveImageDialog({
	open,
	onClose,
	text,
}: {
	open: boolean;
	onClose(): void;
	/** Markdown source of the message being exported. */
	text: string;
}): ReactNode {
	const [title, setTitle] = useState("");
	const [border, setBorder] = useState(false);
	const [watermark, setWatermark] = useState(false);
	const [watermarkText, setWatermarkText] = useState("MusePi");
	const [busy, setBusy] = useState(false);
	const [copied, setCopied] = useState(false);
	const cardRef = useRef<HTMLDivElement | null>(null);

	// Fresh transient state every time the dialog opens.
	useEffect(() => {
		if (open) {
			setBusy(false);
			setCopied(false);
		}
	}, [open]);

	const copy = async (): Promise<void> => {
		const card = cardRef.current;
		if (!card || busy) return;
		setBusy(true);
		try {
			// Dynamic import on purpose: the rasterizer is a large dependency
			// pulled in only when someone actually exports a message, so it
			// stays out of the main bundle. The same module backs the widget
			// card's copy/download, so both paths render identically.
			//
			// The canvas is handed back directly rather than as a data URL:
			// `fetch(data:)` needs `data:` in connect-src, which the app's CSP
			// does not allow — that fetch was rejected, the catch below
			// swallowed it, and the button silently did nothing.
			const { domToCanvas } = await import("modern-screenshot");
			const bg = getComputedStyle(card).backgroundColor || "#ffffff";
			const canvas = await domToCanvas(card, {
				scale: 2,
				backgroundColor: bg,
				font: {},
				features: { removeControlCharacter: true, fixSvgXmlDecode: true },
			});
			assertCanvasHasContent(canvas);
			const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
			if (!blob) throw new Error("canvas produced no blob");
			await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
			setCopied(true);
			setTimeout(() => setCopied(false), 1500);
		} catch (err) {
			// Surface the reason through the shared toast channel. Swallowing it
			// is what made a CSP-blocked fetch read as "the button is broken"
			// for a whole release — the user saw nothing, not even in console.
			const detail = err instanceof Error ? err.message : String(err);
			window.dispatchEvent(
				new CustomEvent("musepi-gui-toast", { detail: `${t("settings.copyImageFailed")}: ${detail}` }),
			);
		} finally {
			setBusy(false);
		}
	};

	return (
		<DialogFrame open={open} onClose={onClose} label={t("settings.saveImage")} className="gui-saveimg-dialog">
			<div className="gui-saveimg-head">
				<span className="gui-saveimg-title">{t("settings.saveImage")}</span>
				<button type="button" className="gui-tool-btn" onClick={onClose} aria-label={t("settings.close")}>
					<Icon name="close" className="h-4 w-4" />
				</button>
			</div>
			<div className="gui-saveimg-body">
				<div className="gui-saveimg-preview">
					<div ref={cardRef} className={`gui-saveimg-card${border ? " gui-saveimg-card--border" : ""}`}>
						{title.trim() && <div className="gui-saveimg-card-title">{title.trim()}</div>}
						<div className="gui-saveimg-card-md">
							<Markdown text={text} />
						</div>
						{watermark && watermarkText.trim() && (
							<div className="gui-saveimg-card-wm">{watermarkText.trim()}</div>
						)}
					</div>
				</div>
				<div className="gui-saveimg-options">
					<label className="gui-saveimg-opt">
						<span>{t("settings.title")}</span>
						<input
							type="text"
							className="gui-task-input gui-saveimg-input"
							value={title}
							onChange={e => setTitle(e.target.value)}
							placeholder={t("settings.imageTitlePlaceholder")}
						/>
					</label>
					<label className="gui-saveimg-opt gui-saveimg-opt--toggle">
						<input type="checkbox" checked={border} onChange={e => setBorder(e.target.checked)} />
						<span>{t("settings.border")}</span>
					</label>
					<label className="gui-saveimg-opt gui-saveimg-opt--toggle">
						<input type="checkbox" checked={watermark} onChange={e => setWatermark(e.target.checked)} />
						<span>{t("settings.watermark")}</span>
					</label>
					<input
						type="text"
						className="gui-task-input gui-saveimg-input"
						value={watermarkText}
						disabled={!watermark}
						onChange={e => setWatermarkText(e.target.value)}
						placeholder={t("settings.imageWatermarkPlaceholder")}
					/>
					<button
						type="button"
						className="gui-btn gui-btn-primary gui-saveimg-copy"
						onClick={() => void copy()}
						disabled={busy}
						title={t("settings.copyImage")}
					>
						{busy ? (
							<Loader size={13} className="gui-spin" />
						) : (
							<MorphIcon icon={copied ? CheckIconData : CopyIconData} size={13} spring="snappy" />
						)}
						<span>
							{busy ? t("settings.savingImage") : copied ? t("settings.copied") : t("settings.copyImage")}
						</span>
					</button>
				</div>
			</div>
		</DialogFrame>
	);
}
