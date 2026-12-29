/**
 * `motion` as a Cordis service — send-flight curves and landing effects
 * contributed by a plugin.
 *
 * Curves and effects are declarative data on the plugin's record; the renderer
 * merges them ahead of built-ins by id. Every colour string that could land in
 * CSS custom properties is sanitized against `url()`, `image*()`, and
 * `expression()`, and every physical spring parameter is clamped to safe bounds.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import type {
	Extension,
	ExtensionMotionEffect,
	ExtensionSendFlightChannel,
	ExtensionSendFlightCurve,
} from "../../extensions/types";
import { pluginOf } from "./plugin-carrier";

const UNSAFE_CSS_RE = /url\s*\(|image[-\w]*\s*\(|expression\s*\(/i;
const VALID_EFFECT_BASES = new Set<string>(["poof", "comic-puff", "ripple", "spark", "speedline"]);

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

function sanitizeChannel(raw: ExtensionSendFlightChannel, label: string): ExtensionSendFlightChannel {
	if (!raw || typeof raw.response !== "number" || !Number.isFinite(raw.response)) {
		throw new TypeError(`registerSendFlightCurve: finite ${label}.response required`);
	}
	if (typeof raw.dampingFraction !== "number" || !Number.isFinite(raw.dampingFraction)) {
		throw new TypeError(`registerSendFlightCurve: finite ${label}.dampingFraction required`);
	}
	return {
		response: clamp(raw.response, 0.14, 1.2),
		dampingFraction: clamp(raw.dampingFraction, 0.45, 1.6),
		...(typeof raw.initialVelocity === "number" && Number.isFinite(raw.initialVelocity)
			? { initialVelocity: clamp(raw.initialVelocity, -4, 8) }
			: {}),
		...(typeof raw.delayMs === "number" && Number.isFinite(raw.delayMs)
			? { delayMs: clamp(Math.round(raw.delayMs), 0, 120) }
			: {}),
		...(typeof raw.maxOvershootPx === "number" && Number.isFinite(raw.maxOvershootPx)
			? { maxOvershootPx: clamp(raw.maxOvershootPx, 0, 24) }
			: {}),
	};
}

/** Register one send-flight spring curve on an extension's record. */
export function registerSendFlightCurveFor(extension: Extension, curve: ExtensionSendFlightCurve): void {
	if (!curve || typeof curve.id !== "string" || curve.id.trim().length === 0) {
		throw new TypeError("registerSendFlightCurve: id is required");
	}
	if (typeof curve.displayName !== "string" || curve.displayName.trim().length === 0) {
		throw new TypeError(`registerSendFlightCurve: displayName required for "${curve.id}"`);
	}
	const position = sanitizeChannel(curve.position, "position");
	const scale = sanitizeChannel(curve.scale, "scale");
	const height = sanitizeChannel(curve.height, "height");
	const arcLiftPx =
		typeof curve.arcLiftPx === "number" && Number.isFinite(curve.arcLiftPx) ? clamp(curve.arcLiftPx, 0, 64) : 0;
	const surfacePulse = curve.surfacePulse
		? {
				response: clamp(curve.surfacePulse.response, 0.2, 1.4),
				dampingFraction: clamp(curve.surfacePulse.dampingFraction, 0.5, 1.4),
				...(typeof curve.surfacePulse.delayMs === "number" && Number.isFinite(curve.surfacePulse.delayMs)
					? { delayMs: clamp(Math.round(curve.surfacePulse.delayMs), 0, 120) }
					: {}),
				amount: clamp(curve.surfacePulse.amount, 0, 0.14),
			}
		: undefined;
	extension.sendFlightCurves.push({
		id: curve.id.trim(),
		displayName: curve.displayName.trim(),
		position,
		scale,
		height,
		...(surfacePulse ? { surfacePulse } : {}),
		arcLiftPx,
	});
}

/** Register one message-landing effect preset on an extension's record. */
export function registerMotionEffectFor(extension: Extension, effect: ExtensionMotionEffect): void {
	if (!effect || typeof effect.id !== "string" || effect.id.trim().length === 0) {
		throw new TypeError("registerMotionEffect: id is required");
	}
	if (typeof effect.displayName !== "string" || effect.displayName.trim().length === 0) {
		throw new TypeError(`registerMotionEffect: displayName required for "${effect.id}"`);
	}
	if (!VALID_EFFECT_BASES.has(effect.base)) {
		throw new TypeError(
			`registerMotionEffect: base must be one of poof, comic-puff, ripple, spark, speedline ("${effect.id}")`,
		);
	}
	const safeColor = (key: "primary" | "secondary"): string | undefined => {
		const raw = effect.colors?.[key];
		if (raw === undefined) return undefined;
		if (typeof raw !== "string" || raw.trim().length === 0) return undefined;
		if (UNSAFE_CSS_RE.test(raw)) {
			throw new TypeError(`registerMotionEffect: colors.${key} may not fetch ("${effect.id}")`);
		}
		return raw.trim();
	};
	const primary = safeColor("primary");
	const secondary = safeColor("secondary");
	const scale =
		typeof effect.scale === "number" && Number.isFinite(effect.scale) ? clamp(effect.scale, 0.5, 1.8) : undefined;
	const durationMs =
		typeof effect.durationMs === "number" && Number.isFinite(effect.durationMs)
			? clamp(Math.round(effect.durationMs), 160, 1200)
			: undefined;
	extension.motionEffects.push({
		id: effect.id.trim(),
		displayName: effect.displayName.trim(),
		base: effect.base,
		...(primary || secondary
			? { colors: { ...(primary ? { primary } : {}), ...(secondary ? { secondary } : {}) } }
			: {}),
		...(scale !== undefined ? { scale } : {}),
		...(durationMs !== undefined ? { durationMs } : {}),
	});
}

/** The `motion` service a plugin resolves (`ctx.motion`). */
export class MotionService extends Service {
	constructor(ctx: Context) {
		super(ctx, "motion");
	}

	registerCurve(curve: ExtensionSendFlightCurve): void {
		registerSendFlightCurveFor(pluginOf(this.ctx, "motion"), curve);
	}

	registerEffect(effect: ExtensionMotionEffect): void {
		registerMotionEffectFor(pluginOf(this.ctx, "motion"), effect);
	}
}
