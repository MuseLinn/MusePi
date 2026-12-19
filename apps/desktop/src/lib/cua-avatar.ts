/**
 * Pure identity → avatar recipe for the OS computer-use identity capsule.
 *
 * The OS capsule window is a sandboxed data-URL document with no app bundle,
 * so the renderer resolves the bot's real face here, renders the actual
 * `AgentAvatar` offscreen, and sends only a verified PNG data URL to main.
 * Keeping the resolution pure makes the state/face mapping testable without
 * DOM rasterization.
 */
import type { AgentPhase, AgentSignals } from "@musepi/client-core/src/lib/agent-signals";
import { type BotFace, type BotFaceColor, type BotMaterial, botFace } from "@musepi/client-core/src/lib/bot-face";
import { botFaceSignals, botFaceState } from "@musepi/client-core/src/lib/bot-face-state";
import { isPhotoAvatar } from "@musepi/client-core/src/lib/bot-photo";
import type { OrbState } from "@musepi/client-core/src/vendor/thinking-orbs";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";

interface CuaHolderActivity {
	phase?: string;
	working?: boolean;
	tool?: string | null;
	updatedAt?: number;
}

export interface CuaHolderEntry {
	botId: string;
	name: string;
	appKey?: string;
	appName?: string;
	task?: string;
	sinceTs?: number;
	level?: string;
	color?: string;
	/** False when the daemon could not resolve the bot record (`bot-x` fallback). */
	botKnown?: boolean;
	avatar?: string;
	mascotFaceColor?: string;
	material?: string;
	defaultMood?: string;
	activity?: CuaHolderActivity | null;
	/** Avatar image produced by the renderer (PNG data URL, verified by main). */
	avatarDataUrl?: string;
	avatarState?: string;
	avatarPreset?: string;
}

export interface CuaAvatarCapture {
	botId: string;
	signature: string;
	dataUrl: string;
	state: string;
	preset: string;
}

export interface CuaAvatarResolution {
	botId: string;
	face: BotFace;
	/** Concrete preset handed to AgentAvatar (photo included; never undefined). */
	preset: string;
	seed: string;
	tint?: string;
	faceColor?: BotFaceColor;
	material?: BotMaterial;
	style?: string;
	pinnedMood?: string;
	/** Effective compact state (pinned defaultMood wins; waiting holder is always waiting). */
	state: OrbState;
	signals: AgentSignals;
	photoSrc?: string;
	waiting: boolean;
	/** True when the real identity can be rasterized; false → monogram fallback. */
	capturable: boolean;
	signature: string;
}

export const CUA_AVATAR_CAPTURE_SIZE = 64;
export const CUA_AVATAR_CAPTURE_PIXEL_RATIO = 2;
/** Must match the sanitizer in electron/computer-indicator.cjs. */
export const CUA_AVATAR_MAX_DATA_URL = 160 * 1024;
/** Uploaded-photo source ceiling (daemon's decoded face budget is 256 KiB). */
export const CUA_AVATAR_PHOTO_INPUT_MAX = 512 * 1024;

const FACE_IDS: readonly string[] = AVATAR_PRESETS.map(preset => preset.id);
const PHOTO_AVATAR = "photo";
const ORB_STATES: readonly string[] = [
	"listening",
	"working",
	"searching",
	"solving",
	"composing",
	"shaping",
	"waiting",
];
const HEX_COLOR = /^#[0-9a-fA-F]{3,8}$/;
const SAFE_IMAGE_DATA_URL = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

