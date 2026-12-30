/**
 * Live Markdown in the shared composer, plus the General → Input toggle.
 *
 * Captures the settings row and a composer whose draft already contains an H1,
 * inline code, bold/italic, strikethrough, and a fenced block. Assertions read
 * computed style so a missing stylesheet cannot pass as formatted text.
 */
import { setLocale, t } from "@musepi/client-core";
import { ComposerEditor } from "@musepi/client-core/src/components/composer/ComposerEditor";
import { ComposerFrame } from "@musepi/client-core/src/lib/composer-frame";
import { writeComposerMarkdown } from "@musepi/client-core/src/lib/composer-markdown-pref";
import { refreshFlattenedRootColorTokens } from "@musepi/client-core/src/lib/theme";
import type { ReactNode } from "react";
import GeneralSettingsPage from "../../src/plugins/ui-settings-general/page";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

setLocale("zh-CN");

const DRAFT = [
	"# Live heading",
	"Use `inline code`, **bold text**, *italic text*, and ~~struck text~~.",
	"```ts",
	"const answer = 42;",
	"```",
].join("\n");

function rpcStub() {
	return {
		request: async (method: string) => {
			if (method === "system.meta") {
				return {
					version: "1.2.3",
					musepiVersion: "1.2.3",
					engineVersion: "0.9.0",
					dataRoot: "/tmp/musepi",
					configDir: "/tmp/musepi-cfg",
				};
			}
			if (method === "settings.schema") return {};
			if (method === "settings.get") return {};
			return null;
		},
		addEventListener: () => () => {},
	};
}

function stageWidth(): number {
	return Math.min(720, Math.max(280, window.innerWidth - 60));
}

function LiveComposer(): ReactNode {
	return (
		<div
			data-live-markdown-stage=""
			style={{
				width: stageWidth(),
				boxSizing: "border-box",
				padding: "24px 20px",
				background: "var(--color-background)",
				color: "var(--color-text)",
			}}
		>
			<div className="gui-composer" style={{ width: "100%", boxSizing: "border-box", margin: 0 }}>
				<ComposerFrame
					attachments={[]}
					onRemoveAttachment={() => {}}
					onEditSketch={() => {}}
					onAddAttachment={() => {}}
					textLength={DRAFT.length}
					footerLeft={<span>模型</span>}
					footerRight={
						<button type="button" className="gui-send-btn" aria-label="发送">
							<span>↑</span>
						</button>
					}
				>
					<ComposerEditor value={DRAFT} onChange={() => {}} variant="session" />
				</ComposerFrame>
			</div>
		</div>
	);
}

function editorText(body: ParentNode): string {
	return [...body.querySelectorAll<HTMLElement>(".cm-line")].map(line => line.textContent ?? "").join("\n");
}

export default {
	"general-input-markdown-toggle": {
		capture: ".gui-settings-group-card:has([data-setting-row='composer.markdown'])",
		width: 840,
		height: 720,
		async render(root) {
			writeComposerMarkdown(true);
			await mount(
				<div
					data-live-markdown-settings=""
					style={{
						width: Math.min(720, Math.max(280, window.innerWidth - 60)),
						boxSizing: "border-box",
						padding: "16px 12px 24px",
						background: "var(--color-bg)",
						color: "var(--color-text)",
					}}
				>
					<GeneralSettingsPage rpc={rpcStub() as never} />
				</div>,
				root,
			);
			const label = [...root.querySelectorAll(".gui-settings-group-label")].find(
				node => node.textContent === t("settings.generalGroupInput"),
			);
			label?.scrollIntoView({ block: "center" });
		},
		async measure(body) {
			refreshFlattenedRootColorTokens();
			const row = body.querySelector<HTMLElement>("[data-setting-row='composer.markdown']");
			const toggle = row?.querySelector<HTMLElement>("button[role='switch']");
			return {
				rowText: row?.textContent ?? "",
				checked: toggle?.getAttribute("aria-checked") ?? "",
				label: t("settings.renderMarkdownInComposer"),
			};
		},
		expect: {
			checked: "true",
			label: "在输入框中渲染 Markdown",
		},
	},
	"composer-live-markdown": {
		capture: "[data-live-markdown-stage]",
		width: 720,
		height: 420,
		async render(root) {
			writeComposerMarkdown(true);
			await mount(<LiveComposer />, root);
		},
		async measure(body) {
			refreshFlattenedRootColorTokens();
			const heading = body.querySelector<HTMLElement>(".cm-line.musepi-cm-md-h1");
			const code = body.querySelector<HTMLElement>(".musepi-cm-md-code");
			const bold = body.querySelector<HTMLElement>(".musepi-cm-md-bold");
			const italic = body.querySelector<HTMLElement>(".musepi-cm-md-italic");
			const strike = body.querySelector<HTMLElement>(".musepi-cm-md-strike");
			const fence = body.querySelector<HTMLElement>(".cm-line.musepi-cm-md-fence");
			const bodyLine = [...body.querySelectorAll<HTMLElement>(".cm-line")].find(
				line => !line.classList.contains("musepi-cm-md-h1") && !line.classList.contains("musepi-cm-md-fence"),
			);
			const stage = body.querySelector<HTMLElement>("[data-live-markdown-stage]");
			return {
				headingWeight: heading ? Number.parseFloat(getComputedStyle(heading).fontWeight) : 0,
				headingSize: heading ? Number.parseFloat(getComputedStyle(heading).fontSize) : 0,
				bodySize: bodyLine ? Number.parseFloat(getComputedStyle(bodyLine).fontSize) : 0,
				codeFamily: code ? getComputedStyle(code).fontFamily : "",
				codeRadius: code ? getComputedStyle(code).borderRadius : "",
				boldWeight: bold ? Number.parseFloat(getComputedStyle(bold).fontWeight) : 0,
				italicStyle: italic ? getComputedStyle(italic).fontStyle : "",
				strikeDecor: strike ? getComputedStyle(strike).textDecorationLine : "",
				fenceFamily: fence ? getComputedStyle(fence).fontFamily : "",
				fenceBackground: fence ? getComputedStyle(fence).backgroundColor : "",
				stageWidth: stage ? Math.round(stage.getBoundingClientRect().width) : 0,
				raw: editorText(body),
			};
		},
		expect: {
			headingWeight: { min: 600 },
			boldWeight: { min: 600 },
			italicStyle: "italic",
			strikeDecor: "line-through",
			raw: DRAFT,
		},
	},
} satisfies Record<string, GuiScenario>;
