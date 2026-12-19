/**
 * W574: composer input style (frame / capsule pill) — settings control, hero
 * preview and the live CodeMirror session composer in one probe family.
 *
 * The live-composer scenes mount the same trio the real SessionComposer does:
 * `ComposerFrame` + `ComposerEditorStack` (CodeMirror) + `autosize()`. The
 * settings/preview scenes mount the real AppearanceSettingsPage.
 *
 * Scenes:
 *  - settings-control-frame / -pill: the row layout, selected state and copy;
 *  - preview-frame / -pill: the appearance hero preview follows the setting;
 *  - composer-frame: frame preference, one line, frame + footer;
 *  - composer-pill-single: pill preference, one line -> capsule;
 *  - composer-pill-multiline: pill preference, two lines -> frame;
 *  - composer-pill-wrapped: pill preference, long single paragraph wraps;
 *  - composer-pill-attachment: pill preference + attachment -> frame;
 *  - composer-switch-live: frame -> pill -> frame while mounted.
 */
import { ensureLiquidGlass } from "@musepi/client-core";
import editorCssText from "@musepi/client-core/src/styles/composer-editor.css" with { type: "text" };
import type { ComposerEditorHandle } from "@musepi/client-core/src/components/composer/composer-editor-types";
import { writeComposerInputStyle } from "@musepi/client-core/src/lib/composer-input-style";
import { ComposerFrame, type ComposerFrameAttachment } from "@musepi/client-core/src/lib/composer-frame";
import { autosize } from "@musepi/client-ui-composer/src/composer/composer-autosize";
import { ComposerEditorStack } from "@musepi/client-ui-composer/src/composer/editor-stack";
import { createRoot } from "react-dom/client";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import AppearanceSettingsPage from "../../src/plugins/ui-settings-appearance/page";
import type { GuiScenario } from "../gui-probe-helpers";

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const TINY_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function probeWidth(): number {
	// #root is shrink-to-fit in the probe page; give the stage an explicit
	// width so the composer lays out at a real ambient width (680 max wide,
	// full content width on the narrow run).
	return Math.min(720, Math.max(280, window.innerWidth - 60));
}

/** The shared probe page omits this entry-imported sheet; inject it here so
 *  the composer measures with the same CodeMirror skin the app loads. */
function injectComposerEditorCss(): void {
	if (document.querySelector("style[data-w574-composer-editor]")) return;
	const style = document.createElement("style");
	style.dataset.w574ComposerEditor = "";
	style.textContent = editorCssText;
	document.head.appendChild(style);
}

function renderLive(element: ReactNode): void {
	injectComposerEditorCss();
	const root = document.getElementById("root");
	if (!root) throw new Error("probe root missing");
	createRoot(root).render(element);
}

async function renderSettings(): Promise<void> {
	localStorage.clear();
	await new Promise<void>(resolve => {
		renderLive(
			<div
				data-w574-settings-stage=""
				style={{
					height: "100%",
					overflowY: "auto",
					background: "var(--color-background)",
					color: "var(--color-text)",
				}}
			>
				<div className="gui-settings-content" style={{ height: "auto" }}>
					<AppearanceSettingsPage rpc={null} />
				</div>
			</div>,
		);
		requestAnimationFrame(() => resolve());
	});
	await sleep(420);
}

async function clickPillSegment(): Promise<void> {
	const segments = document.querySelectorAll<HTMLButtonElement>(
		'[data-settings-key="composerInputStyle"] .gui-seg-item',
	);
	segments[1]?.click();
	await sleep(360);
}

interface LiveComposerProps {
	text: string;
	attachments?: ComposerFrameAttachment[];
}

