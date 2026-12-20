/**
 * W574: composer input style (frame / capsule pill) end-to-end in happy-dom.
 *
 * Pins the two real regressions:
 *  - the appearance row controls and live hero preview react to the preference;
 *  - ComposerFrame decides only from the probe inside its own shell (no
 *    document-wide querySelector, multi-composer isolation, threshold re-check,
 *    attachments force frame, hero frameOnly).
 * CodeMirror's real geometry is covered by the W574 GUI probe; here the probe
 * data is supplied directly on the editor/textarea element.
 */
import "./happy-dom-shim";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import { getLocaleSnapshot, setLocale, t } from "@musepi/client-core";
import { ComposerEditor } from "@musepi/client-core/src/components/composer/ComposerEditor";
import {
	COMPOSER_CONTENT_HEIGHT_KEY,
	COMPOSER_FORM_KEY,
	COMPOSER_FORM_THRESHOLD_KEY,
	composerFormForContentHeight,
	composerFormThreshold,
	readComposerFormProbe,
	writeComposerFormProbe,
} from "@musepi/client-core/src/lib/composer-form";
import { ComposerFrame, type ComposerFrameAttachment } from "@musepi/client-core/src/lib/composer-frame";
import {
	COMPOSER_INPUT_STYLE_KEY,
	readComposerInputStyle,
	subscribeComposerInputStyle,
	writeComposerInputStyle,
} from "@musepi/client-core/src/lib/composer-input-style";
import { autosize } from "@musepi/client-ui-composer/src/composer/composer-autosize";
import { HeroComposer } from "@musepi/client-ui-composer/src/composer/HeroComposer";
import {
	MockComposer,
	MockConversationPreview,
} from "@musepi/client-ui-conversation/src/client/MockConversationPreview";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import AppearanceSettingsPage from "../src/plugins/ui-settings-appearance/page";

const previousLocale = getLocaleSnapshot();
const roots = new Set<Root>();
const ATTACHMENT: ComposerFrameAttachment = {
	id: 1,
	dataUrl: "data:image/png;base64,iVBORw0KGgo=",
	mimeType: "image/png",
	name: "shot.png",
};

beforeEach(() => {
	localStorage.clear();
	setLocale("zh-CN");
});
afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
});
afterAll(() => setLocale(previousLocale));

async function flush(frames = 5): Promise<void> {
	await act(async () => {
		for (let i = 0; i < frames; i++) await Bun.sleep(12);
	});
}

async function mount(element: ReactNode): Promise<{ container: HTMLElement; root: Root }> {
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	roots.add(root);
	await act(async () => root.render(element));
	await flush();
	return { container, root };
}

async function rerender(mounted: { container: HTMLElement; root: Root }, element: ReactNode): Promise<void> {
	await act(async () => mounted.root.render(element));
	await flush();
}

function probeTextarea(id: string): ReactNode {
	return <textarea data-probe={id} aria-label={id} />;
}

function FrameFixture({
	frameOnly = false,
	attachments = [],
	probeId = "editor",
	petStage = null,
	hero = false,
}: {
	frameOnly?: boolean;
	attachments?: ComposerFrameAttachment[];
	probeId?: string;
	petStage?: ReactNode;
	hero?: boolean;
}): ReactNode {
	return (
		<div className="gui-composer">
			<ComposerFrame
				hero={hero}
				frameOnly={frameOnly}
				attachments={attachments}
				petStage={petStage}
				onRemoveAttachment={() => {}}
				onEditSketch={() => {}}
				footerLeft={<span>left</span>}
				footerRight={<button type="button">send</button>}
			>
				{probeTextarea(probeId)}
			</ComposerFrame>
		</div>
	);
}

function setProbe(el: HTMLElement, form: "pill" | "frame", contentHeight: number, threshold: number): void {
	el.dataset[COMPOSER_FORM_KEY] = form;
	el.dataset[COMPOSER_CONTENT_HEIGHT_KEY] = String(contentHeight);
	el.dataset[COMPOSER_FORM_THRESHOLD_KEY] = String(threshold);
}

