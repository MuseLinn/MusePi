/**
 * W574: real `SessionComposer` (workbench + bot lane live composer) under the
 * frame and capsule-pill input styles. Unlike the composer fixture in
 * `w574-composer-input-style.tsx`, this mounts the shipped component with its
 * real slot wiring and RPC effects, so the CodeMirror probe, composer-editor
 * geometry, footer, BorderBeam shell and companions are all production DOM.
 *
 * Scenes: frame preference (footer + pet visible, frame radius) and pill
 * preference (one-line capsule: full shell + frame radius, footer folded).
 */
import { ensureLiquidGlass } from "@musepi/client-core";
import editorCssText from "@musepi/client-core/src/styles/composer-editor.css" with { type: "text" };
import { writeComposerInputStyle } from "@musepi/client-core/src/lib/composer-input-style";
import { SessionComposer } from "@musepi/client-ui-composer/src/composer/SessionComposer";
import { createRoot } from "react-dom/client";
import type { GuiScenario } from "../gui-probe-helpers";

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const rpc = {
	request: async (method: string, params: Record<string, unknown> = {}) => {
		if (method === "settings.get") return {};
		if (method === "models.catalog" || method === "models.list") return [];
		if (method === "presets.list") return [];
		if (method === "session.contextUsage") return null;
		if (method === "session.queued") return { items: [], count: 0 };
		if (method === "mcp.status" || method === "extensions.list") return {};
		void params;
		return {};
	},
	addEventListener: () => () => {},
} as never;

/** The shared probe page does not aggregate this entry-imported sheet; inject
 *  it for this scenario so the real CodeMirror composer has its shipped skin. */
function injectComposerEditorCss(): void {
	if (document.querySelector("style[data-w574-composer-editor]")) return;
	const style = document.createElement("style");
	style.dataset.w574ComposerEditor = "";
	style.textContent = editorCssText;
	document.head.appendChild(style);
}

type SceneScript = "none" | "multiline" | "switch";

async function render(root: HTMLElement, style: "frame" | "pill", script: SceneScript = "none"): Promise<void> {
	injectComposerEditorCss();
	localStorage.clear();
	writeComposerInputStyle(style);
	ensureLiquidGlass();
	createRoot(root).render(
		<div
			data-w574-real=""
			style={{
				width: Math.min(680, Math.max(280, window.innerWidth - 60)),
				boxSizing: "border-box",
				padding: "24px 20px",
				background: "var(--color-background)",
				color: "var(--color-text)",
			}}
		>
			<SessionComposer
				working={false}
				onSend={() => {}}
				onStop={() => {}}
				rpc={rpc}
				sessionId="probe-session"
				quotes={[]}
				onQuotesChange={() => {}}
			/>
		</div>,
	);
	await sleep(760);
	if (script === "multiline") {
		const content = document.querySelector<HTMLElement>(".cm-content");
		content?.focus();
		document.execCommand("insertText", false, "第一行内容\n第二行内容，多行时自动展开为方框。");
		await sleep(520);
	}
	if (script === "switch") {
		writeComposerInputStyle("pill");
		await sleep(520);
	}
}

function measure() {
	const stage = document.querySelector<HTMLElement>("[data-w574-real]");
	const frame = document.querySelector<HTMLElement>(".gui-composer-frame");
	const shell = document.querySelector<HTMLElement>(".gui-composer-shell");
	const footer = document.querySelector<HTMLElement>(".gui-composer-row");
	const editor = document.querySelector<HTMLElement>(".musepi-composer-editor");
	const stack = document.querySelector<HTMLElement>(".gui-ta-stack");
	const frameRect = frame?.getBoundingClientRect();
	return {
		form: frame?.dataset.composerForm ?? "none",
		pillClass: frame?.classList.contains("gui-composer-frame--pill") ?? false,
		shellPill: shell?.classList.contains("gui-composer-shell--pill") ?? false,
		radius: frame ? Math.round(Number.parseFloat(getComputedStyle(frame).borderTopLeftRadius)) : -1,
		shellRadius: shell ? Math.round(Number.parseFloat(getComputedStyle(shell).borderTopLeftRadius)) : -1,
		footerShown: footer ? getComputedStyle(footer).display !== "none" : false,
		frameW: frameRect ? Math.round(frameRect.width) : -1,
		frameH: frameRect ? Math.round(frameRect.height) : -1,
		stackH: stack ? Math.round(stack.getBoundingClientRect().height) : -1,
		editorDisplay: editor ? getComputedStyle(editor).display : "",
		probeForm: editor?.dataset.composerForm ?? "",
		probeHeight: Number(editor?.dataset.composerContentHeight ?? ""),
		probeThreshold: Number(editor?.dataset.composerFormThreshold ?? ""),
		docText: document.querySelector<HTMLElement>(".cm-content")?.textContent ?? "",
		overflowX: stage ? stage.scrollWidth - stage.clientWidth : -1,
		docOverflowX: document.documentElement.scrollWidth - window.innerWidth,
	};
}

export default {
	"w574-real-session-frame": {
		capture: "[data-w574-real]",
		render: (root: HTMLElement) => render(root, "frame"),
		measure,
		expect: {
			form: "frame",
			pillClass: false,
			shellPill: false,
			footerShown: true,
			radius: { max: 14 },
			frameH: { min: 80 },
			editorDisplay: "flex",
			probeForm: "pill",
			overflowX: 0,
		},
	},
	"w574-real-session-pill": {
		capture: "[data-w574-real]",
		render: (root: HTMLElement) => render(root, "pill"),
		measure,
		expect: {
			form: "pill",
			pillClass: true,
			shellPill: true,
			footerShown: false,
			radius: { min: 24 },
			shellRadius: { min: 24 },
			frameH: { min: 36, max: 64 },
			editorDisplay: "flex",
			probeForm: "pill",
			overflowX: 0,
		},
	},
	"w574-real-session-multiline": {
		capture: "[data-w574-real]",
		render: (root: HTMLElement) => render(root, "pill", "multiline"),
		measure,
		expect: {
			form: "frame",
			pillClass: false,
			shellPill: false,
			footerShown: true,
			radius: { max: 14 },
			frameH: { min: 80 },
			editorDisplay: "flex",
			probeForm: "frame",
			overflowX: 0,
		},
	},
	"w574-real-session-live-switch": {
		capture: "[data-w574-real]",
		render: (root: HTMLElement) => render(root, "frame", "switch"),
		measure,
		expect: {
			form: "pill",
			pillClass: true,
			shellPill: true,
			footerShown: false,
			radius: { min: 24 },
			shellRadius: { min: 24 },
			frameH: { min: 36, max: 64 },
			editorDisplay: "flex",
			overflowX: 0,
		},
	},
} satisfies Record<string, GuiScenario>;
