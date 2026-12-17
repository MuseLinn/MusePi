/**
 * Shared renderer for a saved app's document (apps library viewer + the
 * independent app window). Mirrors ArtifactEntryView's renderer semantics:
 *   html / deck-html  → sandboxed iframe (`allow-scripts`, srcDoc)
 *   markdown          → shared Markdown
 *   react-component / other → source <pre>
 */
import type { ReactNode } from "react";
import { t } from "../i18n/index.js";
import { Markdown } from "./transcript/Markdown";
import "./app-document-view.css";

const IFRAME_RENDERERS = new Set(["html", "deck-html"]);
const SOURCE_RENDERERS = new Set(["react-component"]);

export interface AppDocumentViewProps {
	renderer: string;
	content: string;
	title?: string;
}

export function AppDocumentView({ renderer, content, title }: AppDocumentViewProps): ReactNode {
	if (IFRAME_RENDERERS.has(renderer)) {
		return (
			<div className="gui-app-doc gui-app-doc--live" data-app-doc-renderer={renderer}>
				<iframe
					className="gui-app-doc-frame"
					title={title ?? t("agents.appDocumentTitle")}
					sandbox="allow-scripts"
					srcDoc={content}
				/>
			</div>
		);
	}
	if (renderer === "markdown") {
		return (
			<div className="gui-app-doc gui-app-doc--markdown" data-app-doc-renderer={renderer}>
				<Markdown text={content} />
			</div>
		);
	}
	if (SOURCE_RENDERERS.has(renderer)) {
		return (
			<div className="gui-app-doc gui-app-doc--source" data-app-doc-renderer={renderer}>
				<div className="gui-app-doc-note">{t("tools.artifactCodeViewHint")}</div>
				<pre className="gui-app-doc-source">{content}</pre>
			</div>
		);
	}
	return (
		<div className="gui-app-doc gui-app-doc--source" data-app-doc-renderer={renderer || "unknown"}>
			<pre className="gui-app-doc-source">{content}</pre>
		</div>
	);
}