function LiveComposer({ text: initialText, attachments: initialAttachments = [] }: LiveComposerProps): ReactNode {
	const [text, setText] = useState(initialText);
	const [attachments, setAttachments] = useState(initialAttachments);
	const editorRef = useRef<ComposerEditorHandle | null>(null);
	useEffect(() => {
		const raf = requestAnimationFrame(() => autosize(editorRef.current));
		return () => cancelAnimationFrame(raf);
	}, [text, attachments.length]);
	return (
		<div
			data-w574-stage=""
			style={{
				width: probeWidth(),
				boxSizing: "border-box",
				padding: "24px 20px",
				background: "var(--color-background)",
				color: "var(--color-text)",
			}}
		>
			<div className="gui-composer" style={{ width: "100%", boxSizing: "border-box", margin: 0 }}>
				<ComposerFrame
					attachments={attachments}
					onRemoveAttachment={() => {}}
					onEditSketch={() => {}}
					onAddAttachment={() => {}}
					textLength={text.length}
					footerLeft={<span className="probe-footer-chip">模型</span>}
					footerRight={
						<button type="button" className="gui-send-btn" aria-label="发送">
							<span>↑</span>
						</button>
					}
				>
					<ComposerEditorStack
						variant="session"
						dataComposerInput
						editorRef={el => {
							editorRef.current = el;
						}}
						value={text}
						className="gui-composer-editor gui-composer-editor--session"
						placeholder="输入消息，Enter 发送…"
						spellCheck={false}
						onChange={next => setText(next)}
						onKeyDown={() => false}
						onPaste={() => {}}
						onDragOver={() => {}}
						onDrop={() => {}}
						marks={[]}
						resolveMention={() => null}
						onMentionClick={() => {}}
					/>
				</ComposerFrame>
			</div>
		</div>
	);
}

async function renderComposer(
	style: "frame" | "pill",
	text: string,
	attachments: ComposerFrameAttachment[] = [],
): Promise<void> {
	ensureLiquidGlass();
	localStorage.clear();
	writeComposerInputStyle(style);
	renderLive(<LiveComposer text={text} attachments={attachments} />);
	await sleep(520);
}

function frameStyle(root: ParentNode = document) {
	const shell = root.querySelector<HTMLElement>(".gui-composer-shell");
	const frame = root.querySelector<HTMLElement>(".gui-composer-frame");
	const editor = root.querySelector<HTMLElement>(".musepi-composer-editor");
	const content = root.querySelector<HTMLElement>(".musepi-composer-editor .cm-content");
	const footer = root.querySelector<HTMLElement>(".gui-composer-row");
	const attach = root.querySelector<HTMLElement>(".gui-attach-row");
	const frameRect = frame?.getBoundingClientRect();
	const shellRect = shell?.getBoundingClientRect();
	const contentRect = content?.getBoundingClientRect();
	return {
		form: frame?.dataset.composerForm ?? "none",
		clsPill: frame?.classList.contains("gui-composer-frame--pill") ?? false,
		clsSpotlight: frame?.classList.contains("gui-composer-spotlight") ?? false,
		shellPill: shell?.classList.contains("gui-composer-shell--pill") ?? false,
		frameRadius: frame ? Math.round(Number.parseFloat(getComputedStyle(frame).borderTopLeftRadius)) : -1,
		shellRadius: shell ? Math.round(Number.parseFloat(getComputedStyle(shell).borderTopLeftRadius)) : -1,
		footerShown: footer ? getComputedStyle(footer).display !== "none" : false,
		attachShown: attach ? getComputedStyle(attach).display !== "none" : false,
		editorProbe: editor
			? {
					form: editor.dataset.composerForm ?? "",
					height: editor.dataset.composerContentHeight ?? "",
					threshold: editor.dataset.composerFormThreshold ?? "",
				}
			: null,
		frameH: frameRect ? Math.round(frameRect.height) : -1,
		frameW: frameRect ? Math.round(frameRect.width) : -1,
		shellH: shellRect ? Math.round(shellRect.height) : -1,
		contentH: contentRect ? Math.round(contentRect.height) : -1,
	};
}

