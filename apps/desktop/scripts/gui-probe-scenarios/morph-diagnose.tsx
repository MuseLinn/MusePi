/**
 * Diagnose shared-surface morphs from inside the page: a sampler records
 * the transition window (marker class, animation count, dialog opacity)
 * every 25ms after the click, so the probe's own settle waits cannot hide
 * whether the browser actually ran the one-take.
 */
import { DialogFrame } from "@musepi/client-ui-primitives";
import { useEffect, useRef, useState } from "react";
import { SHORTCUTS } from "@musepi/client-ui-primitives";
import ShortcutsSettingsPage from "../../../../packages/client/ui-settings-shortcuts/page";
import { CommandPalette } from "../../src/plugins/settings-shell/CommandPalette";
import { ShortcutsDialog } from "@musepi/client-ui-settings-shortcuts/ShortcutsDialog";
import { morphSurfaceBack, morphSurfaceFrom } from "@musepi/client-core/src/lib/view-transition";
import { type GuiScenario, clickText, countAll, mount } from "../gui-probe-helpers";

const MANY_SESSIONS = Array.from({ length: 30 }, (_, i) => ({ id: `s-${i}`, label: `Session number ${i}` }));

function PaletteHost(): React.ReactNode {
	const [open, setOpen] = useState(false);
	const originRef = useRef<HTMLElement | null>(null);
	const rpc = {
		request: async () => ({ matches: [], sessions: [] }),
		addEventListener: () => () => {},
	} as never;
	return (
		<div style={{ padding: "24px" }}>
			<button
				type="button"
				style={{ width: "220px", height: "40px" }}
				onClick={event => {
					originRef.current = event.currentTarget;
					morphSurfaceFrom(event.currentTarget, "command-palette", () => setOpen(true));
				}}
			>
				capsule
			</button>
			<CommandPalette
				open={open}
				onClose={() =>
					morphSurfaceBack(document.querySelector(".gui-palette"), originRef.current, "command-palette", () =>
						setOpen(false),
					)
				}
				rpc={rpc}
				sessions={MANY_SESSIONS}
				onNewSession={() => {}}
				onOpenWorkspace={() => {}}
				onSettings={() => {}}
				onToggleSidebar={() => {}}
				onToggleTerminal={() => {}}
				onTogglePreview={() => {}}
				onSelectSession={() => {}}
			/>
		</div>
	);
}

function MorphHost({ framed, reopen = false }: { framed: boolean; reopen?: boolean }): React.ReactNode {
	const [open, setOpen] = useState(false);
	const [samples, setSamples] = useState<string[]>([]);
	const startedAt = useRef(0);

	useEffect(() => {
		if (!open) return;
		const t0 = startedAt.current;
		const concerns: number[] = [];
		const iv = window.setInterval(() => {
			const dialog = document.querySelector(".gui-dialog--connector") as HTMLElement | null;
			const cs = dialog ? getComputedStyle(dialog) : null;
			const anims = document.getAnimations();
			const names = anims
				.map(a => {
					const t = (a.effect as KeyframeEffect | null)?.target as
						| (Node & { pseudoElement?: string })
						| null;
					const name = (a as { animationName?: string }).animationName ?? "";
					return `${name}|${t?.pseudoElement ?? String(t)}`;
				})
				.join(";");
			const label = `${Math.round(performance.now() - t0)}ms vt=${document.documentElement.classList.contains("gui-view-transition") ? 1 : 0} anim=${anims.length} op=${cs?.opacity ?? "-"} [${names}]`;
			setSamples(prev => [...prev.slice(-60), label]);
			if (performance.now() - t0 > 600) window.clearInterval(iv);
		}, 25);
		concerns.push(iv);
		return () => window.clearInterval(iv);
	}, [open]);

	return (
		<div style={{ padding: "24px" }}>
			<button
				type="button"
				style={{ width: "220px", height: "64px" }}
				onClick={event => {
					startedAt.current = performance.now();
					morphSurfaceFrom(
						event.currentTarget,
						"connector-surface",
						() => setOpen(true),
						{
							onFinished: () =>
								setSamples(prev => [...prev, `finished@${Math.round(performance.now() - startedAt.current)}ms`]),
						},
					);
				}}
			>
				open probe
			</button>
			{reopen && open ? (
				<button type="button" onClick={() => setOpen(false)}>
					close probe
				</button>
			) : null}
			<pre data-probe-samples="">{samples.join("\n")}</pre>
			{framed ? (
				<DialogFrame open={open} onClose={() => setOpen(false)} className="gui-dialog--connector" label="Probe">
					<div style={{ padding: "20px" }}>probe dialog content</div>
				</DialogFrame>
			) : open ? (
				<div
					className="gui-dialog--connector"
					style={{
						position: "fixed",
						inset: "80px 120px auto 120px",
						height: "320px",
						background: "#334155",
						color: "#fff",
						padding: "20px",
					}}
				>
					probe dialog content
				</div>
			) : null}
		</div>
	);
}

