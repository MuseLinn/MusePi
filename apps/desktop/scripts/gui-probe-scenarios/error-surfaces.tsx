/**
 * The three error faces (docs/gui/design.md §Error surfaces): the root crash
 * page, a region face inside a working shell, and a per-entry slot face.
 *
 * What this probe can answer: the faces are styled, sized and in the right
 * place, and a region crash leaves its siblings mounted. What it cannot: the
 * retry interaction (covered by the boundary unit tests) and copy-to-clipboard.
 */
import { ErrorBoundary as GuiErrorBoundary } from "@musepi/client-core";
import { LongErrorText } from "@musepi/client-core/src/components/transcript/long-error-text";
import {
	type CustomProviderDraft,
	CustomProviderForm,
} from "@musepi/client-ui-composer/src/composer/CustomProviderForm";
import { ErrorBoundary, RegionBoundary } from "@musepi/client-ui-layout/src/client/ErrorBoundary";
import { CustomProviderPane } from "../../src/plugins/ui-settings-models/custom-provider";
import { clickText, countAll, type GuiScenario, measure, mount } from "../gui-probe-helpers";

const LONG_TEXT = `${"provider failure body line. ".repeat(120)}ENDTAIL`;

function Thrower(): never {
	throw new Error("probe crash: session.thinkingInfo is null");
}

const SELECTORS = {
	screen: ".gui-crash-screen",
	card: ".gui-crash-card",
	brand: ".gui-crash-brand",
	title: ".gui-crash-title",
	message: ".gui-crash-message",
	actions: ".gui-crash-actions",
	reload: ".gui-crash-btn--primary",
	details: ".gui-crash-details",
	face: ".gui-inline-error",
	faceTitle: ".gui-inline-error-title",
	faceRetry: ".gui-inline-error-retry",
	sibling: ".probe-sibling",
};

