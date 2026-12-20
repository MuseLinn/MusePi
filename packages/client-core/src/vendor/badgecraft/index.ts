/**
 * Lazy local loader & typed contract for vendored `badgecraft@0.3.2` (MIT).
 * Zero CDN requests; registers `<badge-craft>` custom element once on demand.
 */

export type BadgecraftEnvironment = "studio" | "soft" | "sunset" | "night" | "neon";
export type BadgecraftShape = "hexagon" | "circle" | "shield";
export type BadgecraftMode = "auto" | "cloisonne" | "embossed";
export type BadgecraftInteraction = "none" | "tilt" | "drag";

export interface BadgecraftMaterialSpec {
	preset: string;
	color?: string;
	roughness?: number;
	metalness?: number;
	clearcoat?: number;
	clearcoatRoughness?: number;
	iridescence?: number;
	flakes?: number;
	brushed?: number;
	brushDirection?: "circular" | "linear";
}

export interface BadgecraftFrameSpec {
	shape: BadgecraftShape;
	path?: string;
	padding?: number;
	material?: string;
	innerRing?: number;
}

export interface BadgecraftReliefSpec {
	depth?: number;
	thickness?: number;
	floor?: number;
	edge?: number;
	enamelLevel?: number;
	enamelDome?: number;
	ao?: number;
	smoothing?: number;
}

export interface BadgecraftPose {
	pitch: number;
	yaw: number;
}

export interface BadgecraftOptions {
	svg: string;
	mode: BadgecraftMode;
	frame: BadgecraftFrameSpec;
	relief: BadgecraftReliefSpec;
	rim: number;
	metal: string | BadgecraftMaterialSpec;
	enamel?: string | BadgecraftMaterialSpec;
	accent?: string | BadgecraftMaterialSpec;
	base?: string | BadgecraftMaterialSpec;
	environment: BadgecraftEnvironment;
	exposure: number;
	toneMapping: "neutral" | "aces" | "none";
	interaction: BadgecraftInteraction;
	tiltMax: number;
	pose: BadgecraftPose;
	idle?: "none" | "float";
	locked: boolean;
	lockedColor: string;
	shadow: number;
	quality: number;
	onReady?(): void;
	onError?(err: unknown): void;
}

export interface BadgecraftElement extends HTMLElement {
	options: BadgecraftOptions;
	ready: Promise<void>;
	spin(turns?: number): void;
	glint(): void;
	toDataURL(type?: string, quality?: number): string;
	toBlob(type?: string, quality?: number): Promise<Blob | null>;
}

let loadPromise: Promise<boolean> | null = null;

export function isBadgecraftDefined(): boolean {
	return typeof customElements !== "undefined" && Boolean(customElements.get("badge-craft"));
}

export function ensureBadgecraftDefined(): Promise<boolean> {
	if (typeof customElements === "undefined") return Promise.resolve(false);
	if (customElements.get("badge-craft")) return Promise.resolve(true);
	if (!loadPromise) {
		loadPromise = import("./badgecraft-element.js")
			.then(() => Boolean(customElements.get("badge-craft")))
			.catch(() => {
				loadPromise = null;
				return false;
			});
	}
	return loadPromise;
}
