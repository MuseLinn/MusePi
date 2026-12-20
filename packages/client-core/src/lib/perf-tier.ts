/**
 * Lightweight hardware-aware performance tier detection.
 * Publishes `data-perf-tier="performance|balanced|quality"` on `<html>` so
 * CSS can tone down heavy backdrop blurs and decorative loops on software
 * renderers or low-memory machines without turning off core interactivity.
 */

export type PerfTier = "performance" | "balanced" | "quality";

const SOFTWARE_RENDERER_RE = /swiftshader|llvmpipe|softpipe|microsoft basic render|software rasterizer|mesa offscreen/i;

export interface PerfTierSignals {
	renderer?: string;
	deviceMemory?: number;
	hardwareConcurrency?: number;
	explicit?: PerfTier | "auto";
}

export function resolvePerfTier(signals: PerfTierSignals = {}): PerfTier {
	if (signals.explicit === "performance" || signals.explicit === "balanced" || signals.explicit === "quality") {
		return signals.explicit;
	}
	const renderer = signals.renderer ?? "";
	const mem =
		typeof signals.deviceMemory === "number" && Number.isFinite(signals.deviceMemory) ? signals.deviceMemory : NaN;
	const cores =
		typeof signals.hardwareConcurrency === "number" && Number.isFinite(signals.hardwareConcurrency)
			? signals.hardwareConcurrency
			: NaN;
	if (renderer && SOFTWARE_RENDERER_RE.test(renderer)) return "performance";
	if (mem > 0 && mem <= 4) return "performance";
	if (cores > 0 && cores <= 4 && !(mem >= 8)) return "performance";
	if (mem >= 12 || cores >= 12) return "quality";
	return "balanced";
}

export function applyPerfTierAttribute(): PerfTier {
	if (typeof document === "undefined") return "balanced";
	const nav = typeof navigator !== "undefined" ? (navigator as Navigator & { deviceMemory?: number }) : null;
	const tier = resolvePerfTier({
		deviceMemory: nav?.deviceMemory,
		hardwareConcurrency: nav?.hardwareConcurrency,
	});
	document.documentElement.dataset.perfTier = tier;
	return tier;
}
