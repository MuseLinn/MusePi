/**
 * W546 — merged desktop CUA/identity top visuals.
 *
 * Composite stage: a mock desktop + MusePi-like app window carrying the real
 * in-app ComputerViewerPipView, the real OS identity capsule (indicatorHtml in
 * a centered iframe) and the real glow overlay page (glow.html iframe with a
 * fake bridge feeding accent + target/pointer). Scenarios cover idle, tool
 * open/not running, live run with real input (default PiP chip), expanded PiP
 * card, dismissed chip, waiting for approval/takeover (PiP hidden), multiple
 * holders, and the ended run's retained thumbnail.
 */
import { ApprovalCard } from "@musepi/client-core/src/components/ApprovalCard";
import { ComputerViewerPipView } from "@musepi/client-core/src/components/shell/ComputerViewerPip";
import type { CSSProperties, ReactElement } from "react";
import { useEffect, useState } from "react";
// @ts-expect-error -- main-process CJS carries no type declarations
import indicatorCjs from "../../electron/computer-indicator.cjs";
import glowHtmlBundle from "../../electron/glow.html" with { type: "text" };
import type { GuiScenario } from "../gui-probe-helpers";
import { countAll, mount, sleep } from "../gui-probe-helpers";

const glowHtml = glowHtmlBundle as unknown as string;
const { indicatorHtml, sanitizeEntry } = indicatorCjs as {
	indicatorHtml(entries: unknown[], labels: Record<string, string>): string;
	sanitizeEntry(entry: unknown): unknown | null;
};

const NOW = Date.now();
const CAPSULE_LABELS = {
	stop: "停止",
	stopAll: "停止全部",
	letGo: "让它继续",
	state: "AI 正在操作桌面",
	waiting: "AI 正在等待",
};

const SOLO = {
	botId: "hagen",
	name: "Hagen",
	appKey: "notes",
	appName: "记事本",
	task: "整理发布说明并核对数字",
	sinceTs: NOW - 125_000,
	level: "holding",
	color: "#4c8dff",
};
const WAITING = { ...SOLO, level: "waiting", color: "#c58a3a" };
const SECOND = {
	botId: "dizhu",
	name: "砥柱",
	appKey: "chrome",
	appName: "Chrome",
	task: "查发布清单",
	sinceTs: NOW - 42_000,
	level: "holding",
	color: "#3fa577",
};

const MOCK_SCREENSHOT_SVG =
	`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400">` +
	`<rect width="640" height="400" fill="#dfe6f0"/>` +
	`<rect x="26" y="24" width="588" height="352" rx="12" fill="#f7f9fc"/>` +
	`<rect x="26" y="24" width="588" height="34" rx="12" fill="#e6ecf5"/>` +
	`<circle cx="46" cy="41" r="5" fill="#d76a5b"/><circle cx="62" cy="41" r="5" fill="#d9b14e"/><circle cx="78" cy="41" r="5" fill="#62b07b"/>` +
	`<rect x="54" y="88" width="150" height="12" rx="6" fill="#26354a"/>` +
	`<rect x="54" y="114" width="480" height="9" rx="4" fill="#9aa8ba"/><rect x="54" y="134" width="420" height="9" rx="4" fill="#b5c0cf"/>` +
	`<rect x="54" y="170" width="190" height="120" rx="10" fill="#c7d5e8"/><rect x="266" y="170" width="290" height="52" rx="10" fill="#e1e9f3"/><rect x="266" y="238" width="290" height="52" rx="10" fill="#eef2f8"/>` +
	`<rect x="150" y="322" width="340" height="32" rx="16" fill="#ffffff" stroke="#b8c5d6"/>` +
	`</svg>`;
const MOCK_SCREENSHOT_B64 = btoa(MOCK_SCREENSHOT_SVG);

function computerTools(active: boolean) {
	if (!active) return new Map();
	return new Map([
		[
			"call-1",
			{
				toolCallId: "call-1",
				toolName: "computer",
				partialResult: {
					details: {
						readOnly: false,
						inputEvents: [{ kind: "click", title: "保存发布说明", app: "记事本" }],
						viewer: {
							data: MOCK_SCREENSHOT_B64,
							mimeType: "image/svg+xml",
							width: 640,
							height: 400,
							target: "记事本",
							at: NOW,
						},
					},
				},
			},
		],
	]);
}