async function updateProbe(
	el: HTMLElement,
	form: "pill" | "frame",
	contentHeight: number,
	threshold = 42,
): Promise<void> {
	await act(async () => {
		setProbe(el, form, contentHeight, threshold);
		await Bun.sleep(40);
	});
	await flush(4);
}

function frameOf(container: ParentNode, index = 0): HTMLElement {
	return container.querySelectorAll<HTMLElement>(".gui-composer-frame")[index]!;
}

function shellOf(container: ParentNode, index = 0): HTMLElement {
	return container.querySelectorAll<HTMLElement>(".gui-composer-shell")[index]!;
}

describe("composer form probe contract (W574)", () => {
	it("classifies one line as pill and two lines as frame for the session metrics", () => {
		expect(composerFormThreshold()).toBe(46);
		expect(composerFormForContentHeight(32)).toBe("pill");
		expect(composerFormForContentHeight(46)).toBe("pill");
		expect(composerFormForContentHeight(47)).toBe("frame");
		expect(composerFormForContentHeight(52)).toBe("frame");
	});

	it("uses each editor's own metrics for the 1.5-line threshold", () => {
		// Welcome editor: 14px / 1.625 line-height (22.75) + 28px padding.
		expect(composerFormThreshold(22.75, 28)).toBeCloseTo(62.125, 3);
		expect(composerFormForContentHeight(50.75, 22.75, 28)).toBe("pill");
		expect(composerFormForContentHeight(73.5, 22.75, 28)).toBe("frame");
		// A tall 20px line-height with only 12px content padding flips past 42.
		expect(composerFormForContentHeight(42, 20, 12)).toBe("pill");
		expect(composerFormForContentHeight(52, 20, 12)).toBe("frame");
	});

	it("writes and updates the probe dataset and reads it back", () => {
		const el = document.createElement("div");
		expect(readComposerFormProbe(el)).toBe(null);
		writeComposerFormProbe(el, { contentHeight: 32.4, lineHeight: 20, paddingY: 12 });
		expect(el.dataset[COMPOSER_FORM_KEY]).toBe("pill");
		expect(el.dataset[COMPOSER_CONTENT_HEIGHT_KEY]).toBe("32");
		expect(el.dataset[COMPOSER_FORM_THRESHOLD_KEY]).toBe("42");
		expect(readComposerFormProbe(el)).toBe("pill");

		writeComposerFormProbe(el, { contentHeight: 52, lineHeight: 20, paddingY: 12 });
		expect(el.dataset[COMPOSER_FORM_KEY]).toBe("frame");
		expect(el.dataset[COMPOSER_CONTENT_HEIGHT_KEY]).toBe("52");
		expect(readComposerFormProbe(el)).toBe("frame");

		// Junk measurements degrade to a safe frame probe, never NaN.
		writeComposerFormProbe(el, { contentHeight: Number.NaN, lineHeight: 0, paddingY: -1 });
		expect(el.dataset[COMPOSER_FORM_KEY]).toBe("pill");
		expect(el.dataset[COMPOSER_CONTENT_HEIGHT_KEY]).toBe("0");
		expect(readComposerFormProbe(el)).toBe("pill");
	});
});

describe("composer input style preference store (W574)", () => {
	it("defaults to frame, persists pill, removes the key for frame, and notifies listeners", () => {
		expect(readComposerInputStyle()).toBe("frame");
		const seen: number[] = [];
		const unsubscribe = subscribeComposerInputStyle(() => seen.push(Date.now()));
		writeComposerInputStyle("pill");
		expect(localStorage.getItem(COMPOSER_INPUT_STYLE_KEY)).toBe("pill");
		expect(readComposerInputStyle()).toBe("pill");
		expect(seen).toHaveLength(1);
		writeComposerInputStyle("frame");
		expect(localStorage.getItem(COMPOSER_INPUT_STYLE_KEY)).toBe(null);
		expect(readComposerInputStyle()).toBe("frame");
		expect(seen).toHaveLength(2);
		unsubscribe();
		writeComposerInputStyle("pill");
		expect(seen).toHaveLength(2);
	});
});