function hashText(value: string): string {
	let hash = 0x811c9dc5;
	for (let i = 0; i < value.length; i++) {
		hash ^= value.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return (hash >>> 0).toString(16).padStart(8, "0");
}

function isOrbState(value: unknown): value is OrbState {
	return typeof value === "string" && ORB_STATES.includes(value);
}

function validPhotoSource(value: unknown): string | undefined {
	if (typeof value !== "string" || value.length > CUA_AVATAR_PHOTO_INPUT_MAX) return undefined;
	return SAFE_IMAGE_DATA_URL.test(value) ? value : undefined;
}

/** Stable capture key: only avatar-relevant facts, never app/task text. */
export function cuaAvatarSignature(
	entry: CuaHolderEntry,
	opts: { photoSrc?: string; defaultPreset?: string } = {},
): string {
	const face = botFace(
		{
			id: entry.botId,
			avatar: entry.avatar,
			mascotFaceColor: entry.mascotFaceColor,
			material: entry.material,
		},
		FACE_IDS,
	);
	const defaultPreset = opts.defaultPreset && FACE_IDS.includes(opts.defaultPreset) ? opts.defaultPreset : "orbs";
	const pinned = entry.defaultMood && ORB_STATES.includes(entry.defaultMood) ? entry.defaultMood : "auto";
	const activity = entry.activity ?? null;
	return [
		entry.botKnown === false ? "unknown" : "known",
		entry.botId,
		entry.color?.trim() ?? "",
		face.preset ?? "",
		face.seed,
		face.style ?? "",
		face.faceColor ?? "",
		face.material ?? "",
		pinned,
		entry.level === "waiting" ? "waiting" : "operating",
		activity?.phase ?? "",
		activity?.working === true ? "1" : "0",
		activity?.tool ?? "",
		activity?.updatedAt ?? "",
		face.preset === PHOTO_AVATAR || isPhotoAvatar(entry.avatar)
			? `photo:${opts.photoSrc ? hashText(opts.photoSrc) : "missing"}`
			: defaultPreset,
	].join("|");
}

export function cuaPhotoFingerprint(value: string | undefined): string {
	return value ? hashText(value) : "";
}

/** Resolve the real avatar recipe (or explicit monogram fallback conditions). */
export function resolveCuaAvatar(
	entry: CuaHolderEntry,
	opts: { photoSrc?: string; defaultPreset?: string } = {},
): CuaAvatarResolution {
	const face = botFace(
		{
			id: entry.botId,
			avatar: entry.avatar,
			mascotFaceColor: entry.mascotFaceColor,
			material: entry.material,
		},
		FACE_IDS,
	);
	const defaultPreset = opts.defaultPreset && FACE_IDS.includes(opts.defaultPreset) ? opts.defaultPreset : "orbs";
	const wantsPhoto = face.preset === PHOTO_AVATAR || isPhotoAvatar(entry.avatar);
	const photoSrc = wantsPhoto ? validPhotoSource(opts.photoSrc) : undefined;
	const preset = wantsPhoto ? PHOTO_AVATAR : (face.preset ?? defaultPreset);
	const waiting = entry.level === "waiting";
	const activity = entry.activity ?? null;
	const baseSignals = botFaceSignals(activity);
	const signals: AgentSignals = waiting
		? {
				...(activity ? baseSignals : { phase: "tool" as AgentPhase, activity: "working" as const }),
				approvals: Math.max(1, baseSignals.approvals ?? 0),
			}
		: activity
			? baseSignals
			: { phase: "tool" as AgentPhase, activity: "working" as const };
	const derivedState: OrbState = waiting ? "waiting" : activity ? botFaceState(activity) : "working";
	const pinned = isOrbState(entry.defaultMood) ? entry.defaultMood : undefined;
	const state = pinned ?? derivedState;
	const tint = typeof entry.color === "string" && HEX_COLOR.test(entry.color.trim()) ? entry.color.trim() : undefined;
	const hasIdentity = Boolean(entry.botId.trim()) && entry.botKnown !== false;
	const capturable = hasIdentity && !(wantsPhoto && !photoSrc);
	return {
		botId: entry.botId,
		face,
		preset,
		seed: face.seed,
		...(tint ? { tint } : {}),
		...(face.faceColor ? { faceColor: face.faceColor } : {}),
		...(face.material ? { material: face.material } : {}),
		...(face.style ? { style: face.style } : {}),
		...(entry.defaultMood && isOrbState(entry.defaultMood) ? { pinnedMood: entry.defaultMood } : {}),
		state,
		signals,
		...(photoSrc ? { photoSrc } : {}),
		waiting,
		capturable,
		signature: cuaAvatarSignature(entry, { photoSrc: opts.photoSrc, defaultPreset }),
	};
}