function capsuleDoc(entries: unknown[]): string {
	const cleaned = entries.map(entry => sanitizeEntry(entry)).filter(entry => entry !== null);
	return indicatorHtml(cleaned, CAPSULE_LABELS).replace(
		"</head>",
		`<style>html,body{width:100%;height:100%;display:flex;justify-content:center;align-items:flex-start;overflow:hidden}.bar{max-width:calc(100vw - 24px)}</style></head>`,
	);
}

interface StageOptions {
	active: boolean;
	blocked?: boolean;
	holders: unknown[];
	/** Relative state for the in-app PiP: expanded card, dismissed, ended thumb, or default chip. */
	pip?: "chip" | "expanded" | "dismissed" | "ended" | "hidden";
	/** No glow iframe at all (idle/ended). */
	glow?: boolean;
	/** Click the approval decision is pending on; when set the app window shows it. */
	approval?: boolean;
}

/** Starts a run, then clears activeTools so the retained recent thumbnail renders. */
function EndedPipView(): ReactElement {
	const [tools, setTools] = useState<Map<string, unknown>>(() => computerTools(true) as Map<string, unknown>);
	useEffect(() => {
		const timer = setTimeout(() => setTools(new Map()), 40);
		return () => clearTimeout(timer);
	}, []);
	return <ComputerViewerPipView activeTools={tools as never} sessionKey="w546-ended" blocked={false} />;
}

function MockApp({
	active,
	blocked,
	pip,
	approval,
}: {
	active: boolean;
	blocked: boolean;
	pip: "chip" | "expanded" | "dismissed" | "ended" | "hidden";
	approval: boolean;
}): ReactElement {
	const pipBlocked = Boolean(blocked || approval);
	const showPip = pip !== "hidden" && !approval;
	return (
		<div className="w546-app">
			<div className="w546-titlebar">
				<span className="w546-dot" />
				<span className="w546-dot" />
				<span className="w546-dot" />
				<span className="w546-appname">MusePi</span>
				<span className="w546-appmeta">工作台</span>
			</div>
			<div className="w546-content">
				<div className="w546-chat-title">整理发布说明</div>
				<div className="w546-line w546-line--bold" />
				<div className="w546-line" />
				<div className="w546-line w546-line--short" />
				<div className="w546-mock-note">桌面操作 · 记事本</div>
				{showPip ? (
					<div
						className="gui-pip-host"
						data-w546-pip-host
						style={{ "--chat-composer-inset": "64px" } as CSSProperties}
					>
						{pip === "ended" ? (
							<EndedPipView />
						) : (
							<ComputerViewerPipView
								activeTools={computerTools(active) as never}
								sessionKey="w546-session"
								blocked={pipBlocked}
							/>
						)}
					</div>
				) : null}
				{approval ? (
					<div className="w546-approval-slot">
						<ApprovalCard
							requestId="w546-waiting"
							tool="computer"
							prompt={"等待你确认\n\nReason: 桌面操作停在确认前，交接后才会继续"}
							onDecide={() => {}}
						/>
					</div>
				) : null}
				<div className="w546-composer">
					<span>给 Hagen 发消息…</span>
				</div>
			</div>
		</div>
	);
}

async function mountGlow(
	root: HTMLElement,
	options: { accent: string; target?: { kind: string; title: string } },
): Promise<void> {
	const iframe = root.querySelector<HTMLIFrameElement>("iframe[data-w546-glow]");
	const win = iframe?.contentWindow;
	if (!win) return;
	const stage = root.querySelector<HTMLElement>(".w546-stage");
	if (!stage) return;
	const w = stage.clientWidth;
	const h = stage.clientHeight;
	const cbs: {
		theme: ((payload: unknown) => void) | null;
		target: ((ev: unknown) => void) | null;
	} = { theme: null, target: null };
	(win as unknown as { glowBridge: unknown }).glowBridge = {
		onTheme: (cb: (p: unknown) => void) => {
			cbs.theme = cb;
		},
		onTarget: (cb: (e: never) => void) => {
			cbs.target = cb as (e: unknown) => void;
		},
		onEnding: () => {},
		onRestart: () => {},
	};
	await sleep(240);
	cbs.theme?.({ accent: options.accent });
	if (options.target) {
		// Frame the mock app window (7% side inset, 82px top, 44px bottom).
		const rect = { x: Math.round(w * 0.07), y: 82, width: Math.round(w * 0.86), height: Math.round(h - 126) };
		cbs.target?.({
			kind: options.target.kind,
			rect,
			point: { x: Math.round(rect.x + rect.width * 0.56), y: Math.round(rect.y + rect.height * 0.46) },
			title: options.target.title,
			app: "记事本",
		});
	}
	await sleep(520);
}