function settingsField() {
	const field = document.querySelector<HTMLElement>('[data-settings-key="composerInputStyle"]');
	if (!field) return null;
	const label = field.querySelector<HTMLElement>(".gui-settings-field-label");
	const control = field.querySelector<HTMLElement>(".gui-settings-field-control");
	const hint = field.querySelector<HTMLElement>(".gui-settings-field-hint");
	const seg = field.querySelector<HTMLElement>(".gui-seg");
	const checked = field.querySelector<HTMLElement>('.gui-seg-item[aria-checked="true"]');
	const labelRect = label?.getBoundingClientRect();
	const controlRect = control?.getBoundingClientRect();
	const segRect = seg?.getBoundingClientRect();
	const hintRect = hint?.getBoundingClientRect();
	const fieldRect = field.getBoundingClientRect();
	return {
		hasControlWrapper: control !== null,
		selected: checked?.textContent?.trim() ?? "",
		optionLabels: [...field.querySelectorAll<HTMLElement>(".gui-seg-item-label")].map(node =>
			(node.textContent ?? "").trim(),
		),
		hint: hint?.textContent?.trim() ?? "",
		fieldW: Math.round(fieldRect.width),
		labelRight: labelRect ? Math.round(labelRect.right) : -1,
		controlLeft: controlRect ? Math.round(controlRect.left) : -1,
		controlRight: controlRect ? Math.round(controlRect.right) : -1,
		segW: segRect ? Math.round(segRect.width) : -1,
		segRight: segRect ? Math.round(segRect.right) : -1,
		segTop: segRect ? Math.round(segRect.top) : -1,
		hintTop: hintRect ? Math.round(hintRect.top) : -1,
		overflowX: field.scrollWidth - field.clientWidth,
	};
}

function previewInfo() {
	const hero = document.querySelector<HTMLElement>(".gui-appearance-hero");
	const shell = hero?.querySelector<HTMLElement>(".gui-effect-preview-composer-shell");
	const frame = hero?.querySelector<HTMLElement>(".gui-effect-preview-composer");
	const tools = hero?.querySelector<HTMLElement>(".gui-effect-preview-tools");
	const frameRect = frame?.getBoundingClientRect();
	return {
		hero: hero !== null,
		form: frame?.dataset.composerForm ?? "none",
		clsPill: frame?.classList.contains("gui-composer-frame--pill") ?? false,
		shellPill: shell?.classList.contains("gui-composer-shell--pill") ?? false,
		radius: frame ? Math.round(Number.parseFloat(getComputedStyle(frame).borderTopLeftRadius)) : -1,
		frameH: frameRect ? Math.round(frameRect.height) : -1,
		toolsShown: tools ? getComputedStyle(tools).display !== "none" : false,
	};
}

