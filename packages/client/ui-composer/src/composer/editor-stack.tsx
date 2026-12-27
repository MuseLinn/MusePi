import { ComposerEditor } from "@musepi/client-core/src/components/composer/ComposerEditor";
import { type ComponentProps, type ReactNode, type RefObject, useEffect, useRef, useState } from "react";

type EditorProps = ComponentProps<typeof ComposerEditor>;

/** IME guards for the skins whose Enter handling reads the flag.
 *
 * A composition can end without `compositionend` (IME cancel, window switch,
 * Esc, renderer reload), so losing focus also terminates it. The deferred
 * `compositionend` clear exists because WebKit dispatches the confirming Enter
 * after that event, when `isComposing` is already false.
 */
function compositionHandlers(composingRef?: RefObject<boolean>): Partial<EditorProps> {
	if (!composingRef) return {};
	return {
		onCompositionStart: () => {
			composingRef.current = true;
		},
		onCompositionEnd: () => {
			setTimeout(() => {
				composingRef.current = false;
			}, 0);
		},
		onBlur: () => {
			composingRef.current = false;
		},
		onFocus: () => {
			composingRef.current = false;
		},
	};
}

/** One editor stack for both composer skins (ADR 0004 step 2).
 *
 * The two skins used to render their own `gui-ta-stack` around the same
 * `ComposerEditor`: same ref wiring, same composition lifecycle, same
 * suggestion chip — differing only in the skin class and the placeholder text.
 * This component is that block with the skin as a prop, so the merged body has
 * one editor mount and the variant only chooses the skin.
 *
 * Completion menus stay out: the frame's float layer owns the anchor and the
 * open state, so this stays a pure editor surface.
 */
export interface ComposerEditorStackProps {
	variant: EditorProps["variant"];
	editorRef: EditorProps["ref"];
	value: string;
	focused?: boolean;
	className: string;
	placeholder: string;
	spellCheck: boolean;
	/** Marks the host for `composer-input-redirect`; the welcome surface focuses itself. */
	dataComposerInput?: boolean;
	autoFocus?: boolean;
	/** IME flag shared with the parent's Enter handling, when it reads one. */
	composingRef?: RefObject<boolean>;
	onChange: EditorProps["onChange"];
	onKeyDown: EditorProps["onKeyDown"];
	onPaste: EditorProps["onPaste"];
	onDragOver: EditorProps["onDragOver"];
	onDrop: EditorProps["onDrop"];
	marks: EditorProps["marks"];
	resolveMention: EditorProps["resolveMention"];
	onMentionClick: EditorProps["onMentionClick"];
	/** Inline ghost suggestion under the editor (null hides the row). */
	suggestion?: string | null;
	/** Motion direction when switching between history previews. */
	suggestionDirection?: "up" | "down" | null;
	/** Monotonic key to replay enter/exit transitions on history steps. */
	suggestionKey?: number;
	/** The suggestion row's accept hint. */
	acceptHint?: ReactNode;
}

export function ComposerEditorStackContent({
	variant,
	editorRef,
	value,
	focused,
	className,
	placeholder,
	spellCheck,
	dataComposerInput,
	autoFocus,
	composingRef,
	onChange,
	onKeyDown,
	onPaste,
	onDragOver,
	onDrop,
	marks,
	resolveMention,
	onMentionClick,
	suggestion = null,
	suggestionDirection = null,
	suggestionKey = 0,
	acceptHint,
}: ComposerEditorStackProps): ReactNode {
	const prevRef = useRef<{ text: string | null; key: number }>({ text: suggestion, key: suggestionKey });
	const [exiting, setExiting] = useState<{ text: string; dir: "up" | "down"; id: number } | null>(null);
	const exitIdRef = useRef(0);

	useEffect(() => {
		if (value.length > 0) {
			prevRef.current = { text: null, key: suggestionKey };
			setExiting(null);
			return;
		}
		const prev = prevRef.current;
		const changed = prev.text !== suggestion || prev.key !== suggestionKey;
		prevRef.current = { text: suggestion, key: suggestionKey };
		if (!changed) return;
		if (prev.text !== null && suggestionDirection) {
			const id = ++exitIdRef.current;
			setExiting({ text: prev.text, dir: suggestionDirection, id });
			const timer = window.setTimeout(() => {
				setExiting(cur => (cur?.id === id ? null : cur));
			}, 180);
			return () => window.clearTimeout(timer);
		}
		setExiting(null);
	}, [suggestion, suggestionKey, suggestionDirection, value.length]);

	const showOverlay = value.length === 0 && (suggestion !== null || exiting !== null);

	return (
		<>
			<ComposerEditor
				ref={editorRef}
				value={value}
				dataComposerInput={dataComposerInput}
				dataFocused={focused}
				variant={variant}
				className={className}
				onPaste={onPaste}
				onDragOver={onDragOver}
				onDrop={onDrop}
				onChange={onChange}
				{...compositionHandlers(composingRef)}
				onKeyDown={onKeyDown}
				placeholder={placeholder}
				spellCheck={spellCheck}
				autoComplete="off"
				autoFocus={autoFocus}
				marks={marks}
				resolveMention={resolveMention}
				onMentionClick={onMentionClick}
			/>
			{showOverlay && (
				<span
					className="gui-composer-suggestion"
					data-exiting={suggestion === null ? "true" : undefined}
					aria-hidden
				>
					<span className="gui-composer-suggestion-track">
						{exiting !== null && (
							<span
								key={`exit-${exiting.id}`}
								className="gui-composer-suggestion-text gui-composer-suggestion-text--exit"
								data-dir={exiting.dir}
							>
								{exiting.text}
							</span>
						)}
						{suggestion !== null && (
							<span
								key={`enter-${suggestionKey}`}
								className={`gui-composer-suggestion-text${suggestionDirection ? " gui-composer-suggestion-text--enter" : ""}`}
								data-dir={suggestionDirection ?? undefined}
							>
								{suggestion}
							</span>
						)}
					</span>
					{suggestion !== null && acceptHint ? (
						<kbd className="gui-composer-suggestion-key">{acceptHint}</kbd>
					) : null}
				</span>
			)}
		</>
	);
}

export function ComposerEditorStack(props: ComposerEditorStackProps): ReactNode {
	return (
		<div className="gui-ta-stack">
			<ComposerEditorStackContent {...props} />
		</div>
	);
}