describe("textarea autosize probe (W574)", () => {
	it("publishes the measured form and content height with the element's metrics", () => {
		const ta = document.createElement("textarea");
		ta.style.lineHeight = "20px";
		ta.style.paddingTop = "6px";
		ta.style.paddingBottom = "6px";
		document.body.appendChild(ta);
		let content = 32;
		Object.defineProperty(ta, "scrollHeight", { configurable: true, get: () => content });

		autosize(ta);
		expect(ta.dataset[COMPOSER_FORM_KEY]).toBe("pill");
		expect(ta.dataset[COMPOSER_CONTENT_HEIGHT_KEY]).toBe("32");
		const threshold = Number(ta.dataset[COMPOSER_FORM_THRESHOLD_KEY]);
		expect(threshold).toBeGreaterThanOrEqual(42);
		expect(threshold).toBeLessThanOrEqual(46);

		content = 52;
		autosize(ta);
		expect(ta.dataset[COMPOSER_FORM_KEY]).toBe("frame");
		expect(ta.dataset[COMPOSER_CONTENT_HEIGHT_KEY]).toBe("52");

		content = 32;
		autosize(ta);
		expect(ta.dataset[COMPOSER_FORM_KEY]).toBe("pill");
	});
});

describe("ComposerFrame form decision (W574)", () => {
	it("switches to the capsule immediately when the pill preference is active and its own probe says pill", async () => {
		writeComposerInputStyle("pill");
		const mounted = await mount(<FrameFixture />);
		const { container } = mounted;
		expect(frameOf(container).dataset.composerForm).toBe("frame");
		expect(frameOf(container).classList.contains("gui-composer-spotlight")).toBe(true);

		await updateProbe(container.querySelector<HTMLTextAreaElement>("textarea")!, "pill", 32);
		expect(frameOf(container).dataset.composerForm).toBe("pill");
		expect(frameOf(container).classList.contains("gui-composer-frame--pill")).toBe(true);
		expect(frameOf(container).classList.contains("gui-composer-spotlight")).toBe(false);
		expect(shellOf(container).classList.contains("gui-composer-shell--pill")).toBe(true);

		// Crossing the 1.5-line threshold flips back to the frame.
		await updateProbe(container.querySelector<HTMLTextAreaElement>("textarea")!, "frame", 52);
		expect(frameOf(container).dataset.composerForm).toBe("frame");
		expect(frameOf(container).classList.contains("gui-composer-frame--pill")).toBe(false);
		expect(frameOf(container).classList.contains("gui-composer-spotlight")).toBe(true);
		expect(shellOf(container).classList.contains("gui-composer-shell--pill")).toBe(false);
	});

	it("re-verifies a stale pill probe by its content height on the next frame", async () => {
		writeComposerInputStyle("pill");
		const { container } = await mount(<FrameFixture />);
		// A probe that says pill while its measured height is over threshold
		// (a mid-shrink stale read) must not stick.
		await updateProbe(container.querySelector<HTMLTextAreaElement>("textarea")!, "pill", 60, 46);
		expect(frameOf(container).dataset.composerForm).toBe("frame");
		expect(frameOf(container).classList.contains("gui-composer-frame--pill")).toBe(false);
	});

	it("ignores probes outside its own shell and keeps two mounted composers independent", async () => {
		writeComposerInputStyle("pill");
		// A rogue probe earlier in the document (another mounted composer / panel textarea).
		const rogue = document.createElement("textarea");
		document.body.appendChild(rogue);
		setProbe(rogue, "pill", 32, 42);

		const { container } = await mount(
			<>
				<FrameFixture probeId="a" />
				<FrameFixture probeId="b" />
			</>,
		);
		const probes = [...container.querySelectorAll<HTMLTextAreaElement>("textarea")];
		expect(probes).toHaveLength(2);
		setProbe(probes[0]!, "pill", 32, 42);
		setProbe(probes[1]!, "frame", 52, 42);
		await flush(2);
		await act(async () => await Bun.sleep(40));
		expect(frameOf(container, 0).dataset.composerForm).toBe("pill");
		expect(frameOf(container, 1).dataset.composerForm).toBe("frame");
		expect(shellOf(container, 0).classList.contains("gui-composer-shell--pill")).toBe(true);
		expect(shellOf(container, 1).classList.contains("gui-composer-shell--pill")).toBe(false);

		await updateProbe(probes[0]!, "frame", 52, 42);
		await updateProbe(probes[1]!, "pill", 32, 42);
		expect(frameOf(container, 0).dataset.composerForm).toBe("frame");
		expect(frameOf(container, 1).dataset.composerForm).toBe("pill");
	});

	it("follows the live preference and forces frame for attachments or frameOnly", async () => {
		writeComposerInputStyle("pill");
		const mounted = await mount(<FrameFixture />);
		const { container } = mounted;
		const ta = container.querySelector<HTMLTextAreaElement>("textarea")!;
		await updateProbe(ta, "pill", 32);
		expect(frameOf(container).dataset.composerForm).toBe("pill");

		// Preference frame always wins, even with a pill probe.
		await act(async () => writeComposerInputStyle("frame"));
		await flush(4);
		expect(frameOf(container).dataset.composerForm).toBe("frame");
		await act(async () => writeComposerInputStyle("pill"));
		await flush(4);
		expect(frameOf(container).dataset.composerForm).toBe("pill");

		// Any attachment forces the frame form back.
		await rerender(mounted, <FrameFixture attachments={[ATTACHMENT]} />);
		expect(frameOf(container).dataset.composerForm).toBe("frame");
		expect(frameOf(container).classList.contains("gui-composer-spotlight")).toBe(true);
		await rerender(mounted, <FrameFixture />);
		await flush(4);
		expect(frameOf(container).dataset.composerForm).toBe("pill");

		// The welcome hero stays frameOnly even under the pill preference.
		const hero = await mount(<FrameFixture frameOnly />);
		await updateProbe(hero.container.querySelector<HTMLTextAreaElement>("textarea")!, "pill", 32);
		expect(frameOf(hero.container).dataset.composerForm).toBe("frame");
		expect(frameOf(hero.container).classList.contains("gui-composer-spotlight")).toBe(true);
	});

	it("keeps the real welcome HeroComposer in frame form when Capsule is selected", async () => {
		writeComposerInputStyle("pill");
		const rpc = { request: async () => null, addEventListener: () => () => {} } as never;
		const { container } = await mount(<HeroComposer onSubmit={() => {}} rpc={rpc} />);
		const frame = container.querySelector<HTMLElement>(".gui-welcome-input")!;
		expect(frame !== null).toBe(true);
		// Even if its editor probe says pill, the welcome hero's frameOnly wins.
		const probe = frame.querySelector<HTMLElement>(".musepi-composer-editor");
		if (probe) {
			await act(async () => {
				setProbe(probe, "pill", 32, 62);
				await Bun.sleep(40);
			});
			await flush(4);
		}
		expect(frame.dataset.composerForm).toBe("frame");
		expect(frame.classList.contains("gui-composer-frame--pill")).toBe(false);
		expect(frame.classList.contains("gui-composer-spotlight")).toBe(true);
	});

	it("leaves pill form immediately when frameOnly toggles on (focus mode) and restores pill when it turns off", async () => {
		writeComposerInputStyle("pill");
		const mounted = await mount(<FrameFixture hero petStage={<div className="gui-pet-stage" />} />);
		const { container } = mounted;
		const ta = container.querySelector<HTMLTextAreaElement>("textarea")!;
		const beamCss = (): string =>
			container.querySelector<HTMLStyleElement>(".gui-composer-pet-anchor > style")?.textContent ?? "";
		await updateProbe(ta, "pill", 32);
		expect(frameOf(container).dataset.composerForm).toBe("pill");
		expect(frameOf(container).dataset.pet).toBe("true");
		expect(shellOf(container).classList.contains("gui-composer-shell--pill")).toBe(true);
		expect(beamCss()).toContain("border-radius: 30px");

		// Entering focus mode sets frameOnly=true: frame/shell must drop pill immediately.
		await rerender(mounted, <FrameFixture hero frameOnly petStage={<div className="gui-pet-stage" />} />);
		expect(frameOf(container).dataset.composerForm).toBe("frame");
		expect(frameOf(container).classList.contains("gui-composer-frame--pill")).toBe(false);
		expect(frameOf(container).classList.contains("gui-composer-spotlight")).toBe(true);
		expect(shellOf(container).classList.contains("gui-composer-shell--pill")).toBe(false);
		expect(frameOf(container).dataset.pet).toBe("true");
		expect(beamCss()).toContain("border-radius: 16px");

		// Leaving focus mode restores pill when the editor is still single-line.
		await rerender(mounted, <FrameFixture hero petStage={<div className="gui-pet-stage" />} />);
		await act(async () => await Bun.sleep(40));
		await flush(4);
		expect(frameOf(container).dataset.composerForm).toBe("pill");
		expect(frameOf(container).classList.contains("gui-composer-frame--pill")).toBe(true);
		expect(shellOf(container).classList.contains("gui-composer-shell--pill")).toBe(true);
		expect(beamCss()).toContain("border-radius: 30px");
	});
});