const scenario = (framed: boolean) => ({
	async render(root: HTMLElement) {
		await mount(<MorphHost framed={framed} />, root);
		await clickText(root, "button", "open probe");
		// Outlast the sampler window (600ms) so every sample lands.
		await new Promise(resolve => setTimeout(resolve, 700));
	},
	async measure(body: Document) {
		const text = body.querySelector("[data-probe-samples]")?.textContent ?? "";
		return {
			dialogs: countAll(body, ".gui-dialog--connector"),
			samples: text,
			vtRan: /vt=1/.test(text),
			// The named group must actually animate — root-only animations
			// mean the destination was absent from the new snapshot (the
			// DialogFrame mounted-state race) and the morph silently
			// degraded to a sudden appearance.
			namedGroupRan: text.includes("-ua-view-transition-group-anim-connector-surface"),
			finishedAt: /finished@(\d+)ms/.exec(text)?.[1] ?? null,
		};
	},
	expect: { dialogs: 1, namedGroupRan: true },
});

export default {
	"morph-dialogframe-mid": scenario(true),
	"morph-plain-mid": scenario(false),
	"morph-reopen-during-exit": {
		async render(root) {
			await mount(<MorphHost framed reopen />, root);
			await clickText(root, "button", "open probe");
			await new Promise(resolve => setTimeout(resolve, 500));
			await clickText(root, "button", "close probe");
			// Reopen near the END of DialogFrame's 180ms exit window, while
			// the closing animation's forwards fill still holds opacity 0.
			await new Promise(resolve => setTimeout(resolve, 170));
			await clickText(root, "button", "open probe");
			await new Promise(resolve => setTimeout(resolve, 700));
		},
		async measure(body) {
			const text = body.querySelector("[data-probe-samples]")?.textContent ?? "";
			return {
				dialogs: countAll(body, ".gui-dialog--connector"),
				samples: text,
				vtRan: /vt=1/.test(text),
				transparentDuringVt: /vt=1 op=0/.test(text),
			};
		},
		expect: {
			dialogs: 1,
			vtRan: true,
			// The reopen snapshot must paint the dialog in full: a stale
			// "closing" phase would capture its transparent end frame and
			// the morph would read as a sudden appearance.
			transparentDuringVt: false,
		},
	},
	"palette-capsule-morph": {
		async render(root) {
			await mount(<PaletteHost />, root);
			await clickText(root, "button", "capsule");
			await new Promise(resolve => setTimeout(resolve, 700));
		},
		async measure(body) {
			const palette = body.querySelector(".gui-palette");
			return {
				palettes: countAll(body, ".gui-palette"),
				edgeBands: countAll(body, ".gui-palette-frame > .gui-edge-blur"),
				viewTransitionName: palette ? getComputedStyle(palette).viewTransitionName : null,
				staticWhileOpen: palette?.className.includes("gui-palette--static") ?? false,
			};
		},
		expect: {
			palettes: 1,
			edgeBands: 2,
			viewTransitionName: "command-palette",
			staticWhileOpen: true,
		},
	},
	"shortcuts-dialog-shell": {
		capture: ".gui-dialog--shortcuts",
		async render(root) {
			await mount(
				<div style={{ width: "800px", height: "200px" }}>
					<ShortcutsDialog open onClose={() => {}} onOpenSettings={() => {}} />
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 300));
		},
		async measure(body) {
			const cols = body.querySelector(".gui-shortcuts-cols");
			const scroller = body.querySelector(".gui-shortcuts-scroll");
			const colHeights = [...body.querySelectorAll<HTMLElement>(".gui-shortcuts-col")].map(el =>
				Math.round(el.getBoundingClientRect().height),
			);
			return {
				edgeBands: countAll(body, ".gui-shortcuts-frame > .gui-edge-blur"),
				manageButtons: countAll(body, ".gui-shortcuts-foot .gui-btn"),
				columns: countAll(body, ".gui-shortcuts-cols > .gui-shortcuts-col"),
				sections: countAll(body, ".gui-shortcuts-cols .gui-shortcut-section"),
				colHeights,
				scrollable: scroller ? scroller.scrollHeight > scroller.clientHeight + 4 : false,
				scrollDims: scroller
					? `vh=${window.innerHeight} ${scroller.scrollHeight}/${scroller.clientHeight} dialogH=${
							body.querySelector(".gui-dialog--shortcuts")?.getBoundingClientRect().height
						} frameH=${body.querySelector(".gui-shortcuts-frame")?.getBoundingClientRect().height}`
					: "none",
				gripCount: countAll(body, ".gui-shortcut-grip"),
			};
		},
		expect: {
			edgeBands: 2,
			manageButtons: 1,
			columns: 2,
			sections: { min: 7, max: 8 },
			gripCount: { min: 6, max: 9 },
		},
	},
	"shortcuts-settings-page": {
		async render(root) {
			await mount(
				<div style={{ width: "960px", padding: "16px" }}>
					<ShortcutsSettingsPage />
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 400));
		},
		async measure(body) {
			const fields = countAll(body, ".gui-settings-field");
			return {
				fields,
				fieldsMatchRegistry: fields === SHORTCUTS.length,
				hasSearch: body.querySelector('input[placeholder*="搜索快捷键"]') !== null,
			};
		},
		expect: {
			// Every registry entry renders as a standard settings field row,
			// and the search box is the shared SearchField (placeholder set).
			fieldsMatchRegistry: true,
			hasSearch: true,
		},
	},
} satisfies Record<string, GuiScenario>;
