/**
 * Independent installed-app window: loads app-window.html with the shared
 * preload, asks main for this webContents' payload, and renders the app
 * document through the shared AppDocumentView. A newer revision pushed from
 * main (`app-window:payload`) updates the open window in place.
 */

import { t } from "@musepi/client-core";
import { AppDocumentView } from "@musepi/client-core/src/components/app-document-view";
import "@musepi/client-core/src/styles/tokens.css";
import "@musepi/client-core/src/styles/generated/layout-tokens.css";
import "@musepi/client-core/src/styles/generated/motion-tokens.css";
import "@musepi/client-core/src/styles/base.css";
import "@musepi/client-core/src/styles/fonts.css";
import "@musepi/client-core/src/styles/overlay-fallback.css";
import "@musepi/client-core/src/components/transcript/transcript.css";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles/app-window.css";

interface AppWindowPayload {
	appId: string;
	name: string;
	title?: string;
	renderer: string;
	artifactKind?: string;
	content: string;
	rev?: number;
	versionCount?: number;
}

function AppWindow(): ReactNode {
	const [payload, setPayload] = useState<AppWindowPayload | null>(null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let alive = true;
		const api = window.electronAPI;
		void api
			?.appWindowPayload?.()
			.then(value => {
				if (!alive) return;
				if (value && typeof value === "object") setPayload(value as AppWindowPayload);
				else setError("No app payload.");
			})
			.catch(err => {
				if (alive) setError(err instanceof Error ? err.message : String(err));
			});
		const off = api?.onAppWindowPayload?.(next => {
			if (next && typeof next === "object") {
				setPayload(next as AppWindowPayload);
				setError(null);
			}
		});
		return () => {
			alive = false;
			off?.();
		};
	}, []);

	useEffect(() => {
		if (!payload?.name) return;
		document.title = `MusePi · ${payload.name}`;
	}, [payload?.name]);

	if (error) {
		return (
			<div className="app-window-empty" data-app-window-state="error">
				{error}
			</div>
		);
	}
	if (!payload) {
		return (
			<div className="app-window-empty" data-app-window-state="loading">
				{t("agents.appWindowLoading")}
			</div>
		);
	}
	const versionLabel =
		Number.isFinite(payload.rev) && Number.isFinite(payload.versionCount) && (payload.versionCount ?? 0) > 1
			? t("agents.appWindowVersion", {
					version: String((payload.rev ?? 0) + 1),
					count: String(payload.versionCount),
				})
			: Number.isFinite(payload.rev)
				? t("agents.appWindowVersionSingle", { version: String((payload.rev ?? 0) + 1) })
				: null;
	return (
		<div className="app-window-shell" data-app-window-shell="" data-app-id={payload.appId}>
			<header className="app-window-bar">
				<span className="app-window-name" title={payload.name}>
					{payload.name}
				</span>
				{payload.title ? <span className="app-window-title">{payload.title}</span> : null}
				{versionLabel ? <span className="app-window-version">{versionLabel}</span> : null}
			</header>
			<main className="app-window-body">
				<AppDocumentView
					renderer={payload.renderer}
					content={payload.content}
					title={payload.title ?? payload.name}
				/>
			</main>
		</div>
	);
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<AppWindow />);
