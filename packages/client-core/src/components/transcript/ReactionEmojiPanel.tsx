/**
 * Full emoji picker panel (#W373): emoji-mart's Picker element (native set)
 * hosted imperatively inside the transcript's floating-menu shell.
 *
 * The library and its dataset load lazily on first open (dynamic import),
 * so the transcript bundle pays nothing until a reaction is picked
 * beyond the quick six. emoji-mart brings search, categories and the
 * frequently-used row; the host only hands back the picked native string
 * and the caller's structural normalizer folds skin tones/VS16 away.
 * Plain DOM mount (no @emoji-mart/react wrapper): its peer range stops
 * at React 18 while the shell runs React 19.
 */
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { t } from "../../i18n/index.js";

interface EmojiMartEmoji {
	native?: string;
}

interface EmojiMartPickerInstance extends HTMLElement {
	[key: string]: unknown;
}

type PickerCtor = new (options: Record<string, unknown>) => EmojiMartPickerInstance;

function pickerLocale(): string {
	const lang = typeof document !== "undefined" ? document.documentElement.lang : "";
	return lang.toLowerCase().startsWith("zh") ? "zh" : "en";
}

function pickerTheme(): string {
	if (typeof document === "undefined") return "auto";
	const scheme = document.documentElement.dataset.colorScheme ?? document.documentElement.dataset.theme;
	if (scheme === "light" || scheme === "dark") return scheme;
	return "auto";
}

export function ReactionEmojiPanel({
	onPick,
}: {
	/** A picked emoji's native string (un-normalized; the caller folds). */
	onPick(emojiNative: string): void;
}): ReactNode {
	const hostRef = useRef<HTMLDivElement | null>(null);
	const [failed, setFailed] = useState(false);
	const pickRef = useRef(onPick);
	pickRef.current = onPick;

	useEffect(() => {
		let alive = true;
		let picker: EmojiMartPickerInstance | null = null;
		let themeObserver: MutationObserver | null = null;
		const host = hostRef.current;
		if (!host) return;
		void (async () => {
			try {
				const [mart, dataModule] = await Promise.all([
					import("emoji-mart"),
					import("@emoji-mart/data/sets/15/native.json"),
				]);
				if (!alive) return;
				const data = (dataModule as { default?: unknown }).default ?? dataModule;
				const Picker = (mart as unknown as { Picker: PickerCtor }).Picker;
				picker = new Picker({
					data,
					theme: pickerTheme(),
					locale: pickerLocale(),
					set: "native",
					searchPosition: "top",
					navPosition: "bottom",
					previewPosition: "none",
					maxFrequentRows: 2,
					skinTonePosition: "popup",
					onEmojiSelect: (emoji: EmojiMartEmoji) => {
						if (emoji.native) pickRef.current(emoji.native);
					},
				});
				// The constructor props do not always land on theme/locale in
				// the bundled build — set the reflected attributes too so the
				// picker follows the app scheme (#W373 probe: dark on light).
				picker.setAttribute("theme", pickerTheme());
				picker.setAttribute("locale", pickerLocale());
				(picker as unknown as { update?: (props: Record<string, unknown>) => void }).update?.({
					theme: pickerTheme(),
					locale: pickerLocale(),
				});
				picker.style.setProperty("width", "100%");
				host.replaceChildren(picker);
				// The app scheme can land AFTER first paint (probe boot and
				// slow theme hydration both race the lazy import); follow it
				// while mounted instead of freezing the first read (#W373).
				themeObserver = new MutationObserver(() => {
					const theme = pickerTheme();
					picker?.setAttribute("theme", theme);
					(picker as unknown as { update?: (props: Record<string, unknown>) => void } | null)?.update?.({
						theme,
					});
				});
				themeObserver.observe(document.documentElement, {
					attributes: true,
					attributeFilter: ["data-theme", "data-color-scheme"],
				});
			} catch {
				if (alive) setFailed(true);
			}
		})();
		return () => {
			alive = false;
			picker?.remove();
			themeObserver?.disconnect();
		};
	}, []);

	return (
		<div className="tr-bot-emoji-panel" data-bot-emoji-panel="">
			{failed ? <p className="tr-bot-emoji-panel-failed">{t("transcript.reactionPanelFailed")}</p> : null}
			<div ref={hostRef} className="tr-bot-emoji-panel-host" aria-hidden={failed || undefined} />
		</div>
	);
}
