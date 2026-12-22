/**
 * Which foldable / multi-pane screen mode the page is showing.
 *
 * HarmonyOS already publishes the native posture on `<html data-harmony-fold>`
 * (`folded` / `expanded` / `half` / `dual`), and `fold-posture.css` consumes it
 * for layout. When that attribute is present we honor it directly.
 *
 * On every other surface (Android foldables, iPads/tablets, and resizable
 * browsers) the attribute is absent. Falling back blindly to `"outer"` meant
 * unfolding an Android foldable or widening a tablet window never entered
 * dual-pane `"inner"` mode. Falling back to the live viewport size class
 * (`width > SHELL_MEDIUM_MAX_PX` and `shortSide > SHELL_COMPACT_MAX_PX`, so a
 * wide landscape phone stays `"outer"`) keeps every form factor responsive
 * across live fold/unfold and resize transitions.
 */
import { useEffect, useState } from "react";
import { SHELL_COMPACT_MAX_PX, SHELL_MEDIUM_MAX_PX } from "./layout-metrics";

export type FoldScreen = "outer" | "inner";

const INNER_POSTURES = new Set(["expanded", "dual"]);

function readFoldScreen(): FoldScreen {
	if (typeof document === "undefined") return "outer";
	const posture = document.documentElement.dataset.harmonyFold?.trim() ?? "";
	if (posture) {
		return INNER_POSTURES.has(posture) ? "inner" : "outer";
	}
	if (typeof window === "undefined") return "outer";
	const w = window.innerWidth;
	const h = window.innerHeight;
	const shortSide = Math.min(w, h);
	return w > SHELL_MEDIUM_MAX_PX && shortSide > SHELL_COMPACT_MAX_PX ? "inner" : "outer";
}

/** React view of the current fold screen, kept live across posture and viewport changes. */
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
		window.addEventListener("resize", sync);
		window.addEventListener("orientationchange", sync);
		return () => {
			observer.disconnect();
			window.removeEventListener("resize", sync);
			window.removeEventListener("orientationchange", sync);
		};
	}, []);
	return screen;
}