function stageCss(): React.ReactElement {
	return (
		<style>{`
			.w546-stage{position:relative;width:100%;height:640px;overflow:hidden;border-radius:18px;background:radial-gradient(120% 120% at 18% 0%, color-mix(in oklab, var(--color-accent,#4c8dff) 20%, var(--color-background,#11151c)), var(--color-background,#11151c) 64%);color:var(--color-text,#e8edf5)}
			.w546-app{position:absolute;left:7%;right:7%;top:82px;bottom:44px;display:flex;flex-direction:column;overflow:hidden;border-radius:16px;border:1px solid color-mix(in oklab, var(--color-text,#fff) 14%, transparent);background:var(--color-surface,#1a1f29);box-shadow:0 24px 60px rgba(0,0,0,.32)}
			.w546-titlebar{display:flex;align-items:center;gap:6px;height:34px;flex:none;padding:0 12px;background:color-mix(in oklab, var(--color-surface-raised,#252b36) 74%, transparent);border-bottom:1px solid color-mix(in oklab, var(--color-text,#fff) 8%, transparent);font-size:11px;color:var(--color-text-muted,#9aa6b5)}
			.w546-dot{width:8px;height:8px;border-radius:50%;background:color-mix(in oklab, var(--color-text,#fff) 22%, transparent);flex:none}
			.w546-appname{margin-left:6px;font-weight:600;color:var(--color-text,#e8edf5)}
			.w546-appmeta{margin-left:auto;color:var(--color-text-faint,#7e8b9b)}
			.w546-content{position:relative;flex:1 1 auto;min-height:0;padding:16px 18px;display:flex;flex-direction:column;gap:9px}
			.w546-chat-title{font-size:14px;font-weight:600;color:var(--color-text,#e8edf5)}
			.w546-line{height:8px;border-radius:4px;background:color-mix(in oklab, var(--color-text,#fff) 12%, transparent)}
			.w546-line--bold{width:46%;height:10px;background:color-mix(in oklab, var(--color-text,#fff) 20%, transparent)}
			.w546-line--short{width:62%}
			.w546-mock-note{margin-top:4px;font-size:11.5px;color:var(--color-text-faint,#7e8b9b)}
			.w546-composer{position:absolute;left:18px;right:18px;bottom:12px;height:44px;display:flex;align-items:center;padding:0 14px;border-radius:14px;border:1px solid color-mix(in oklab, var(--color-text,#fff) 14%, transparent);background:color-mix(in oklab, var(--color-surface-raised,#252b36) 82%, transparent);font-size:12px;color:var(--color-text-faint,#7e8b9b)}
			.w546-top{position:absolute;top:6px;left:0;right:0;display:flex;justify-content:center;z-index:30;pointer-events:none}
			.w546-top iframe{width:min(100%, 760px);height:112px;border:0;background:transparent;display:block}
			.w546-glow{position:absolute;inset:0;width:100%;height:100%;border:0;background:transparent;z-index:40;pointer-events:none}
			.w546-approval-slot{display:flex;justify-content:center;margin-top:auto;margin-bottom:64px;position:relative;z-index:6}
			.w546-approval-slot .gui-approval-wrap{width:100%;max-width:420px;margin:0}
			@media (max-width: 520px){
				.w546-app{left:5%;right:5%;top:76px;bottom:28px}
				.w546-content{padding:12px 12px}
				.w546-composer{left:12px;right:12px;bottom:10px}
				.w546-approval-slot{margin-bottom:58px}
			}
		`}</style>
	);
}

async function renderStage(root: HTMLElement, options: StageOptions): Promise<void> {
	const pip = options.pip ?? "chip";
	// The probe's #root is max-width-only and can collapse inside the harness
	// layout; give it a definite width so the fluid stage measures like the app.
	root.style.width = "min(100%, 880px)";
	root.style.overflow = "visible";
	const active = options.active;
	const blocked = Boolean(options.blocked);
	const holders = options.holders;
	await mount(
		<div className="w546-stage" data-w546-stage>
			{stageCss()}
			<MockApp active={active} blocked={blocked} pip={pip} approval={Boolean(options.approval)} />
			{holders.length > 0 ? (
				<div className="w546-top" data-w546-capsule>
					<iframe title="电脑身份胶囊" data-w546-identity srcDoc={capsuleDoc(holders)} />
				</div>
			) : null}
			{options.glow ? (
				<iframe
					title="Glow 覆盖层"
					data-w546-glow
					className="w546-glow"
					srcDoc={glowHtml}
					// The iframe is a document of its own; the mock target is fed after mount.
				/>
			) : null}
		</div>,
		root,
	);
	await sleep(320);
	// Expand / dismiss the real PiP chip by clicking it, exactly as a user would.
	if (pip === "expanded") {
		const chip = root.querySelector<HTMLButtonElement>(".cvp-chip-main");
		chip?.click();
		await sleep(260);
	}
	if (pip === "dismissed") {
		const close = root.querySelector<HTMLButtonElement>(".cvp-chip-close");
		close?.click();
		await sleep(200);
	}
	if (options.glow && active) {
		await mountGlow(root, {
			accent:
				typeof holders[0] === "object" && holders[0] !== null
					? String((holders[0] as { color?: string }).color ?? "#4c8dff")
					: "#4c8dff",
			target: { kind: "click", title: "保存" },
		});
	}
}