describe("ComposerEditor CodeMirror probe (W574)", () => {
	it("publishes the form probe from its own editor host without any textarea", async () => {
		const { container } = await mount(<ComposerEditor value="你好" onChange={() => {}} />);
		let host = container.querySelector<HTMLElement>(".musepi-composer-editor");
		for (let i = 0; i < 50 && !host?.dataset.composerForm; i++) {
			await act(async () => await Bun.sleep(10));
			host = container.querySelector<HTMLElement>(".musepi-composer-editor");
		}
		expect(container.querySelector("textarea") === null).toBe(true);
		expect(["pill", "frame"]).toContain(host?.dataset.composerForm);
		expect(Number.isFinite(Number(host?.dataset.composerContentHeight))).toBe(true);
		expect(Number.isFinite(Number(host?.dataset.composerFormThreshold))).toBe(true);
	});
});

describe("appearance hero preview (W574)", () => {
	it("renders the preview composer as pill or frame from the inputStyle prop", async () => {
		const mounted = await mount(<MockConversationPreview inputStyle="pill" />);
		const frame = mounted.container.querySelector<HTMLElement>(".gui-effect-preview-composer")!;
		const shell = mounted.container.querySelector<HTMLElement>(".gui-effect-preview-composer-shell")!;
		expect(frame.classList.contains("gui-composer-frame--pill")).toBe(true);
		expect(frame.dataset.composerForm).toBe("pill");
		expect(shell.classList.contains("gui-composer-shell--pill")).toBe(true);
		// The tools row stays in the DOM and is hidden by the pill class in CSS.
		expect(mounted.container.querySelector(".gui-effect-preview-tools") !== null).toBe(true);

		await rerender(mounted, <MockConversationPreview inputStyle="frame" />);
		expect(frame.classList.contains("gui-composer-frame--pill")).toBe(false);
		expect(frame.dataset.composerForm).toBe("frame");
		expect(shell.classList.contains("gui-composer-shell--pill")).toBe(false);

		await rerender(mounted, <MockConversationPreview inputStyle="pill" />);
		expect(frame.classList.contains("gui-composer-frame--pill")).toBe(true);
		expect(frame.dataset.composerForm).toBe("pill");
	});

	it("keeps the live-mic mock composer in frame form by default", async () => {
		const { container } = await mount(<MockComposer mic={<button data-mic="">mic</button>} />);
		const frame = container.querySelector<HTMLElement>(".gui-effect-preview-composer")!;
		expect(frame.classList.contains("gui-composer-frame--pill")).toBe(false);
		expect(frame.dataset.composerForm).toBe("frame");
		expect(container.querySelector("[data-mic]") !== null).toBe(true);
	});
});

