import { useEffect, useState } from "react";

export type SeasonId = "spring" | "summer" | "autumn" | "winter";
export type SeasonalMode = "auto" | SeasonId;

export interface SeasonalTouchesState {
	enabled: boolean;
	mode: SeasonalMode;
	activeSeason: SeasonId;
}

const ENABLED_KEY = "musepi-gui-seasonal-enabled";
const MODE_KEY = "musepi-gui-seasonal-mode";
const CHANGE_EVENT = "musepi-gui-seasonal-changed";

const VALID_MODES = new Set<SeasonalMode>(["auto", "spring", "summer", "autumn", "winter"]);

/** Determine meteorological season from a Date (month 0-11). */
export function seasonForDate(date: Date = new Date()): SeasonId {
	const month = date.getMonth();
	if (month >= 2 && month <= 4) return "spring";
	if (month >= 5 && month <= 7) return "summer";
	if (month >= 8 && month <= 10) return "autumn";
	return "winter";
}

export function resolveSeason(mode: SeasonalMode, date: Date = new Date()): SeasonId {
	return mode === "auto" ? seasonForDate(date) : mode;
}

export function readSeasonalEnabled(): boolean {
	if (typeof localStorage === "undefined") return true;
	try {
		return localStorage.getItem(ENABLED_KEY) !== "0";
	} catch {
		return true;
	}
}

export function readSeasonalMode(): SeasonalMode {
	if (typeof localStorage === "undefined") return "auto";
	try {
		const raw = localStorage.getItem(MODE_KEY);
		return raw && VALID_MODES.has(raw as SeasonalMode) ? (raw as SeasonalMode) : "auto";
	} catch {
		return "auto";
	}
}

export function readSeasonalTouches(): SeasonalTouchesState {
	const enabled = readSeasonalEnabled();
	const mode = readSeasonalMode();
	return {
		enabled,
		mode,
		activeSeason: resolveSeason(mode),
	};
}

function notifySeasonalChanged(): void {
	if (typeof window !== "undefined") {
		window.dispatchEvent(new Event(CHANGE_EVENT));
	}
}

export function writeSeasonalEnabled(enabled: boolean): void {
	try {
		localStorage.setItem(ENABLED_KEY, enabled ? "1" : "0");
	} catch {
		// storage unavailable
	}
	notifySeasonalChanged();
}

export function writeSeasonalMode(mode: SeasonalMode): void {
	try {
		localStorage.setItem(MODE_KEY, mode);
	} catch {
		// storage unavailable
	}
	notifySeasonalChanged();
}

export function subscribeSeasonalTouches(listener: () => void): () => void {
	if (typeof window === "undefined") return () => {};
	window.addEventListener(CHANGE_EVENT, listener);
	window.addEventListener("storage", listener);
	return () => {
		window.removeEventListener(CHANGE_EVENT, listener);
		window.removeEventListener("storage", listener);
	};
}

export function useSeasonalTouches(): SeasonalTouchesState {
	const [state, setState] = useState<SeasonalTouchesState>(readSeasonalTouches);
	useEffect(() => {
		setState(readSeasonalTouches());
		return subscribeSeasonalTouches(() => setState(readSeasonalTouches()));
	}, []);
	return state;
}