const scenarios = {
	"w574-settings-control-frame": {
		capture: ".gui-settings-field:has(.gui-seg[aria-label=输入框样式])",
		async render(root: HTMLElement) {
			await renderSettings();
			root.dataset.probeFlow = "";
		},
		measure() {
			const field = settingsField();
			const preview = previewInfo();
			return { ...(field ?? {}), previewForm: preview.form, previewPill: preview.clsPill };
		},
		expect: {
			hasControlWrapper: true,
			selected: "方框式",
			overflowX: { max: 0 },
			previewForm: "frame",
			previewPill: false,
		},
	},
	"w574-settings-control-pill": {
		capture: ".gui-settings-field:has(.gui-seg[aria-label=输入框样式])",
		async render(root: HTMLElement) {
			await renderSettings();
			await clickPillSegment();
			root.dataset.probeFlow = "";
		},
		measure() {
			const field = settingsField();
			const preview = previewInfo();
			return {
				...(field ?? {}),
				previewForm: preview.form,
				previewPill: preview.clsPill,
				previewShellPill: preview.shellPill,
				previewToolsShown: preview.toolsShown,
				stored: localStorage.getItem("musepi-gui-composer-input-style") ?? "",
			};
		},
		expect: {
			hasControlWrapper: true,
			selected: "胶囊式",
			overflowX: { max: 0 },
			previewForm: "pill",
			previewPill: true,
			previewShellPill: true,
			previewToolsShown: false,
			stored: "pill",
		},
	},
	"w574-preview-frame": {
		capture: ".gui-appearance-hero",
		async render(root: HTMLElement) {
			await renderSettings();
			root.dataset.probeFlow = "";
		},
		measure: previewInfo,
		expect: {
			hero: true,
			form: "frame",
			clsPill: false,
			shellPill: false,
			toolsShown: true,
		},
	},
	"w574-preview-pill": {
		capture: ".gui-appearance-hero",
		async render(root: HTMLElement) {
			await renderSettings();
			await clickPillSegment();
			root.dataset.probeFlow = "";
		},
		measure: previewInfo,
		expect: {
			hero: true,
			form: "pill",
			clsPill: true,
			shellPill: true,
			toolsShown: false,
		},
	},
	"w574-composer-frame": {
		capture: "[data-w574-stage]",
		async render(root: HTMLElement) {
			root.dataset.probeFlow = "";
			await renderComposer("frame", "帮我梳理一下今天的任务");
		},
		measure: () => frameStyle(),
		expect: {
			form: "frame",
			clsPill: false,
			clsSpotlight: true,
			shellPill: false,
			footerShown: true,
			attachShown: false,
		},
	},
	"w574-composer-pill-single": {
		capture: "[data-w574-stage]",
		async render(root: HTMLElement) {
			root.dataset.probeFlow = "";
			await renderComposer("pill", "你好");
		},
		measure: () => frameStyle(),
		expect: {
			form: "pill",
			clsPill: true,
			clsSpotlight: false,
			shellPill: true,
			frameRadius: { min: 24 },
			shellRadius: { min: 24 },
			footerShown: false,
			attachShown: false,
			contentH: { max: 36 },
		},
	},
	"w574-composer-pill-multiline": {
		capture: "[data-w574-stage]",
		async render(root: HTMLElement) {
			root.dataset.probeFlow = "";
			await renderComposer("pill", "第一行内容\n第二行内容，两行以上自动展开为方框。");
		},
		measure: () => frameStyle(),
		expect: {
			form: "frame",
			clsPill: false,
			clsSpotlight: true,
			shellPill: false,
			footerShown: true,
			frameRadius: { max: 14 },
			contentH: { min: 44 },
		},
	},
	"w574-composer-pill-wrapped": {
		capture: "[data-w574-stage]",
		async render(root: HTMLElement) {
			root.dataset.probeFlow = "";
			await renderComposer(
				"pill",
				"这是一段故意写得很长的单行输入文字，用来验证输入框在行尾自动折行以后会跨越一行半的阈值并立即展开成方框，而不是继续停留在单行胶囊形态里。",
			);
		},
		measure: () => frameStyle(),
		expect: {
			form: "frame",
			clsPill: false,
			footerShown: true,
			frameRadius: { max: 14 },
		},
	},
	"w574-composer-pill-attachment": {
		capture: "[data-w574-stage]",
		async render(root: HTMLElement) {
			root.dataset.probeFlow = "";
			await renderComposer("pill", "你好", [
				{ id: 1, dataUrl: TINY_PNG, mimeType: "image/png", name: "shot.png" },
			]);
		},
		measure: () => frameStyle(),
		expect: {
			form: "frame",
			clsPill: false,
			clsSpotlight: true,
			shellPill: false,
			footerShown: true,
			attachShown: true,
			frameRadius: { max: 14 },
		},
	},
	"w574-composer-switch-live": {
		capture: "[data-w574-stage]",
		async render(root: HTMLElement) {
			root.dataset.probeFlow = "";
			await renderComposer("frame", "你好");
			const before = frameStyle().form;
			writeComposerInputStyle("pill");
			await sleep(380);
			const pill = frameStyle().form;
			writeComposerInputStyle("frame");
			await sleep(380);
			const frame = frameStyle().form;
			ensureLiquidGlass();
			window.__w574LiveSwitch = { before, pill, frame };
		},
		measure() {
			const live = (window as unknown as { __w574LiveSwitch?: { before: string; pill: string; frame: string } })
				.__w574LiveSwitch;
			return {
				...frameStyle(),
				formBefore: live?.before ?? "missing",
				formPill: live?.pill ?? "missing",
				formFrame: live?.frame ?? "missing",
			};
		},
		expect: {
			formBefore: "frame",
			formPill: "pill",
			formFrame: "frame",
			form: "frame",
			footerShown: true,
		},
	},
} satisfies Record<string, GuiScenario>;

declare global {
	interface Window {
		__w574LiveSwitch?: { before: string; pill: string; frame: string };
	}
}

export default scenarios;
