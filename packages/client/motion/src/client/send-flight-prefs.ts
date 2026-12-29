/**
 * User preferences for message send-flight curve and landing effect.
 *
 * Lives in `@musepi/client-motion` so settings cards, `client-core`'s send
 * flight engine, mobile shells, and compiled plugins read one storage contract.
 */

import { DEFAULT_SEND_LANDING_EFFECT_ID, getSendLandingEffect } from "./effects/registry";
import { DEFAULT_SEND_FLIGHT_CURVE_ID, getSendFlightCurve } from "./send-flight-curves";

export const SEND_FLIGHT_CURVE_KEY = "musepi-gui-send-flight-curve";
export const SEND_FLIGHT_EFFECT_KEY = "musepi-gui-send-flight-effect";
export const SEND_FLIGHT_PREFS_CHANGED_EVENT = "musepi-send-flight-prefs-changed";

export interface SendFlightPrefs {
	curveId: string;
	effectId: string;
}

function readStorage(key: string): string | null {
	try {
		return typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
	} catch {
		return null;
	}
}

function writeStorage(key: string, value: string): void {
	try {
		if (typeof localStorage !== "undefined") localStorage.setItem(key, value);
	} catch {
		// storage unavailable — preference stays active in callers that pass overrides
	}
}

function emitPrefsChanged(): void {
	if (typeof window !== "undefined") {
		window.dispatchEvent(new Event(SEND_FLIGHT_PREFS_CHANGED_EVENT));
	}
}

/** Read the active send-flight curve id (default `"fluid"`). */
export function readSendFlightCurve(): string {
	return readStorage(SEND_FLIGHT_CURVE_KEY) ?? DEFAULT_SEND_FLIGHT_CURVE_ID;
}

/** Persist the active send-flight curve id and notify listeners. */
export function writeSendFlightCurve(curveId: string): void {
	const resolved = getSendFlightCurve(curveId).id;
	writeStorage(SEND_FLIGHT_CURVE_KEY, resolved);
	emitPrefsChanged();
}

/** Read the active send-landing effect id (default `"poof-random"`). */
export function readSendFlightEffect(): string {
	return readStorage(SEND_FLIGHT_EFFECT_KEY) ?? DEFAULT_SEND_LANDING_EFFECT_ID;
}

/** Persist the active send-landing effect id and notify listeners. */
export function writeSendFlightEffect(effectId: string): void {
	const resolved = getSendLandingEffect(effectId).id;
	writeStorage(SEND_FLIGHT_EFFECT_KEY, resolved);
	emitPrefsChanged();
}

/** Read both preferences as a single snapshot. */
export function readSendFlightPrefs(): SendFlightPrefs {
	return {
		curveId: readSendFlightCurve(),
		effectId: readSendFlightEffect(),
	};
}
