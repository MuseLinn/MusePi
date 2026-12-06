import { useEffect, useState } from "react";
import { isDesktopSurface, isMobileSurface, subscribeDesktopCapability, subscribeSurfaceChange } from "./surface.js";

/**
 * React view of `isMobileSurface()`, re-read on rotation, folding, window
 * resize and pointer-capability changes.
 *
 * A plain `isMobileSurface()` call at render time is enough for a one-shot
 * decision, but every consumer that branches on it also renders different DOM
 * after a fold or a window drag, so they need the re-render. Reading through
 * the state initialiser keeps the first paint correct without an effect pass.
 */
export function useMobileSurface(): boolean {
	const [mobile, setMobile] = useState(isMobileSurface);
	useEffect(() => {
		const sync = (): void => setMobile(isMobileSurface());
		sync();
		return subscribeSurfaceChange(sync);
	}, []);
	return mobile;
}

/**
 * React view of `isDesktopSurface()` — the shell said this is a desktop window
 * with a fine pointer.
 *
 * Separate from `useMobileSurface` because the two answer different questions:
 * a page can be both (a phone-shaped shell running in a desktop window is
 * still a native shell), and a consumer that needs the desktop arrangement
 * cares about the capability, not about the shell's shape.
 */
export function useDesktopSurface(): boolean {
	const [desktop, setDesktop] = useState(isDesktopSurface);
	useEffect(() => {
		const sync = (): void => setDesktop(isDesktopSurface());
		sync();
		return subscribeDesktopCapability(sync);
	}, []);
	return desktop;
}
