/**
 * Which foldable screen the page is showing.
 *
 * HarmonyOS already publishes the posture on `<html data-harmony-fold>`
 * (`folded` / `expanded` / `half` / `dual`), and `fold-posture.css` consumes it
 * for layout. This hook is the React view of the one distinction the shell's
 * information architecture needs — **outer** screen (`folded`: a normal phone,
 * one page at a time) versus **inner** screen (unfolded: room to keep the chat
 * visible behind a centred panel).
 *
 * The posture is an attribute the native bridge rewrites at any time, so a
 * `MutationObserver` is the honest source. On every other surface the attribute
 * is absent and the answer is "outer" — which is also the phone-shaped default,
 * so a plain browser and an Android phone behave like the outer screen.
 */
import { useEffect, useState } from "react";

export type FoldScreen = "outer" | "inner";

const OUTER_POSTURES = new Set(["folded", "half"]);

function readFoldScreen(): FoldScreen {
	if (typeof document === "undefined") return "outer";
	const posture = document.documentElement.dataset.harmonyFold?.trim() ?? "";
	// `expanded` and `dual` both leave room beside the chat; `folded` and the
	// laptop-style `half` are one-pane screens. An absent/unknown posture is the
	// one-pane default, because that is what a browser and a plain phone are.
	return posture === "" || OUTER_POSTURES.has(posture) ? "outer" : "inner";
}

/** React view of the current fold screen, kept live across posture changes. */
export function useFoldScreen(): FoldScreen {
	const [screen, setScreen] = useState<FoldScreen>(readFoldScreen);
	useEffect(() => {
		const sync = (): void => setScreen(readFoldScreen());
		sync();
		const observer = new MutationObserver(sync);
		observer.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ["data-harmony-fold"],
		});
		return () => observer.disconnect();
	}, []);
	return screen;
}