function measureStage(body: ParentNode) {
	const stage = body.querySelector<HTMLElement>(".w546-stage");
	const capsuleIframe = body.querySelector<HTMLIFrameElement>("iframe[data-w546-identity]");
	const capsuleDoc = capsuleIframe?.contentDocument;
	const capsuleBar = capsuleDoc?.querySelector<HTMLElement>(".bar");
	const glowIframe = body.querySelector<HTMLIFrameElement>("iframe[data-w546-glow]");
	const glowDoc = glowIframe?.contentDocument;
	const pip = body.querySelector<HTMLElement>(".cvp");
	const chip = body.querySelector<HTMLElement>(".cvp-chip");
	const cards = body.querySelector<HTMLElement>(".cvp-card");
	const thumb = body.querySelector<HTMLElement>(".cvp-thumb");
	const approval = body.querySelector<HTMLElement>(".gui-approval-card");
	let overflow = 0;
	const addOverflow = (node: HTMLElement | null | undefined): void => {
		if (!node) return;
		overflow = Math.max(overflow, node.scrollWidth - node.clientWidth);
	};
	addOverflow(stage);
	addOverflow(pip);
	addOverflow(approval);
	if (capsuleDoc?.documentElement) {
		overflow = Math.max(overflow, capsuleDoc.documentElement.scrollWidth - capsuleDoc.documentElement.clientWidth);
	}
	if (capsuleBar) overflow = Math.max(overflow, capsuleBar.scrollWidth - capsuleBar.clientWidth);
	if (capsuleDoc?.body) overflow = Math.max(overflow, capsuleDoc.body.scrollWidth - capsuleDoc.body.clientWidth);
	return {
		stagePresent: stage !== null,
		capsules: capsuleDoc ? (capsuleDoc.querySelectorAll(".bar").length ?? 0) : 0,
		capsuleStatus: capsuleBar?.querySelector(".status")?.textContent?.trim() ?? "",
		capsuleHolders: capsuleDoc ? (capsuleDoc.querySelectorAll(".hang, .entry").length ?? 0) : 0,
		capsuleStops: capsuleDoc ? (capsuleDoc.querySelectorAll(".stop").length ?? 0) : 0,
		capsuleLetGo: capsuleDoc ? (capsuleDoc.querySelectorAll(".go").length ?? 0) : 0,
		capsuleBarText: capsuleBar?.textContent?.replace(/\s+/g, " ").trim() ?? "",
		glowPresent: glowIframe !== null,
		glowBadge: glowDoc ? (glowDoc.querySelectorAll(".badge").length ?? 0) : 0,
		glowBotLabel: glowDoc ? (glowDoc.querySelectorAll(".bot-label").length ?? 0) : 0,
		glowTarget: glowDoc ? (glowDoc.querySelectorAll(".target.is-live").length ?? 0) : 0,
		glowPointer: glowDoc ? (glowDoc.querySelectorAll(".agent-cursor.is-live").length ?? 0) : 0,
		glowTargetLabel: glowDoc?.querySelector(".target-label")?.textContent?.trim() ?? "",
		glowPointerLabel: glowDoc?.querySelector(".agent-cursor-label")?.textContent?.trim() ?? "",
		pipPresent: pip !== null,
		pipRunning: pip?.getAttribute("data-running") ?? null,
		pipExpanded: pip?.getAttribute("data-expanded") ?? null,
		pipVariant: pip?.getAttribute("data-variant") ?? null,
		pipChip: chip !== null ? 1 : 0,
		pipChipTitle: chip?.querySelector(".cvp-chip-title")?.textContent?.trim() ?? "",
		pipChipAction: chip?.querySelector(".cvp-chip-action")?.textContent?.trim() ?? "",
		pipCard: cards !== null ? 1 : 0,
		pipFrames: body.querySelectorAll(".cvp img").length,
		pipThumb: thumb !== null ? 1 : 0,
		approvalCards: approval !== null ? 1 : 0,
		overflowPx: overflow,
	};
}

