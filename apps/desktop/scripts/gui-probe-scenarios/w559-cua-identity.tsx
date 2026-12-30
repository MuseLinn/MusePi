import { avatarPresetId } from "@musepi/client-ui-composer/src/composer/avatar-presets";
/**
 * W559 — CUA identity capsule avatars + pure-arrow virtual pointer.
 *
 * Avatar scenarios mount the real hidden capturer (`CuaIndicatorAvatarCapture`
 * with real AgentAvatar) and feed the resulting verified PNG data URL into
 * the real `indicatorHtml` page in an iframe over a busy desktop wash.
 * Pointer scenarios drive the real glow.html bridge, with a 4× iframe zoom so
 * the arrowhead/ring are visible in the saved frame.
 */
import { type CSSProperties, type ReactNode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
// @ts-expect-error -- main-process CJS carries no type declarations
import indicatorCjs from "../../electron/computer-indicator.cjs";
import glowHtmlBundle from "../../electron/glow.html" with { type: "text" };
import { type CuaAvatarCapture, type CuaHolderEntry, CuaIndicatorAvatarCapture } from "../../src/cua-indicator-avatars";
import { cuaAvatarSignature } from "../../src/lib/cua-avatar";
import type { GuiScenario } from "../gui-probe-helpers";
import { sleep } from "../gui-probe-helpers";

// Local mount avoids the shared helper's React act() dependency, which the
// browser production bundle drops under the Bun 1.5 toolchain (W563).
async function mount(element: ReactNode, container: HTMLElement): Promise<void> {
	const root = createRoot(container);
	root.render(element);
	await sleep(80);
}

const glowHtml = glowHtmlBundle as unknown as string;
const { indicatorHtml, sanitizeEntry } = indicatorCjs as {
	indicatorHtml(entries: unknown[], labels: Record<string, string>): string;
	sanitizeEntry(entry: unknown): unknown;
};

const BUSY = "repeating-linear-gradient(135deg, #24324a 0 26px, #314665 26px 52px, #3d587d 52px 78px)";
const LABELS = {
	stop: "停止",
	stopAll: "停止全部",
	letGo: "让它继续",
	state: "AI 正在操作桌面",
	waiting: "AI 正在等待",
};
const NOW = Date.now();

const ORB_HOLDER: CuaHolderEntry = {
	botId: "bot-orb",
	name: "鲸娘",
	appKey: "finder",
	appName: "Finder",
	task: "整理发布说明、核对版本号和下载链接，并检查更新日志",
	sinceTs: NOW - 125_000,
	level: "holding",
	color: "#4c8dff",
	botKnown: true,
	activity: { working: true, phase: "tool", tool: "bash", updatedAt: NOW },
};
const AORA_HOLDER: CuaHolderEntry = {
	botId: "bot-aora",
	name: "砥柱",
	appKey: "chrome",
	appName: "Chrome",
	task: "查发布清单",
	sinceTs: NOW - 42_000,
	level: "holding",
	color: "#22c55e",
	botKnown: true,
	avatar: "aora/pig",
	activity: { working: true, phase: "tool", tool: "grep", updatedAt: NOW },
};
const PET_WAITING_HOLDER: CuaHolderEntry = {
	botId: "bot-pet",
	name: "观澜",
	appKey: "notes",
	appName: "记事本",
	task: "等待批准后继续",
	sinceTs: NOW - 18_000,
	level: "waiting",
	color: "#c58a3a",
	botKnown: true,
	avatar: "pet/clover",
	material: "fluffy",
	activity: { working: true, phase: "awaiting-approval", tool: null, updatedAt: NOW },
};
const PET_SOLO_HOLDER: CuaHolderEntry = {
	botId: "bot-pet-solo",
	name: "绘匠",
	appKey: "browser",
	appName: "浏览器",
	task: "检查桌面应用更新并整理验证结果",
	sinceTs: NOW - 33_000,
	level: "holding",
	color: "#c58a3a",
	botKnown: true,
	avatar: "pet/clover",
	material: "fluffy",
	activity: { working: true, phase: "tool", tool: "bash", updatedAt: NOW },
};
const PHOTO_HOLDER: CuaHolderEntry = {
	botId: "bot-photo",
	name: "摄影师",
	appKey: "photo",
	appName: "照片",
	sinceTs: NOW - 8_000,
	level: "holding",
	color: "#f43f5e",
	botKnown: true,
	avatar: "photo",
	activity: { working: true, phase: "tool", tool: "read", updatedAt: NOW },
};
const FALLBACK_HOLDER: CuaHolderEntry = {
	botId: "bot-unknown",
	name: "Hagen",
	appKey: "desktop",
	appName: "Desktop",
	task: "手动桌面操作",
	sinceTs: NOW - 30_000,
	level: "holding",
	color: "#c58a3a",
	botKnown: false,
};

function makePhotoDataUrl(): string {
	const canvas = document.createElement("canvas");
	canvas.width = 64;
	canvas.height = 64;
	const ctx = canvas.getContext("2d");
	if (ctx) {
		const g = ctx.createLinearGradient(0, 0, 64, 64);
		g.addColorStop(0, "#f43f5e");
		g.addColorStop(1, "#f59e0b");
		ctx.fillStyle = g;
		ctx.fillRect(0, 0, 64, 64);
		ctx.fillStyle = "#fff";
		ctx.beginPath();
		ctx.arc(32, 26, 13, 0, Math.PI * 2);
		ctx.fill();
		ctx.fillRect(15, 43, 34, 16);
	}
	return canvas.toDataURL("image/png");
}

function AvatarStage({
	holders,
	photoSources = {},
	stageWidth,
}: {
	holders: CuaHolderEntry[];
	photoSources?: Record<string, string>;
	stageWidth: number;
}) {
	const [captures, setCaptures] = useState<Record<string, CuaAvatarCapture>>({});
	const [captureRevision, setCaptureRevision] = useState(0);
	const preset = avatarPresetId();
	const entries = holders.map(holder => {
		const expected = cuaAvatarSignature(holder, { photoSrc: photoSources[holder.botId], defaultPreset: preset });
		const capture = captures[holder.botId];
		return capture && capture.signature === expected
			? {
					...holder,
					avatarDataUrl: capture.dataUrl,
					avatarState: capture.state,
					avatarPreset: capture.preset,
				}
			: holder;
	});
	const html = indicatorHtml(
		entries.map(entry => sanitizeEntry(entry)).filter((entry): entry is object => entry !== null),
		LABELS,
	);
	return (
		<div
			className="w559-stage"
			data-w559-captures={Object.keys(captures).length}
			data-w559-capture-rev={captureRevision}
			style={{ width: stageWidth, padding: 18, boxSizing: "border-box", background: BUSY } as CSSProperties}
		>
			<CuaIndicatorAvatarCapture
				holders={holders}
				photoSources={photoSources}
				onCaptured={capture => {
					setCaptures(prev => ({ ...prev, [capture.botId]: capture }));
					setCaptureRevision(rev => rev + 1);
				}}
			/>
			<iframe
				title="indicator"
				data-w559-indicator=""
				srcDoc={html}
				style={{ display: "block", width: "100%", height: 112, border: 0, background: "transparent" }}
			/>
		</div>
	);
}

async function renderAvatarScene(
	root: HTMLElement,
	holders: CuaHolderEntry[],
	opts: { photoSources?: Record<string, string>; expectedCaptures?: number } = {},
): Promise<void> {
	localStorage.setItem("musepi-gui-avatar", "orbs");
	const stageWidth = Math.min(1080, Math.max(320, window.innerWidth - 60));
	await mount(<AvatarStage holders={holders} photoSources={opts.photoSources} stageWidth={stageWidth} />, root);
	const expected = opts.expectedCaptures ?? holders.filter(h => h.botKnown !== false).length;
	const deadline = Date.now() + 12_000;
	while (Date.now() < deadline) {
		const count = Number(root.querySelector(".w559-stage")?.getAttribute("data-w559-captures") ?? "0");
		if (count >= expected) break;
		await sleep(100);
	}
	await sleep(450);
}

const WAITING_ORB: CuaHolderEntry = {
	...ORB_HOLDER,
	level: "waiting",
	activity: { working: true, phase: "awaiting-approval", tool: null, updatedAt: NOW + 1 },
};

function StateUpdateStage({ from, to, stageWidth }: { from: CuaHolderEntry; to: CuaHolderEntry; stageWidth: number }) {
	const [holder, setHolder] = useState(from);
	useEffect(() => {
		const timer = window.setTimeout(() => setHolder(to), 1100);
		return () => window.clearTimeout(timer);
	}, [to]);
	return <AvatarStage holders={[holder]} stageWidth={stageWidth} />;
}

async function renderStateUpdateScene(root: HTMLElement): Promise<void> {
	localStorage.setItem("musepi-gui-avatar", "orbs");
	const stageWidth = Math.min(1080, Math.max(320, window.innerWidth - 60));
	await mount(<StateUpdateStage from={ORB_HOLDER} to={WAITING_ORB} stageWidth={stageWidth} />, root);
	const deadline = Date.now() + 12_000;
	while (Date.now() < deadline) {
		const stage = root.querySelector(".w559-stage");
		const revision = Number(stage?.getAttribute("data-w559-capture-rev") ?? "0");
		const doc = root.querySelector<HTMLIFrameElement>("iframe[data-w559-indicator]")?.contentDocument;
		const host = doc?.querySelector(".hang, .ava");
		const img = doc?.querySelector(".ava-img");
		if (revision >= 2 && host?.getAttribute("data-avatar-state") === "waiting" && img) break;
		await sleep(100);
	}
	await sleep(350);
}

function measureIndicator(body: ParentNode) {
	const frame = body.querySelector<HTMLIFrameElement>("iframe[data-w559-indicator]");
	const doc = frame?.contentDocument;
	const win = frame?.contentWindow;
	const host = doc?.querySelector<HTMLElement>(".hang, .ava");
	const img = doc?.querySelector<HTMLImageElement>(".hang .ava-img, .ava .ava-img");
	const bar = doc?.querySelector<HTMLElement>(".bar");
	const barSolo = doc?.querySelector<HTMLElement>(".bar--solo");
	const hostStyle = host && win ? win.getComputedStyle(host) : null;
	const imgStyle = img && win ? win.getComputedStyle(img) : null;
	const barStyle = bar && win ? win.getComputedStyle(bar) : null;
	const hostRect = host?.getBoundingClientRect();
	const barRect = bar?.getBoundingClientRect();
	const textRects = Array.from(doc?.querySelectorAll<HTMLElement>(".status, .text-main, .dur") ?? [])
		.map(el => el.getBoundingClientRect())
		.filter(rect => rect.width > 0 && rect.height > 0);
	const textTop = textRects.length > 0 ? Math.min(...textRects.map(rect => rect.top)) : Number.NaN;
	const avatarBottom = hostRect?.bottom ?? Number.NaN;
	const round = (value: number): number => (Number.isFinite(value) ? Math.round(value * 10) / 10 : 0);
	return {
		stage: body.querySelector(".w559-stage") !== null,
		bar: doc?.querySelectorAll(".bar").length ?? 0,
		solo: barSolo !== null,
		avatarImage: img !== null,
		avatarImageDecoded: img?.naturalWidth ?? 0,
		avatarState: host?.getAttribute("data-avatar-state") ?? "",
		avatarPreset: host?.getAttribute("data-avatar-preset") ?? "",
		avatarIsImage: host?.getAttribute("data-avatar-image") ?? "",
		avatarWidth: round(hostRect?.width ?? 0),
		avatarHeight: round(hostRect?.height ?? 0),
		avatarTop: round(hostRect?.top ?? 0),
		avatarBottom: round(avatarBottom),
		avatarBorderWidth: hostStyle?.borderTopWidth ?? "",
		avatarBorderStyle: hostStyle?.borderTopStyle ?? "",
		avatarBorderRadius: hostStyle?.borderRadius ?? "",
		avatarBoxShadow: hostStyle?.boxShadow ?? "",
		avatarOverflow: hostStyle?.overflow ?? "",
		avatarBackground: hostStyle?.backgroundColor ?? "",
		imgBorderRadius: imgStyle?.borderRadius ?? "",
		imgBorderStyle: imgStyle?.borderTopStyle ?? "",
		imgObjectFit: imgStyle?.objectFit ?? "",
		textTop: round(textTop),
		avatarClearance: Number.isFinite(textTop) && Number.isFinite(avatarBottom) ? round(textTop - avatarBottom) : -999,
		avatarPillOverlap:
			Number.isFinite(barRect?.top) && Number.isFinite(avatarBottom)
				? round(avatarBottom - (barRect?.top ?? 0))
				: -999,
		barTop: round(barRect?.top ?? 0),
		barBottom: round(barRect?.bottom ?? 0),
		barMarginTop: barStyle?.marginTop ?? "",
		bodyHeight: round(doc?.body?.getBoundingClientRect().height ?? 0),
		scrollHeight: doc?.documentElement?.scrollHeight ?? 0,
		monogram:
			doc?.querySelector<HTMLElement>(".hang:not(.hang--image), .ava:not(.ava--image)")?.textContent?.trim() ?? "",
		status: doc?.querySelector(".status")?.textContent?.trim() ?? "",
		taskTitle: doc?.querySelector(".text-main")?.getAttribute("title") ?? "",
		hasStop: doc?.querySelectorAll(".stop").length ?? 0,
		hasLetGo: doc?.querySelectorAll(".go").length ?? 0,
		barText: bar?.textContent?.replace(/\s+/g, " ").trim() ?? "",
		captureNodes: body.querySelectorAll("[data-cua-avatar-capture]").length,
		captureRevision: Number(body.querySelector(".w559-stage")?.getAttribute("data-w559-capture-rev") ?? "0"),
	};
}

function glowFrame(root: HTMLElement, accent: string): Promise<HTMLIFrameElement | null> {
	const stageWidth = Math.min(900, Math.max(320, window.innerWidth - 60));
	const zoom = Math.min(4, Math.max(1, stageWidth / 225));
	const stageHeight = Math.min(520, Math.ceil(130 * zoom));
	return mount(
		<div
			className="w559-stage w559-glow-stage"
			style={{
				width: stageWidth,
				height: stageHeight,
				overflow: "hidden",
				background: "#161a22",
				position: "relative",
			}}
		>
			<iframe
				title="glow"
				data-w559-glow=""
				srcDoc={glowHtml}
				style={{
					position: "absolute",
					left: 0,
					top: 0,
					width: 225,
					height: 130,
					border: 0,
					transform: `scale(${zoom})`,
					transformOrigin: "0 0",
					background: "transparent",
				}}
			/>
			<style>{`:root{--w559-accent:${accent}}`}</style>
		</div>,
		root,
	).then(() => root.querySelector<HTMLIFrameElement>("iframe[data-w559-glow]"));
}

async function bootGlow(
	root: HTMLElement,
	accent: string,
): Promise<{
	win: Window;
	bridge: { theme: (p: unknown) => void; target: (e: unknown) => void };
}> {
	await glowFrame(root, accent);
	let themeCb: ((p: unknown) => void) | null = null;
	let targetCb: ((e: unknown) => void) | null = null;
	for (let i = 0; i < 40; i++) {
		const frame = document.querySelector<HTMLIFrameElement>("iframe[data-w559-glow]");
		const win = frame?.contentWindow;
		if (win && !(win as unknown as { glowBridge?: unknown }).glowBridge) {
			(win as unknown as { glowBridge: unknown }).glowBridge = {
				onTheme: (cb: (p: unknown) => void) => {
					themeCb = cb;
				},
				onTarget: (cb: (e: unknown) => void) => {
					targetCb = cb;
				},
				onEnding: () => {},
				onRestart: () => {},
			};
		}
		if (win && themeCb && targetCb) return { win, bridge: { theme: themeCb, target: targetCb } };
		await sleep(50);
	}
	throw new Error("glow bridge did not install");
}

function measureGlow(body: ParentNode) {
	const frame = body.querySelector<HTMLIFrameElement>("iframe[data-w559-glow]");
	const doc = frame?.contentDocument;
	const win = frame?.contentWindow;
	const cursor = doc?.querySelector<HTMLElement>(".agent-cursor");
	const before = cursor ? win?.getComputedStyle(cursor, "::before") : null;
	const after = cursor ? win?.getComputedStyle(cursor, "::after") : null;
	const pressed = cursor?.classList.contains("is-pressed") ?? false;
	const lastKeyframe =
		cursor?.dataset.press === "true"
			? (cursor.getAnimations({ subtree: true }) ?? [])
					.filter((a: Animation) => a.effect && (a.effect as KeyframeEffect).target === cursor)
					.map((a: Animation) => (a as CSSAnimation).animationName ?? "")
					.join(",")
			: "";
	const clip = before?.clipPath ?? "";
	const transform = before?.transform ?? "";
	return {
		stage: body.querySelector(".w559-stage") !== null,
		cursorLive: cursor?.classList.contains("is-live") ?? false,
		clipPath: clip,
		pureArrow: /polygon\(0(?:px|%) 0(?:px|%), 0(?:px|%) 100%, 26% 76%, 44% 68%, 100% 62%\)/i.test(clip),
		pressScale: /matrix\(0\.89/.test(transform),
		arrowBackground: before?.backgroundColor ?? "",
		afterOpacity: after?.opacity ?? "",
		afterAnimationName: after?.animationName ?? "",
		pressed,
		pressAnimation: lastKeyframe,
		arrowTransform: transform,
		arrowFilter: before?.filter ?? "",
		targetLive: doc?.querySelectorAll(".target.is-live").length ?? 0,
		targetLabel: doc?.querySelector(".target-label")?.textContent?.trim() ?? "",
		cursorLabel: doc?.querySelector(".agent-cursor-label")?.textContent?.trim() ?? "",
	};
}

const POINT_EVENT = {
	kind: "click",
	rect: { x: 58, y: 28, width: 122, height: 68 },
	point: { x: 42, y: 42 },
	title: "保存",
};

// W562 solo hanging face: 40px transparent PNG with no ring/crop, floating
// partly on the pill's top edge (~8px overlap) while clearing the text band.
const SOLO_IMAGE_EXPECT = {
	solo: true,
	avatarWidth: 40,
	avatarHeight: 40,
	avatarTop: { min: 4 },
	avatarBorderWidth: "0px",
	avatarBorderRadius: "0px",
	avatarBoxShadow: "none",
	avatarOverflow: "visible",
	imgBorderRadius: "0px",
	imgObjectFit: "contain",
	avatarClearance: { min: 1 },
	avatarPillOverlap: { min: 5 },
	barMarginTop: "44px",
	bodyHeight: { min: 84 },
} as const;

export default {
	"w559-indicator-orb-running": {
		capture: ".w559-stage",
		async render(root) {
			await renderAvatarScene(root, [ORB_HOLDER], { expectedCaptures: 1 });
		},
		measure: measureIndicator,
		expect: {
			...SOLO_IMAGE_EXPECT,
			stage: true,
			bar: 1,
			avatarImage: true,
			avatarImageDecoded: { min: 32 },
			avatarState: "working",
			avatarPreset: "orbs",
			avatarIsImage: "true",
			taskTitle: "整理发布说明、核对版本号和下载链接，并检查更新日志",
			hasStop: 1,
			hasLetGo: 0,
		},
	},
	"w559-indicator-aora-running": {
		capture: ".w559-stage",
		async render(root) {
			await renderAvatarScene(root, [AORA_HOLDER], { expectedCaptures: 1 });
		},
		measure: measureIndicator,
		expect: {
			...SOLO_IMAGE_EXPECT,
			stage: true,
			bar: 1,
			avatarImage: true,
			avatarImageDecoded: { min: 32 },
			avatarState: "searching",
			avatarPreset: "aora",
			avatarIsImage: "true",
			hasStop: 1,
		},
	},
	"w559-indicator-pet-waiting": {
		capture: ".w559-stage",
		async render(root) {
			await renderAvatarScene(root, [PET_WAITING_HOLDER], { expectedCaptures: 1 });
		},
		measure: measureIndicator,
		expect: {
			stage: true,
			bar: 1,
			solo: false,
			avatarWidth: 18,
			avatarHeight: 18,
			avatarBorderRadius: "50%",
			imgBorderRadius: "50%",
			imgObjectFit: "cover",
			avatarImage: true,
			avatarImageDecoded: { min: 32 },
			avatarState: "waiting",
			avatarPreset: "pet",
			avatarIsImage: "true",
			hasLetGo: 1,
			hasStop: 0,
			status: "AI 正在等待",
		},
	},
	"w562-indicator-pet-hanging": {
		capture: ".w559-stage",
		async render(root) {
			await renderAvatarScene(root, [PET_SOLO_HOLDER], { expectedCaptures: 1 });
		},
		measure: measureIndicator,
		expect: {
			...SOLO_IMAGE_EXPECT,
			stage: true,
			bar: 1,
			avatarImage: true,
			avatarImageDecoded: { min: 32 },
			avatarState: "working",
			avatarPreset: "pet",
			avatarIsImage: "true",
			taskTitle: "检查桌面应用更新并整理验证结果",
			hasStop: 1,
		},
	},
	"w559-indicator-photo": {
		capture: ".w559-stage",
		async render(root) {
			const photo = makePhotoDataUrl();
			await renderAvatarScene(root, [PHOTO_HOLDER], {
				photoSources: { [PHOTO_HOLDER.botId]: photo },
				expectedCaptures: 1,
			});
		},
		measure: measureIndicator,
		expect: {
			...SOLO_IMAGE_EXPECT,
			stage: true,
			bar: 1,
			avatarImage: true,
			avatarImageDecoded: { min: 32 },
			avatarState: "searching",
			avatarPreset: "photo",
			avatarIsImage: "true",
			hasStop: 1,
		},
	},
	"w559-indicator-fallback-monogram": {
		capture: ".w559-stage",
		async render(root) {
			await renderAvatarScene(root, [FALLBACK_HOLDER], { expectedCaptures: 0 });
		},
		measure: measureIndicator,
		expect: {
			stage: true,
			bar: 1,
			solo: true,
			avatarImage: false,
			avatarImageDecoded: 0,
			avatarIsImage: "",
			avatarBorderRadius: "50%",
			monogram: "H",
			hasStop: 1,
		},
	},
	"w559-indicator-state-update": {
		capture: ".w559-stage",
		async render(root) {
			await renderStateUpdateScene(root);
		},
		measure: measureIndicator,
		expect: {
			stage: true,
			bar: 1,
			solo: false,
			avatarWidth: 18,
			avatarHeight: 18,
			captureRevision: { min: 2 },
			avatarImage: true,
			avatarImageDecoded: { min: 32 },
			avatarState: "waiting",
			avatarPreset: "orbs",
			avatarIsImage: "true",
			status: "AI 正在等待",
			hasLetGo: 1,
			hasStop: 0,
		},
	},
	"w559-pointer-arrow-zoom": {
		capture: ".w559-stage",
		async render(root) {
			const { bridge } = await bootGlow(root, "#4c8dff");
			bridge.theme({ accent: "#4c8dff" });
			bridge.target(POINT_EVENT);
			await sleep(560);
		},
		measure: measureGlow,
		expect: {
			stage: true,
			cursorLive: true,
			pureArrow: true,
			afterOpacity: "0",
			afterAnimationName: "none",
			pressed: false,
			pressScale: false,
			targetLive: 1,
			targetLabel: "点击 · 保存",
			cursorLabel: "点击",
		},
	},
	"w559-pointer-pressed-zoom": {
		capture: ".w559-stage",
		async render(root) {
			const { win, bridge } = await bootGlow(root, "#4c8dff");
			bridge.theme({ accent: "#4c8dff" });
			bridge.target(POINT_EVENT);
			await sleep(40);
			const doc = win.document;
			const cursor = doc.querySelector<HTMLElement>(".agent-cursor");
			if (cursor?.classList.contains("is-pressed")) {
				// Freeze the real 200ms press + ring pulse mid-flight for the
				// static screenshot; the measurement still proves the real
				// click event applied `.is-pressed` and the ring animation.
				for (let id = 1; id < 200; id++) win.clearTimeout(id);
				cursor.classList.add("is-pressed");
				cursor.dataset.press = "true";
				for (const anim of cursor.getAnimations({ subtree: true }) ?? []) {
					if ((anim as CSSAnimation).animationName === "ring-pulse") anim.pause();
				}
			}
			await sleep(80);
		},
		measure(body) {
			const m = measureGlow(body);
			return {
				...m,
				pressAnimation: m.pressAnimation || m.afterAnimationName,
			};
		},
		expect: {
			stage: true,
			cursorLive: true,
			pureArrow: true,
			pressed: true,
			pressScale: true,
			afterAnimationName: "ring-pulse",
			targetLive: 1,
			targetLabel: "点击 · 保存",
		},
	},
} satisfies Record<string, GuiScenario>;
