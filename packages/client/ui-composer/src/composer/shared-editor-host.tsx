import type { ComposerEditorHandle } from "@musepi/client-core/src/components/composer/composer-editor-types";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { ComposerEditorStack, ComposerEditorStackContent, type ComposerEditorStackProps } from "./editor-stack";

/** Forward a handle to either a callback ref or an object ref. */
function assignEditorRef(ref: ComposerEditorStackProps["editorRef"], handle: ComposerEditorHandle | null): void {
	if (!ref) return;
	if (typeof ref === "function") {
		ref(handle);
		return;
	}
	ref.current = handle;
}

/**
 * Move `node` right before `before` inside `parent` without recreating it.
 * Uses atomic `moveBefore` when both nodes share a connected root (Chromium
 * 133+ / Electron 45) so focus, IME composition, selection and caret survive
 * the reparent directly; falls back to `insertBefore` + focus restore.
 */
function moveNodeBefore(parent: HTMLElement, node: HTMLElement, before: Node | null): void {
	if (node.parentNode === parent && node.nextSibling === before) return;
	const moveBefore = (parent as HTMLElement & { moveBefore?: (child: Node, ref: Node | null) => void }).moveBefore;
	if (typeof moveBefore === "function" && node.isConnected && node.getRootNode() === parent.getRootNode()) {
		moveBefore.call(parent, node, before);
		return;
	}
	const active = typeof document !== "undefined" ? document.activeElement : null;
	const hadFocus = active instanceof Node && node.contains(active);
	parent.insertBefore(node, before);
	if (hadFocus && active instanceof HTMLElement && document.activeElement !== active) {
		active.focus({ preventScroll: true });
	}
}

function placeEditorAfterAnchor(anchor: HTMLElement, node: HTMLElement): void {
	const parent = anchor.parentElement;
	if (!parent) return;
	if (node.parentNode === parent && node.previousSibling === anchor) return;
	moveNodeBefore(parent, node, anchor.nextSibling);
}

/** Shallow equality for the props that control the rendered portal output.
 *  Callbacks (`onChange`, `onKeyDown`, etc.) are always read through
 *  `latestPropsRef`, so only changing visual/document inputs triggers a portal
 *  re-render. */
function sameRenderedProps(a: ComposerEditorStackProps | null, b: ComposerEditorStackProps): boolean {
	if (!a) return false;
	return (
		a.variant === b.variant &&
		a.value === b.value &&
		a.focused === b.focused &&
		a.className === b.className &&
		a.placeholder === b.placeholder &&
		a.spellCheck === b.spellCheck &&
		a.dataComposerInput === b.dataComposerInput &&
		a.autoFocus === b.autoFocus &&
		a.composingRef === b.composingRef &&
		a.marks === b.marks &&
		a.resolveMention === b.resolveMention &&
		a.suggestion === b.suggestion &&
		a.suggestionDirection === b.suggestionDirection &&
		a.suggestionKey === b.suggestionKey &&
		a.acceptHint === b.acceptHint
	);
}

interface SharedComposerEditorContextValue {
	sync(owner: object, props: ComposerEditorStackProps, anchor: HTMLElement | null): void;
	release(owner: object): void;
}

const SharedComposerEditorContext = createContext<SharedComposerEditorContextValue | null>(null);

/**
 * Owns ONE persistent `div.gui-ta-stack` portal container and ONE CodeMirror
 * `EditorView` across welcome (`HeroComposer`) ⇄ active session
 * (`SessionComposer`) transitions (ADR 0004 step 3).
 *
 * The portal target node itself never changes identity, so React never
 * unmounts the `ComposerEditor` fiber. Switching skins only relocates the
 * detached `.gui-ta-stack` node next to the incoming skin's hidden anchor
 * marker — preserving every CSS direct-child selector (including
 * `.gui-composer-frame--pill > .gui-ta-stack`), live focus, undo history,
 * selection, and IME composition.
 */
