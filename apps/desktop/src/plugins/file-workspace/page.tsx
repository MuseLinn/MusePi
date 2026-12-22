import { filePreviewPathEquals } from "@musepi/client-core/src/lib/file-workspace";
import { directoriesEqual, listSessionDirectories } from "@musepi/client-core/src/lib/workspace-projects";
import { fileRootSelection, resolveWorkspaceRoot, rootSelectionKey } from "@musepi/client-core/src/lib/workspace-roots";
import type { ReactNode } from "react";
import { useEffect, useMemo, useState } from "react";
import { revealEditorLocation } from "../../lib/monaco-lsp";
import type { SlotComponentProps } from "../../lib/slot-host";
import { FilePane } from "./FilePane";

/** Adapter between the generic panel-tab seat and the file workspace contract. */
export default function FileWorkspacePage({
	rpc,
	cwd,
	sessionId,
	panelTab,
	fileWorkspace,
}: SlotComponentProps): ReactNode {
	// Roots offered by this session: the primary directory plus the live
	// session's additional working directories (`session.directories.list`).
	const [roots, setRoots] = useState<string[]>(cwd ? [cwd] : []);
	// Root choice lives in a session-keyed store so a sidebar menu can select it
	// and a remounted pane reads it back; switching sessions reads its own key.
	const selectionKey = cwd ? rootSelectionKey(sessionId, cwd) : null;
	const [selectedRoot, setSelectedRoot] = useState<string | null>(() =>
		selectionKey ? fileRootSelection.get(selectionKey) : null,
	);
	// A session switch must not render even one frame with the previous
	// session's choice (the pane key remounts and would fetch the wrong root),
	// so reset synchronously during render when the key changes.
	const [prevSelectionKey, setPrevSelectionKey] = useState(selectionKey);
	if (prevSelectionKey !== selectionKey) {
		setPrevSelectionKey(selectionKey);
		setSelectedRoot(selectionKey ? fileRootSelection.get(selectionKey) : null);
	}
	useEffect(() => {
		if (!selectionKey) return;
		return fileRootSelection.subscribe((key, root) => {
			if (key === selectionKey) setSelectedRoot(root);
		});
	}, [selectionKey]);

	useEffect(() => {
		if (!cwd) {
			setRoots([]);
			return;
		}
		const primary = cwd;
		if (!rpc || !sessionId) {
			setRoots([primary]);
			return;
		}
		let cancelled = false;
		void listSessionDirectories(rpc, sessionId)
			.then(directories => {
				if (cancelled) return;
				const additional = directories
					.map(directory => directory.path)
					.filter(path => !directoriesEqual(path, primary));
				setRoots([primary, ...additional]);
			})
			.catch(() => {
				// A snapshot session has no live directory list: primary only.
				if (!cancelled) setRoots([primary]);
			});
		return () => {
			cancelled = true;
		};
	}, [rpc, sessionId, cwd]);

	const activeRoot = useMemo(
		() => (cwd ? resolveWorkspaceRoot(cwd, roots, selectedRoot) : undefined),
		[cwd, roots, selectedRoot],
	);

	if (!rpc || !cwd || !panelTab || !fileWorkspace) return null;
	const workspace = fileWorkspace;
	// A directory tab's browse root is relative to the primary workspace; once
	// the pane switches to an additional root that narrowing no longer applies.
	const browseRoot = activeRoot === cwd && panelTab.dedupeKey != null && panelTab.target ? panelTab.target : null;
	const openRequest =
		workspace.openRequest &&
		panelTab.target &&
		filePreviewPathEquals(cwd, workspace.openRequest.path, panelTab.target)
			? workspace.openRequest
			: null;
	return (
		<FilePane
			key={selectionKey ?? cwd}
			rpc={rpc}
			cwd={cwd}
			sessionId={sessionId ?? undefined}
			root={activeRoot}
			roots={roots}
			onRootChange={root => {
				if (selectionKey) fileRootSelection.set(selectionKey, root);
			}}
			bufferStore={workspace.buffers}
			activeFile={panelTab.target}
			browseRoot={browseRoot}
			openRequest={openRequest}
			onOpenFile={workspace.openFile}
			onDirty={workspace.setDirty}
			onClosePreview={() => workspace.closeTab(panelTab.id)}
			canNavigateBack={workspace.canNavigateBack}
			canNavigateForward={workspace.canNavigateForward}
			onNavigateBack={() => {
				const location = workspace.navigateHistory("back");
				if (location) revealEditorLocation(location);
			}}
			onNavigateForward={() => {
				const location = workspace.navigateHistory("forward");
				if (location) revealEditorLocation(location);
			}}
			onEditorNavigate={(source, target) => {
				workspace.onEditorNavigate(source, target);
				revealEditorLocation(target);
			}}
			onEditorPositionChange={workspace.onEditorPositionChange}
		/>
	);
}
