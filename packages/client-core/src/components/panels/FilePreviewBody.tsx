/**
 * The file panel's preview body, one renderer per preview kind. Kept apart from
 * `FilePanel` so a preview can be rendered (and tested) without the tree, the
 * RPC or the selection state that produced it.
 */
import type { ReactNode } from "react";
import { t } from "../../i18n/index.js";
import type { FilePreviewResult } from "../../lib/file-preview";
import { Markdown } from "../transcript/Markdown";

export interface FilePreviewBodyProps {
	preview: FilePreviewResult;
	/** Show line-number gutter on text previews (default false when omitted by legacy callers). */
	showLineNumbers?: boolean;
	/** Render markdown text previews using the shared Markdown renderer. */
	markdownPreview?: boolean;
	/** Optional base path for relative asset resolution inside Markdown previews. */
	basePath?: string;
}

export function FilePreviewBody({
	preview,
	showLineNumbers = false,
	markdownPreview = false,
	basePath,
}: FilePreviewBodyProps): ReactNode {
	if (preview.kind === "error") {
		// A path that vanished between the tree read and the preview read is a
		// normal staleness case on a phone; the raw ENOENT is not user copy.
		const missing = /ENOENT|no such file/i.test(preview.message);
		return <p className="sh-panel-error">{missing ? t("peer.fileUnavailable") : preview.message}</p>;
	}
	if (preview.kind === "text") {
		if (markdownPreview) {
			return (
				<>
					<div
						className="sh-files-preview-md"
						style={{ padding: "8px 12px", overflowY: "auto", overflowX: "clip" }}
					>
						<Markdown text={preview.text} basePath={basePath} repair="off" />
					</div>
					{preview.truncated && <p className="sh-panel-muted">{t("peer.previewTruncated")}</p>}
				</>
			);
		}
		if (showLineNumbers) {
			const lines = preview.text.split(/\r?\n/);
			const gutterWidth = `${Math.max(2, String(lines.length).length) + 1}ch`;
			return (
				<>
					<div
						className="sh-files-preview-text sh-files-preview-numbered"
						data-line-numbers="true"
						style={{
							overflowX: "auto",
							overflowY: "auto",
							fontFamily: "var(--font-mono, monospace)",
							fontSize: 12,
						}}
					>
						{lines.map((line, idx) => (
							<div key={idx} style={{ display: "flex", alignItems: "baseline", gap: 10, minHeight: "1.45em" }}>
								<span
									aria-hidden="true"
									style={{
										width: gutterWidth,
										flexShrink: 0,
										textAlign: "right",
										opacity: 0.45,
										userSelect: "none",
										fontVariantNumeric: "tabular-nums",
									}}
								>
									{idx + 1}
								</span>
								<span style={{ whiteSpace: "pre" }}>{line.length > 0 ? line : " "}</span>
							</div>
						))}
					</div>
					{preview.truncated && <p className="sh-panel-muted">{t("peer.previewTruncated")}</p>}
				</>
			);
		}
		return (
			<>
				<pre className="sh-files-preview-text">{preview.text}</pre>
				{preview.truncated && <p className="sh-panel-muted">{t("peer.previewTruncated")}</p>}
			</>
		);
	}
	if (preview.kind === "image") {
		return <img className="sh-files-preview-image" src={preview.url} alt={preview.name} />;
	}
	if (preview.kind === "audio") {
		return <audio className="sh-files-preview-media" src={preview.url} controls preload="metadata" />;
	}
	if (preview.kind === "video") {
		return <video className="sh-files-preview-media" src={preview.url} controls playsInline preload="metadata" />;
	}
	return (
		<div className="sh-files-preview-binary">
			<p className="sh-panel-muted">{t("peer.previewBinary.info", { mime: preview.mime || "—" })}</p>
			<a className="sh-btn" href={preview.url} download={preview.name}>
				{t("settings.download")}
			</a>
		</div>
	);
}
