/**
 * Layered declarative theme wallpaper & atmospheric glow surface.
 *
 * Renders ONLY through `<img src="data:..." />` (never `dangerouslySetInnerHTML`
 * or CSS `url(...)`), so SVG animations (`@keyframes` + `prefers-reduced-motion`)
 * run natively in browser secure image mode with scripts and external fetches
 * blocked.
 *
 * Surfaces:
 * - `"home"`: radial `--theme-home-glow` halo + `home` wallpaper with a vertical
 *   fade mask into `--bg`.
 * - `"chat"`: full-pane `chat` wallpaper + reading-column-anchored `chatColumn`
 *   layer + readability veil driven by `--theme-wallpaper-veil` (`55%` in
 *   Strong Contrast).
 */
import { type CSSProperties, type ReactNode, useEffect, useState } from "react";
import { useActiveThemeWallpapers } from "../../lib/theme";

export interface ThemeWallpaperLayerProps {
	surface: "home" | "chat";
	/** Called on `"home"` when a custom/plugin wallpaper successfully loads or fails/clears. */
	onPluginHomeLoadedChange?: (loaded: boolean) => void;
}

export function ThemeWallpaperLayer({ surface, onPluginHomeLoadedChange }: ThemeWallpaperLayerProps): ReactNode {
	const state = useActiveThemeWallpapers();
	const [failedUrls, setFailedUrls] = useState<ReadonlySet<string>>(() => new Set());

	const markFailed = (url: string): void => {
		setFailedUrls(prev => {
			if (prev.has(url)) return prev;
			const next = new Set(prev);
			next.add(url);
			return next;
		});
	};

	const homeLayer = state.home && !failedUrls.has(state.home.dataUrl) ? state.home : undefined;
	const chatLayer = state.chat && !failedUrls.has(state.chat.dataUrl) ? state.chat : undefined;
	const columnLayer = state.chatColumn && !failedUrls.has(state.chatColumn.dataUrl) ? state.chatColumn : undefined;

	useEffect(() => {
		if (surface !== "home" || !onPluginHomeLoadedChange) return;
		onPluginHomeLoadedChange(Boolean(state.isPluginHomeWallpaper && homeLayer));
	}, [surface, state.isPluginHomeWallpaper, homeLayer, onPluginHomeLoadedChange]);

	if (surface === "home") {
		return (
			<div
				className="gui-theme-wallpaper gui-theme-wallpaper--home"
				data-wallpaper-surface="home"
				aria-hidden="true"
			>
				<div className="gui-theme-home-glow" />
				{homeLayer ? (
					<img
						className={`gui-theme-wallpaper-img gui-theme-wallpaper-img--home${
							homeLayer.rendering === "pixelated" ? " gui-theme-wallpaper-img--pixelated" : ""
						}`}
						src={homeLayer.dataUrl}
						alt=""
						draggable={false}
						style={{ opacity: homeLayer.opacity }}
						onError={() => markFailed(homeLayer.dataUrl)}
					/>
				) : null}
			</div>
		);
	}

	if (!chatLayer && !columnLayer) return null;

	return (
		<div className="gui-theme-wallpaper gui-theme-wallpaper--chat" data-wallpaper-surface="chat" aria-hidden="true">
			{chatLayer ? (
				<img
					className={`gui-theme-wallpaper-img gui-theme-wallpaper-img--chat${
						chatLayer.rendering === "pixelated" ? " gui-theme-wallpaper-img--pixelated" : ""
					}`}
					src={chatLayer.dataUrl}
					alt=""
					draggable={false}
					style={{ "--gui-wallpaper-opacity": String(chatLayer.opacity) } as CSSProperties}
					onError={() => markFailed(chatLayer.dataUrl)}
				/>
			) : null}
			{columnLayer ? (
				<div className="gui-theme-wallpaper-column">
					<img
						className={`gui-theme-wallpaper-img gui-theme-wallpaper-img--column${
							columnLayer.kind === "svg" ? " gui-theme-wallpaper-img--fill" : " gui-theme-wallpaper-img--cover"
						}${columnLayer.rendering === "pixelated" ? " gui-theme-wallpaper-img--pixelated" : ""}`}
						src={columnLayer.dataUrl}
						alt=""
						draggable={false}
						style={{ opacity: columnLayer.opacity }}
						onError={() => markFailed(columnLayer.dataUrl)}
					/>
				</div>
			) : null}
			<div className="gui-theme-wallpaper-veil" />
		</div>
	);
}