describe("appearance settings composer input style row (W574)", () => {
	async function renderPage(): Promise<{ container: HTMLElement; root: Root }> {
		const mounted = await mount(<AppearanceSettingsPage rpc={null} />);
		await flush(6);
		return mounted;
	}

	it("renders the control inside the shared field-control slot and updates preview + storage live", async () => {
		const mounted = await renderPage();
		const { container } = mounted;
		const field = container.querySelector<HTMLElement>('[data-settings-key="composerInputStyle"]')!;
		expect(field !== null).toBe(true);
		expect(field.querySelector(".gui-settings-field-control > .gui-seg") !== null).toBe(true);
		const labels = [...field.querySelectorAll<HTMLElement>(".gui-seg-item-label")].map(node =>
			(node.textContent ?? "").trim(),
		);
		expect(labels).toEqual([t("settings.composerInputStyleFrame"), t("settings.composerInputStylePill")]);
		expect(
			field.querySelector<HTMLElement>('.gui-seg-item[aria-checked="true"] .gui-seg-item-label')?.textContent,
		).toBe(t("settings.composerInputStyleFrame"));
		expect(field.querySelector(".gui-settings-field-hint")?.textContent).toContain("附件");

		const previewFrame = () => container.querySelector<HTMLElement>(".gui-effect-preview-composer")!;
		const previewShell = () => container.querySelector<HTMLElement>(".gui-effect-preview-composer-shell")!;
		expect(previewFrame().classList.contains("gui-composer-frame--pill")).toBe(false);
		expect(previewFrame().dataset.composerForm).toBe("frame");

		// Click Capsule: storage, selected state and hero preview all change.
		await act(async () => {
			field.querySelectorAll<HTMLButtonElement>(".gui-seg-item")[1]?.click();
			await Bun.sleep(30);
		});
		await flush(4);
		expect(localStorage.getItem(COMPOSER_INPUT_STYLE_KEY)).toBe("pill");
		expect(
			field.querySelector<HTMLElement>('.gui-seg-item[aria-checked="true"] .gui-seg-item-label')?.textContent,
		).toBe(t("settings.composerInputStylePill"));
		expect(previewFrame().classList.contains("gui-composer-frame--pill")).toBe(true);
		expect(previewFrame().dataset.composerForm).toBe("pill");
		expect(previewShell().classList.contains("gui-composer-shell--pill")).toBe(true);

		// Click Frame: the stored key is removed and the preview returns to frame.
		await act(async () => {
			field.querySelectorAll<HTMLButtonElement>(".gui-seg-item")[0]?.click();
			await Bun.sleep(30);
		});
		await flush(4);
		expect(localStorage.getItem(COMPOSER_INPUT_STYLE_KEY)).toBe(null);
		expect(previewFrame().classList.contains("gui-composer-frame--pill")).toBe(false);
		expect(previewShell().classList.contains("gui-composer-shell--pill")).toBe(false);
	});

	it("persists across remount and relabels in English after a locale switch", async () => {
		localStorage.setItem(COMPOSER_INPUT_STYLE_KEY, "pill");
		const first = await renderPage();
		const field = first.container.querySelector<HTMLElement>('[data-settings-key="composerInputStyle"]')!;
		expect(
			field.querySelector<HTMLElement>('.gui-seg-item[aria-checked="true"] .gui-seg-item-label')?.textContent,
		).toBe(t("settings.composerInputStylePill"));
		expect(first.container.querySelector<HTMLElement>(".gui-effect-preview-composer")?.dataset.composerForm).toBe(
			"pill",
		);
		await act(async () => first.root.unmount());
		roots.delete(first.root);
		first.container.remove();

		setLocale("en-US");
		const second = await renderPage();
		const enField = second.container.querySelector<HTMLElement>('[data-settings-key="composerInputStyle"]')!;
		const enLabels = [...enField.querySelectorAll<HTMLElement>(".gui-seg-item-label")].map(node =>
			(node.textContent ?? "").trim(),
		);
		expect(enLabels).toEqual(["Frame", "Capsule"]);
		expect(
			enField.querySelector<HTMLElement>('.gui-seg-item[aria-checked="true"] .gui-seg-item-label')?.textContent,
		).toBe("Capsule");
		expect(second.container.querySelector<HTMLElement>(".gui-effect-preview-composer")?.dataset.composerForm).toBe(
			"pill",
		);
	});
});