export default {
	"crash-page": {
		capture: ".gui-crash-screen",
		async render(root) {
			await mount(
				<ErrorBoundary>
					<Thrower />
				</ErrorBoundary>,
				root,
			);
		},
		async measure(body) {
			return {
				elements: measure(body, SELECTORS),
				// Reload + Export diagnostics + Restart app ride the same row.
				actionButtons: countAll(body, ".gui-crash-actions button"),
				copyButtons: countAll(body, ".gui-crash-copy"),
			};
		},
		expect: {
			screen: { display: "flex" },
			card: { "box.w": { min: 300, max: 600 } },
			title: { display: "block", "box.h": { min: 16 } },
			message: { display: "block", "box.h": { min: 12 } },
			actions: { display: "flex" },
			actionButtons: { min: 3 },
			copyButtons: { min: 1 },
		},
	},

	"region-face-keeps-shell": {
		async render(root) {
			await mount(
				<div style={{ display: "flex", flexDirection: "column", height: "420px", width: "640px" }}>
					<RegionBoundary scope="session">
						<Thrower />
					</RegionBoundary>
					<div className="probe-sibling" style={{ padding: "8px" }}>
						shell sibling still mounted
					</div>
				</div>,
				root,
			);
		},
		async measure(body) {
			return {
				elements: measure(body, SELECTORS),
				regions: countAll(body, ".gui-inline-error--region"),
				screens: countAll(body, ".gui-crash-screen"),
			};
		},
		expect: {
			// The region face replaces only its own surface: the sibling row
			// stays mounted beside it and no root crash page appears.
			face: { display: "flex" },
			faceRetry: { display: "block", "box.h": { min: 20 } },
			sibling: { display: "block" },
			regions: 1,
			screens: 0,
		},
	},

	"inline-face": {
		async render(root) {
			await mount(
				<div style={{ width: "520px", padding: "12px" }}>
					<GuiErrorBoundary variant="inline" scope="probe.slot" label="Probe Plugin">
						<Thrower />
					</GuiErrorBoundary>
				</div>,
				root,
			);
		},
		async measure(body) {
			return {
				elements: measure(body, SELECTORS),
				faces: countAll(body, ".gui-inline-error"),
			};
		},
		expect: {
			face: { display: "flex", "box.h": { min: 36, max: 220 } },
			faceTitle: { display: "block" },
			faceRetry: { display: "block", "box.h": { min: 20 } },
			faces: 1,
		},
	},
	"long-error-fold-collapsed": {
		async render(root) {
			await mount(
				<div style={{ width: "520px" }}>
					<LongErrorText text={LONG_TEXT}>
						{visible => <div className="probe-long-text">{visible}</div>}
					</LongErrorText>
				</div>,
				root,
			);
		},
		async measure(body) {
			return {
				elements: measure(body, { box: ".probe-long-text", toggle: ".tr-error-fold-toggle" }),
				tailVisible: (body.querySelector(".probe-long-text")?.textContent ?? "").includes("ENDTAIL"),
			};
		},
		expect: {
			// Collapsed: only the preview renders, so the tail is absent and
			// the box stays at preview height.
			box: { "box.h": { max: 200 } },
			tailVisible: false,
		},
	},

	"long-error-fold-expanded": {
		async render(root) {
			await mount(
				<div style={{ width: "520px" }}>
					<LongErrorText text={LONG_TEXT}>
						{visible => <div className="probe-long-text">{visible}</div>}
					</LongErrorText>
				</div>,
				root,
			);
			await clickText(root, "button", "展开");
			// Let the HeightMorph spring settle (0.32s) before measuring.
			await new Promise(resolve => setTimeout(resolve, 500));
		},
		async measure(body) {
			return {
				elements: measure(body, { box: ".tr-error-fold-full", toggle: ".tr-error-fold-toggle" }),
				tailVisible: (body.querySelector(".probe-long-text")?.textContent ?? "").includes("ENDTAIL"),
			};
		},
		expect: {
			// Expanded: the full body shows (capped at the 24rem scroll box)
			// with the tail reachable, morphed rather than snapped.
			box: { "box.h": { min: 200, max: 400 } },
			tailVisible: true,
		},
	},
	"provider-model-row-fold": {
		async render(root) {
			const draft: CustomProviderDraft = {
				label: "",
				name: "probe-provider",
				baseUrl: "http://127.0.0.1:9",
				apiKey: "",
				api: "openai-completions",
				models: [
					{ row: "m1", id: "model-a" },
					{ row: "m2", id: "model-b" },
				],
			};
			await mount(
				<div style={{ width: "640px" }}>
					<CustomProviderForm rpc={null} mode="create" initial={draft} submitLabel="Save" onSubmit={() => {}} />
				</div>,
				root,
			);
			await clickText(root, ".gui-cpf-model-toggle", "model-a");
			// Let the FoldRegion track (double rAF + 200ms) settle open.
			await new Promise(resolve => setTimeout(resolve, 500));
		},
		async measure(body) {
			const rowA = body.querySelectorAll(".gui-cpf-model")[0] ?? null;
			const rowB = body.querySelectorAll(".gui-cpf-model")[1] ?? null;
			const boxOf = (el: Element | null) => {
				if (!el) return null;
				const r = el.getBoundingClientRect();
				return { w: Math.round(r.width), h: Math.round(r.height) };
			};
			return {
				elements: measure(body, {
					rowA: ".gui-cpf-model",
					rowB: ".gui-cpf-models > div:nth-of-type(2)",
					body: ".gui-cpf-model-body",
				}),
				rowABox: boxOf(rowA),
				rowBBox: boxOf(rowB),
				openRows: body.querySelectorAll(".gui-cpf-model[data-open]").length,
			};
		},
		expect: {
			// Expanded row carries its capability body; the untouched sibling
			// stays at header height (its body never mounted).
			openRows: 1,
			body: { "box.h": { min: 120 } },
			rowB: { "box.h": { max: 80 } },
		},
	},
	"provider-dialog-shell": {
		async render(root) {
			const rpc = {
				request: async () => ({}),
				addEventListener: () => () => {},
			} as never;
			await mount(
				<div style={{ width: "100%", padding: "16px" }}>
					<CustomProviderPane
						custom={[
							{
								name: "magpie",
								baseUrl: "http://127.0.0.1:3425",
								models: [{ id: "model-a" }, { id: "model-b" }],
							},
						]}
						rpc={rpc}
						sessionId={null}
						onChanged={() => {}}
					/>
				</div>,
				root,
			);
			await clickText(root, ".gui-cpf-provider-add", "添加自定义供应商");
			// Shared-surface morph (280ms) + dialog two-phase entrance settle.
			await new Promise(resolve => setTimeout(resolve, 700));
		},
		async measure(body) {
			const dialog = body.querySelector(".gui-dialog--cpf");
			const name = dialog ? getComputedStyle(dialog).viewTransitionName : null;
			const cardOf = (sel: string) => {
				const el = body.querySelector(sel) as HTMLElement | null;
				if (!el) return null;
				const r = el.getBoundingClientRect();
				const cs = getComputedStyle(el);
				return {
					h: Math.round(r.height),
					top: Math.round(r.top),
					minH: cs.minHeight,
					height: cs.height,
					alignSelf: cs.alignSelf,
					lineHeight: cs.lineHeight,
					fontSize: cs.fontSize,
					paddingTop: cs.paddingTop,
					childH: el.firstElementChild ? Math.round(el.firstElementChild.getBoundingClientRect().height) : -1,
				};
			};
			return {
				elements: measure(body, {
					dialog: ".gui-dialog--cpf",
					head: ".gui-dialog--cpf .gui-dialog-head",
					frame: ".gui-cpf-scroll-frame",
					scroller: ".gui-cpf-scroll",
				}),
				providerCard: cardOf(".gui-cpf-provider-card"),
				addCard: cardOf(".gui-cpf-provider-add"),
				cardHeightDelta: Math.abs(
					(body.querySelector(".gui-cpf-provider-card")?.getBoundingClientRect().height ?? 0) -
						(body.querySelector(".gui-cpf-provider-add")?.getBoundingClientRect().height ?? 0),
				),
				gridInfo: (() => {
					const g = body.querySelector(".gui-cpf-provider-grid");
					if (!g) return null;
					const cs = getComputedStyle(g);
					const r = g.getBoundingClientRect();
					return { h: Math.round(r.height), alignItems: cs.alignItems, rows: cs.gridTemplateRows };
				})(),
				dialogs: countAll(body, ".gui-dialog--cpf"),
				edgeBands: countAll(body, ".gui-cpf-scroll-frame > .gui-edge-blur"),
				viewTransitionName: name,
			};
		},
		expect: {
			// One-take wiring: the dialog carries the morph name its trigger
			// held, the head is fixed above a framed scroller, and both
			// progressive-blur edge bands are mounted as frame siblings.
			dialogs: 1,
			edgeBands: 2,
			viewTransitionName: "cpf-dialog",
			// Provider card and add card share one grid row at one height.
			cardHeightDelta: 0,
			frame: { display: "flex" },
		},
	},
} satisfies Record<string, GuiScenario>;