const STAGE_BASE = {
	stagePresent: true,
	glowBadge: 0,
	glowBotLabel: 0,
	overflowPx: 0,
};

export default {
	"w546-stage-idle": {
		capture: ".w546-stage",
		async render(root) {
			await renderStage(root, { active: false, holders: [] });
		},
		measure: measureStage,
		expect: {
			...STAGE_BASE,
			capsules: 0,
			glowPresent: false,
			pipPresent: false,
		},
	},
	"w546-stage-running-chip": {
		capture: ".w546-stage",
		async render(root) {
			await renderStage(root, { active: true, holders: [SOLO], glow: true, pip: "chip" });
		},
		measure: measureStage,
		expect: {
			...STAGE_BASE,
			capsules: 1,
			capsuleStatus: "AI 正在操作桌面",
			capsuleHolders: 1,
			capsuleStops: 1,
			capsuleLetGo: 0,
			glowPresent: true,
			glowTarget: 1,
			glowPointer: 1,
			glowTargetLabel: "点击 · 保存",
			glowPointerLabel: "点击",
			pipPresent: true,
			pipRunning: "true",
			pipExpanded: "false",
			pipVariant: "chip",
			pipChip: 1,
			pipChipTitle: "正在操作桌面",
			pipChipAction: "点击 · 保存发布说明",
			pipCard: 0,
			pipFrames: 0,
		},
	},
	"w546-stage-running-expanded": {
		capture: ".w546-stage",
		async render(root) {
			await renderStage(root, { active: true, holders: [SOLO], glow: true, pip: "expanded" });
		},
		measure: measureStage,
		expect: {
			...STAGE_BASE,
			capsules: 1,
			capsuleStatus: "AI 正在操作桌面",
			glowPresent: true,
			glowTarget: 1,
			pipPresent: true,
			pipRunning: "true",
			pipExpanded: "true",
			pipVariant: "card",
			pipChip: 0,
			pipCard: 1,
			pipFrames: 1,
		},
	},
	"w546-stage-chip-dismissed": {
		capture: ".w546-stage",
		async render(root) {
			await renderStage(root, { active: true, holders: [SOLO], glow: true, pip: "dismissed" });
		},
		measure: measureStage,
		expect: {
			...STAGE_BASE,
			capsules: 1,
			capsuleStatus: "AI 正在操作桌面",
			capsuleStops: 1,
			glowPresent: true,
			glowTarget: 1,
			pipPresent: false,
		},
	},
	"w546-stage-waiting": {
		capture: ".w546-stage",
		async render(root) {
			await renderStage(root, {
				active: true,
				holders: [WAITING],
				glow: true,
				pip: "chip",
				blocked: true,
				approval: true,
			});
		},
		measure: measureStage,
		expect: {
			...STAGE_BASE,
			capsules: 1,
			capsuleStatus: "AI 正在等待",
			capsuleHolders: 1,
			capsuleStops: 0,
			capsuleLetGo: 1,
			glowPresent: true,
			glowTarget: 1,
			pipPresent: false,
			approvalCards: 1,
		},
	},
	"w546-stage-multi-capsule": {
		capture: ".w546-stage",
		async render(root) {
			await renderStage(root, { active: true, holders: [SOLO, SECOND], glow: true, pip: "chip" });
		},
		measure: measureStage,
		expect: {
			...STAGE_BASE,
			capsules: 1,
			capsuleStatus: "AI 正在操作桌面",
			capsuleHolders: 2,
			capsuleStops: 2,
			glowPresent: true,
			glowTarget: 1,
			pipPresent: true,
			pipChip: 1,
			pipCard: 0,
		},
	},
	"w546-stage-ended-thumb": {
		capture: ".w546-stage",
		async render(root) {
			// A finished run keeps one frame as the retained recent thumbnail;
			// the live identity capsule and glow overlay are both gone.
			await renderStage(root, { active: false, holders: [], glow: false, pip: "ended" });
		},
		measure: measureStage,
		expect: {
			...STAGE_BASE,
			capsules: 0,
			glowPresent: false,
			pipPresent: true,
			pipRunning: "false",
			pipExpanded: "false",
			pipVariant: "thumb",
			pipChip: 0,
			pipThumb: 1,
			pipFrames: 1,
		},
	},
} satisfies Record<string, GuiScenario>;