export function SharedComposerEditorHost({ children }: { children: ReactNode }): ReactNode {
	const [portalEl] = useState<HTMLDivElement | null>(() => {
		if (typeof document === "undefined") return null;
		const el = document.createElement("div");
		el.className = "gui-ta-stack";
		return el;
	});
	const ownerRef = useRef<object | null>(null);
	const parkingRef = useRef<HTMLDivElement | null>(null);
	const handleRef = useRef<ComposerEditorHandle | null>(null);
	const latestPropsRef = useRef<ComposerEditorStackProps | null>(null);
	const [renderedProps, setRenderedProps] = useState<ComposerEditorStackProps | null>(null);

	const forwardedEditorRef = useCallback((handle: ComposerEditorHandle | null) => {
		handleRef.current = handle;
		assignEditorRef(latestPropsRef.current?.editorRef, handle);
	}, []);

	const stableCallbacks = useMemo(
		() => ({
			onChange: (...args: Parameters<ComposerEditorStackProps["onChange"]>) =>
				latestPropsRef.current?.onChange(...args),
			onKeyDown: (...args: Parameters<NonNullable<ComposerEditorStackProps["onKeyDown"]>>) =>
				latestPropsRef.current?.onKeyDown?.(...args),
			onPaste: (...args: Parameters<NonNullable<ComposerEditorStackProps["onPaste"]>>) =>
				latestPropsRef.current?.onPaste?.(...args),
			onDragOver: (...args: Parameters<NonNullable<ComposerEditorStackProps["onDragOver"]>>) =>
				latestPropsRef.current?.onDragOver?.(...args),
			onDrop: (...args: Parameters<NonNullable<ComposerEditorStackProps["onDrop"]>>) =>
				latestPropsRef.current?.onDrop?.(...args),
			resolveMention: (...args: Parameters<NonNullable<ComposerEditorStackProps["resolveMention"]>>) =>
				latestPropsRef.current?.resolveMention?.(...args) ?? null,
			onMentionClick: (...args: Parameters<NonNullable<ComposerEditorStackProps["onMentionClick"]>>) =>
				latestPropsRef.current?.onMentionClick?.(...args),
		}),
		[],
	);

	const sync = useCallback(
		(owner: object, props: ComposerEditorStackProps, anchor: HTMLElement | null) => {
			const ownerChanged = ownerRef.current !== owner;
			ownerRef.current = owner;
			const prevProps = latestPropsRef.current;
			latestPropsRef.current = props;
			if (ownerChanged || prevProps?.editorRef !== props.editorRef) {
				if (prevProps?.editorRef && prevProps.editorRef !== props.editorRef) {
					assignEditorRef(prevProps.editorRef, null);
				}
				assignEditorRef(props.editorRef, handleRef.current);
			}
			if (anchor && portalEl) {
				placeEditorAfterAnchor(anchor, portalEl);
			}
			setRenderedProps(current => (sameRenderedProps(current, props) ? current : props));
		},
		[portalEl],
	);

	const release = useCallback(
		(owner: object) => {
			if (ownerRef.current !== owner) return;
			// Rescue the persistent portal container BEFORE React removes the
			// outgoing skin's parent subtree during commit mutation, keeping
			// `isConnected === true` so the incoming skin can relocate it via
			// atomic `moveBefore` without losing focus or IME composition.
			if (portalEl && parkingRef.current && portalEl.parentNode !== parkingRef.current) {
				moveNodeBefore(parkingRef.current, portalEl, null);
			}
			assignEditorRef(latestPropsRef.current?.editorRef, null);
			ownerRef.current = null;
		},
		[portalEl],
	);

	// Remove the imperative portal container cleanly on host unmount so React
	// never encounters an orphaned DOM node outside its own subtree.
	useEffect(() => {
		if (!portalEl) return;
		return () => {
			portalEl.remove();
		};
	}, [portalEl]);

	const ctx = useMemo<SharedComposerEditorContextValue>(() => ({ sync, release }), [sync, release]);

	return (
		<SharedComposerEditorContext.Provider value={ctx}>
			{children}
			{/* Off-flow rendered parking slot (not display:none) so rescuing the
			 *  editor between outgoing unmount and incoming mount preserves focus
			 *  and IME composition until the incoming layout effect runs. */}
			<div
				ref={parkingRef}
				aria-hidden="true"
				data-shared-editor-park=""
				style={{
					position: "fixed",
					left: "-9999px",
					top: "0",
					width: "1px",
					height: "1px",
					overflow: "hidden",
					pointerEvents: "none",
				}}
			/>
			{portalEl && renderedProps
				? createPortal(
						<ComposerEditorStackContent
							{...renderedProps}
							editorRef={forwardedEditorRef}
							onChange={stableCallbacks.onChange}
							onKeyDown={stableCallbacks.onKeyDown}
							onPaste={stableCallbacks.onPaste}
							onDragOver={stableCallbacks.onDragOver}
							onDrop={stableCallbacks.onDrop}
							resolveMention={stableCallbacks.resolveMention}
							onMentionClick={stableCallbacks.onMentionClick}
						/>,
						portalEl,
					)
				: null}
		</SharedComposerEditorContext.Provider>
	);
}

/**
 * Mount site for the shared editor stack. Inside `<SharedComposerEditorHost>`,
 * emits only a hidden anchor marker and adopts the persistent `.gui-ta-stack`
 * node right after it. When mounted standalone (tests, side panes), renders
 * `<ComposerEditorStack>` inline with identical behavior.
 */
export function SharedComposerEditorSlot(props: ComposerEditorStackProps): ReactNode {
	const host = useContext(SharedComposerEditorContext);
	if (!host) {
		return <ComposerEditorStack {...props} />;
	}
	return <HostedEditorAnchor host={host} props={props} />;
}

function HostedEditorAnchor({
	host,
	props,
}: {
	host: SharedComposerEditorContextValue;
	props: ComposerEditorStackProps;
}): ReactNode {
	const ownerRef = useRef<object>({});
	const anchorRef = useRef<HTMLSpanElement | null>(null);

	useLayoutEffect(() => {
		host.sync(ownerRef.current, props, anchorRef.current);
	});

	useLayoutEffect(() => {
		const owner = ownerRef.current;
		return () => {
			host.release(owner);
		};
	}, [host]);

	return <span ref={anchorRef} hidden aria-hidden="true" data-shared-editor-anchor="" style={{ display: "none" }} />;
}
