import { createPortal } from "react-dom";
import type { MentionPreview, ReferencePopPreview } from "./composer-editor-types";

export interface MentionPop {
	name: string;
	preview?: MentionPreview;
	reference?: ReferencePopPreview;
	x: number;
	y: number;
}

/** Display-only hover card for a resolved mention token or plugin/rule/session
 *  reference chip. Portaled because the editor's scroll container would clip a
 *  nested card. */
export function ComposerMentionPop({ pop }: { pop: MentionPop }): ReturnType<typeof createPortal> {
	if (pop.reference) {
		const { title, badge, subtitle, description, kind } = pop.reference;
		const left = typeof window === "undefined" ? pop.x : Math.max(12, Math.min(pop.x, window.innerWidth - 352));
		return createPortal(
			<div
				className={`gui-mention-pop gui-mention-pop--rich gui-mention-pop--${kind}`}
				style={{ left: `${left}px`, top: `${pop.y - 8}px` }}
				aria-hidden
			>
				<div className="gui-mention-pop-head">
					<span className="gui-mention-pop-name">{title}</span>
					{badge ? <span className="gui-mention-pop-badge">{badge}</span> : null}
				</div>
				{subtitle ? <div className="gui-mention-pop-sub">{subtitle}</div> : null}
				{description ? <div className="gui-mention-pop-desc">{description}</div> : null}
			</div>,
			document.body,
		);
	}
	const preview = pop.preview;
	if (!preview) return createPortal(null, document.body);
	return createPortal(
		<div className="gui-mention-pop" style={{ left: `${pop.x}px`, top: `${pop.y - 8}px` }} aria-hidden>
			{preview.kind === "image" && preview.dataUrl ? (
				<img className="gui-mention-pop-thumb" src={preview.dataUrl} alt="" draggable={false} />
			) : null}
			<span className="gui-mention-pop-name">{preview.name}</span>
			{mentionSizeLabel(preview.size) && (
				<span className="gui-mention-pop-size">{mentionSizeLabel(preview.size)}</span>
			)}
		</div>,
		document.body,
	);
}

function mentionSizeLabel(size: number | undefined): string {
	if (!size || !Number.isFinite(size) || size <= 0) return "";
	if (size < 1024) return `${size} B`;
	if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
	return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}
