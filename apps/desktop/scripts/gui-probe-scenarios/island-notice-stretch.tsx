/**
 * The island's live-status stretch: a two-line pill becomes a one-line wide pill
 * while a notice is up, then shrinks back.
 *
 * The failure this guards is geometric, not logical. The island floats in a 52px
 * band the transcript reserves for it, so anything that grows it TALLER is
 * clipped or pushes content. The stretch must therefore be horizontal — and it
 * must be a real transition rather than a jump, or the effect reads as the pill
 * being replaced instead of the same object having something to say.
 *
 * Measured at both ends: the resting rectangle, the stretched one, and the
 * computed transition. A screenshot of either state alone would pass a broken
 * implementation.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readBox, readElement } from "../gui-probe-helpers";

/** The band's reserved height, from `.gui-transcript-head` — the ceiling the
 *  island must stay inside. */
const BAND = 52;

function island(notice: string | null): React.ReactNode {
	return (
		<div style={{ padding: "6px 12px", background: "var(--bg)", width: 720 } as CSSProperties}>
			<div
				className="gui-agent-island-body"
				style={{ position: "relative", left: "auto", top: "auto", transform: "none" } as CSSProperties}
			>
				<button
					type="button"
					className="gui-agent-island"
					data-agent-status="idle"
					data-agent-role="bot"
					{...(notice ? { "data-notice": "memory" } : {})}
				>
				<span className="gui-agent-island-avatar">
					<span className="gui-agent-avatar" style={{ width: 28, height: 28, display: "block" }} />
				</span>
				<span className="gui-agent-island-copy">
					<span className="gui-agent-island-line">
						<span className="gui-agent-island-name">Forge</span>
						<span className="gui-agent-role-tag">Chief of Staff</span>
					</span>
					<span className="gui-agent-island-meta">
						{notice ? (
							<span className="gui-agent-island-notice" data-kind="memory">
								<span className="gui-agent-island-notice-icon" />
								<span className="gui-agent-island-notice-text">{notice}</span>
							</span>
						) : (
							<>
								<span className="gui-agent-island-dot" aria-hidden="true" />
								<span className="gui-agent-island-status">空闲</span>
								<span className="gui-agent-island-sep" aria-hidden="true" />
								<span className="gui-agent-island-time">2h</span>
							</>
						)}
					</span>
				</span>
				<span className="gui-agent-island-go" aria-hidden="true" />
				</button>
			</div>
		</div>
	);
}

const scenarios = {
	"island-notice-stretch": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(island("记忆已更新"), root);
		},
		async measure(body: ParentNode) {
			const pill = body.querySelector<HTMLElement>(".gui-agent-island");
			const copy = body.querySelector<HTMLElement>(".gui-agent-island-copy");
			const meta = body.querySelector<HTMLElement>(".gui-agent-island-meta");
			const notice = body.querySelector<HTMLElement>(".gui-agent-island-notice");
			if (!pill) return { missing: true };
			const box = readBox(pill);
			return {
				box,
				// The whole point: wider, not taller.
				stillInsideBand: box !== null && box.h <= BAND,
				copyIsRow: copy ? getComputedStyle(copy).flexDirection === "row" : false,
				// A notice REPLACES the state line, so the meta row holds one child.
				metaChildren: meta?.children.length ?? -1,
				hasNotice: notice !== null,
				// The hairline that separates the notice from the name.
				hasSeparator: meta ? getComputedStyle(meta, "::before").width !== "auto" : false,
				// A jump would still measure right; the transition is what makes it
				// read as one control changing shape.
				transition: pill ? getComputedStyle(pill).transitionProperty : null,
				roleTagHidden: (() => {
					const tag = body.querySelector<HTMLElement>(".gui-agent-role-tag");
					// A MISSING tag is not "hidden" — the earlier version of this
					// returned true for null, so it passed while the tag was visible
					// in the screenshot. The tag must exist in this scene and compute
					// to display:none.
					if (!tag) return "absent" as const;
					return getComputedStyle(tag).display === "none";
				})(),
				readout: readElement(notice),
			};
		},
		expect: {
			stillInsideBand: true,
			copyIsRow: true,
			// One child: the notice, not the notice plus the state.
			metaChildren: 1,
			hasNotice: true,
			// The role tag gives up its space first — the notice is the transient
			// content and the name still identifies the bot.
			roleTagHidden: true,
		},
	},

	"island-notice-resting": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(island(null), root);
		},
		async measure(body: ParentNode) {
			const pill = body.querySelector<HTMLElement>(".gui-agent-island");
			const copy = body.querySelector<HTMLElement>(".gui-agent-island-copy");
			const box = readBox(pill);
			return {
				box,
				stillInsideBand: box !== null && box.h <= BAND,
				// Resting shape is the stacked column, unchanged by this feature.
				copyIsColumn: copy ? getComputedStyle(copy).flexDirection === "column" : false,
				hasNotice: body.querySelector(".gui-agent-island-notice") !== null,
				// The two-line content is what the 40px height was sized for.
				height: box?.h ?? null,
			};
		},
		expect: {
			stillInsideBand: true,
			copyIsColumn: true,
			hasNotice: false,
			height: 40,
		},
	},

	// The memory-update notice as it actually plays: resting pill, a memory
	// write lands (useIslandNotice posts), the notice REPLACES the state line
	// and the body springs wide via useMorphWidth, holds ~2.6s, then shrinks
	// back to resting shape. The static scenarios above measure the two ends;
	// this one records the travel between them as a GIF.
	"island-memory-notice-animate": {
		capture: "body",
		// The click stands in for the memory-write event landing: the GIF phase
		// replays steps AFTER the static capture, so a mount timer would fire
		// (and expire) before recording starts.
		steps: [
			{ waitMs: 700 },
			{ click: ".gui-agent-island" },
			{ waitMs: 1400 },
			{ waitMs: 1500 },
			{ waitMs: 900 },
		],
		async render(root: HTMLElement) {
			const { useEffect, useRef } = await import("react");
			const { useIslandNotice } = await import("@musepi/client-core/src/lib/island-notice");
			const { useMorphWidth } = await import("@musepi/client-core/src/lib/scene-morph");
			function MemoryNoticeIsland(): React.ReactNode {
				const bodyRef = useRef<HTMLDivElement | null>(null);
				const tickRef = useRef<HTMLDivElement | null>(null);
				const { notice, post } = useIslandNotice();
				useMorphWidth(bodyRef, notice?.text ?? "", { maxWidth: 520 });
				// Frame ticker, recording-only: headless screencast produces a
				// frame only when the page requests one (input or rAF), so the
				// timer-driven expiry would otherwise never be captured. The
				// real island's orb rAF does this job in the app; here a
				// sub-perceptual opacity flip keeps BeginFrames coming so the
				// real hooks' paints (including the CSS width transition,
				// which ticks on those frames) are recorded. It changes
				// nothing the eye can see.
				useEffect(() => {
					let raf = 0;
					let flip = false;
					const loop = (): void => {
						flip = !flip;
						if (tickRef.current) tickRef.current.style.opacity = flip ? "1" : "0.999";
						raf = requestAnimationFrame(loop);
					};
					raf = requestAnimationFrame(loop);
					return () => cancelAnimationFrame(raf);
				}, []);
				return (
					// The wrapper is the containing block and the body keeps its
					// real absolute positioning: in-flow, `width: fit-content`
					// resolves against the 720px parent up to the 520px
					// max-width, so useMorphWidth measures 520 for BOTH states
					// and the equal-width branch releases without ever
					// transitioning (measured in the transition scenario).
					<div
						ref={tickRef}
						style={{
							position: "relative",
							height: 64,
							padding: "6px 12px",
							background: "var(--bg)",
							width: 720,
						} as CSSProperties}
					>
						<div ref={bodyRef} className="gui-agent-island-body">
							<button
								type="button"
								className="gui-agent-island"
								data-agent-status="idle"
								data-agent-role="bot"
								{...(notice ? { "data-notice": "memory" } : {})}
								onClick={() =>
									post({
										kind: "memory",
										text: "记忆已更新",
										title: "mnemopi · bot:forge · 12 facts",
									})
								}
							>
								<span className="gui-agent-island-avatar">
									<span className="gui-agent-avatar" style={{ width: 28, height: 28, display: "block" }} />
								</span>
								<span className="gui-agent-island-copy">
									<span className="gui-agent-island-line">
										<span className="gui-agent-island-name">Forge</span>
										<span className="gui-agent-role-tag">Chief of Staff</span>
									</span>
									<span className="gui-agent-island-meta">
										{notice ? (
											<span className="gui-agent-island-notice" data-kind="memory" title={notice.title}>
												<span className="gui-agent-island-notice-icon" />
												<span className="gui-agent-island-notice-text">{notice.text}</span>
											</span>
										) : (
											<>
												<span className="gui-agent-island-dot" aria-hidden="true" />
												<span className="gui-agent-island-status">空闲</span>
												<span className="gui-agent-island-sep" aria-hidden="true" />
												<span className="gui-agent-island-time">2h</span>
											</>
										)}
									</span>
								</span>
								<span className="gui-agent-island-go" aria-hidden="true" />
							</button>
						</div>
					</div>
				);
			}
			await mount(<MemoryNoticeIsland />, root);
			await new Promise(resolve => setTimeout(resolve, 400));
		},
		async measure(body: ParentNode) {
			const pill = body.querySelector<HTMLElement>(".gui-agent-island");
			const box = pill ? readBox(pill) : null;
			return {
				// By the end of the steps the notice has expired (2.6s hold) and
				// the pill is back at resting shape.
				hasNotice: body.querySelector(".gui-agent-island-notice") !== null,
				stillInsideBand: box !== null && box.h <= BAND,
			};
		},
		expect: {
			hasNotice: false,
			stillInsideBand: true,
		},
	},

	// Is the width TRANSITION itself gradual, measured inside the page?
	// The GIF recording showed resting→notice width jumping in one captured
	// frame interval; this scenario samples getBoundingClientRect().width on
	// rAF after posting the notice, so it separates "transition never ran"
	// (a real useMorphWidth/harness bug) from "ran but screencast didn't
	// tick it" (a recording limitation).
	"island-memory-notice-transition": {
		capture: "body",
		async render(root: HTMLElement) {
			const { useRef } = await import("react");
			const { useIslandNotice } = await import("@musepi/client-core/src/lib/island-notice");
			const { useMorphWidth } = await import("@musepi/client-core/src/lib/scene-morph");
			function TraceIsland(): React.ReactNode {
				const bodyRef = useRef<HTMLDivElement | null>(null);
				const { notice, post } = useIslandNotice();
				useMorphWidth(bodyRef, notice?.text ?? "", { maxWidth: 520 });
				return (
					// Same containing-block wrapper as the animate scenario:
					// in-flow fit-content measures the 520px cap for both
					// states and the morph never runs. Absolute island body,
					// real positioning, real measurement.
					<div
						style={{
							position: "relative",
							height: 64,
							padding: "6px 12px",
							background: "var(--bg)",
							width: 720,
						} as CSSProperties}
					>
						<div ref={bodyRef} className="gui-agent-island-body">
							<button
								type="button"
								className="gui-agent-island"
								data-agent-status="idle"
								data-agent-role="bot"
								{...(notice ? { "data-notice": "memory" } : {})}
								onClick={() => post({ kind: "memory", text: "记忆已更新" })}
							>
								<span className="gui-agent-island-avatar">
									<span className="gui-agent-avatar" style={{ width: 28, height: 28, display: "block" }} />
								</span>
								<span className="gui-agent-island-copy">
									<span className="gui-agent-island-line">
										<span className="gui-agent-island-name">Forge</span>
										<span className="gui-agent-role-tag">Chief of Staff</span>
									</span>
									<span className="gui-agent-island-meta">
										{notice ? (
											<span className="gui-agent-island-notice" data-kind="memory">
												<span className="gui-agent-island-notice-icon" />
												<span className="gui-agent-island-notice-text">{notice.text}</span>
											</span>
										) : (
											<>
												<span className="gui-agent-island-dot" aria-hidden="true" />
												<span className="gui-agent-island-status">空闲</span>
												<span className="gui-agent-island-sep" aria-hidden="true" />
												<span className="gui-agent-island-time">2h</span>
											</>
										)}
									</span>
								</span>
								<span className="gui-agent-island-go" aria-hidden="true" />
							</button>
						</div>
					</div>
				);
			}
			await mount(<TraceIsland />, root);
			await new Promise(resolve => setTimeout(resolve, 300));
			const bodyEl = root.querySelector<HTMLElement>(".gui-agent-island-body");
			const btn = root.querySelector<HTMLElement>(".gui-agent-island");
			if (!bodyEl || !btn) return;
			const widths: number[] = [];
			const t0 = performance.now();
			const sampled = new Promise<void>(resolve => {
				const step = (): void => {
					widths.push(Math.round(bodyEl.getBoundingClientRect().width));
					if (performance.now() - t0 < 1000) requestAnimationFrame(step);
					else resolve();
				};
				requestAnimationFrame(step);
			});
			setTimeout(() => btn.click(), 150);
			await sampled;
			root.dataset.widthTrace = widths.join(",");
		},
		async measure(body: ParentNode) {
			const host = body.querySelector<HTMLElement>("[data-width-trace]") ?? (body as HTMLElement);
			const trace = (host.dataset?.widthTrace ?? "")
				.split(",")
				.map(Number)
				.filter(n => Number.isFinite(n) && n > 0);
			const start = trace[0] ?? null;
			const end = trace[trace.length - 1] ?? null;
			const lo = start !== null && end !== null ? Math.min(start, end) : null;
			const hi = start !== null && end !== null ? Math.max(start, end) : null;
			return {
				samples: trace.length,
				start,
				end,
				distinct: new Set(trace).size,
				hasIntermediate:
					lo !== null && hi !== null && trace.some(w => w > lo + 2 && w < hi - 2),
				hasNotice: body.querySelector(".gui-agent-island-notice") !== null,
				traceHead: trace.slice(0, 12),
			};
		},
		expect: {
			hasNotice: true,
			hasIntermediate: true,
		},
	},

	// The settings preview's island must morph width like the real island:
	// toggling the goal pod inside the hover popover springs the body width
	// (same useMorphWidth, same key space), it does not snap. Samples the
	// popover island body's width on rAF across a pod close.
	"goal-preview-width-transition": {
		capture: "body",
		async render(root: HTMLElement) {
			const { GoalSurfacePreview } = await import("../../src/plugins/ui-settings-appearance/GoalSurfacePreview");
			const stubRpc = {
				request: async (method: string, params: { keys?: string[] }) => {
					if (method === "settings.get") return { "goal.surface": "island" };
					if (params?.keys) return {};
					return {};
				},
				addEventListener: () => () => {},
			};
			await mount(
				<div style={{ background: "var(--bg)", width: 900, padding: 16 } as CSSProperties}>
					<GoalSurfacePreview rpc={stubRpc as never} />
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 500));
			const eye = root.querySelector<HTMLElement>('[data-goal-preview-button="island"]');
			if (!eye) return;
			// A real click toggles the popover open (synthetic mouseover does
			// not reliably drive the floating menu's React hover handlers).
			eye.click();
			await new Promise(resolve => setTimeout(resolve, 600));
			const pods = [...document.querySelectorAll<HTMLElement>('.gui-island-pod[data-pod="session-goal"]')].filter(
				el => !el.closest("[data-goal-banner]"),
			);
			const popPod = pods[0];
			const popBody = popPod?.closest<HTMLElement>(".gui-agent-island-body");
			if (!popPod || !popBody) return;
			const widths: number[] = [];
			const t0 = performance.now();
			const sampled = new Promise<void>(resolve => {
				const step = (): void => {
					widths.push(Math.round(popBody.getBoundingClientRect().width));
					if (performance.now() - t0 < 1000) requestAnimationFrame(step);
					else resolve();
				};
				requestAnimationFrame(step);
			});
			setTimeout(() => popPod.click(), 150);
			await sampled;
			root.dataset.widthTrace = widths.join(",");
		},
		async measure(body: ParentNode) {
			const host = (body.querySelector<HTMLElement>("[data-width-trace]") ?? body) as HTMLElement;
			const trace = (host.dataset?.widthTrace ?? "")
				.split(",")
				.map(Number)
				.filter(n => Number.isFinite(n) && n > 0);
			const start = trace[0] ?? null;
			const end = trace[trace.length - 1] ?? null;
			const lo = start !== null && end !== null ? Math.min(start, end) : null;
			const hi = start !== null && end !== null ? Math.max(start, end) : null;
			return {
				samples: trace.length,
				start,
				end,
				distinct: new Set(trace).size,
				hasIntermediate: lo !== null && hi !== null && trace.some(w => w > lo + 2 && w < hi - 2),
			};
		},
		expect: {
			hasIntermediate: true,
		},
	},

	// The pill NEVER rests as avatar-only: neither reference island shrinks
	// the labelled pill. The resting fold hides the DECK only (see the
	// island-deck scenarios); at rest with nothing to say the pill keeps
	// its avatar, name and state at full width.
	"island-pill-always-full": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(island(null), root);
			await new Promise(resolve => setTimeout(resolve, 400));
		},
		async measure(body: ParentNode) {
			const pill = body.querySelector<HTMLElement>(".gui-agent-island");
			const copy = body.querySelector<HTMLElement>(".gui-agent-island-copy");
			const box = readBox(pill);
			return {
				box,
				fullWidth: box !== null && box.w > 48,
				height: box?.h ?? null,
				copyVisible: copy ? getComputedStyle(copy).opacity === "1" : false,
				transition: pill ? getComputedStyle(pill).transitionProperty : null,
			};
		},
		expect: {
			fullWidth: true,
			height: 40,
			copyVisible: true,
		},
	},

	// The resting fold: deck mounted but springed to zero height, chrome
	// transparent, pods unmounted — hover springs it back (HeightMorph),
	// it does not pop in unmounted.
	"island-deck-collapsed": {
		capture: "body",
		async render(root: HTMLElement) {
			const { IslandDeck } = await import("@musepi/client-ui-agents/src/client/island-deck");
			await mount(
				<div style={{ position: "relative", height: 180, background: "var(--bg)", width: 720 } as CSSProperties}>
					<IslandDeck
						pods={[{ id: "todos", label: "任务", panelLabel: "任务" }]}
						hidden={true}
						openId={null}
						onToggle={() => {}}
					/>
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 400));
		},
		async measure(body: ParentNode) {
			const deck = body.querySelector<HTMLElement>(".gui-island-deck");
			const box = readBox(deck);
			return {
				box,
				collapsed: deck?.hasAttribute("data-collapsed") ?? false,
				podRows: body.querySelectorAll(".gui-island-pod").length,
				borderTransparent: deck ? getComputedStyle(deck).borderTopColor === "rgba(0, 0, 0, 0)" : false,
				pointerEvents: deck ? getComputedStyle(deck).pointerEvents : null,
			};
		},
		expect: {
			collapsed: true,
			podRows: 0,
			borderTransparent: true,
			pointerEvents: "none",
		},
	},

	"island-deck-expanded": {
		capture: "body",
		async render(root: HTMLElement) {
			const { IslandDeck } = await import("@musepi/client-ui-agents/src/client/island-deck");
			await mount(
				<div style={{ position: "relative", height: 180, background: "var(--bg)", width: 720 } as CSSProperties}>
					<IslandDeck
						pods={[{ id: "todos", label: "任务", panelLabel: "任务" }]}
						hidden={false}
						openId={null}
						onToggle={() => {}}
					/>
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 400));
		},
		async measure(body: ParentNode) {
			const deck = body.querySelector<HTMLElement>(".gui-island-deck");
			const box = readBox(deck);
			return {
				box,
				deckHeight: box !== null && box.h >= 32,
				podRows: body.querySelectorAll(".gui-island-pod").length,
			};
		},
		expect: {
			deckHeight: true,
			podRows: 1,
		},
	},

	// Memory + connection pods: the standing "what it knows" count and the
	// dropped-daemon state with its remedy, both in the deck.
	"island-memory-connection-pods": {
		capture: "body",
		async render(root: HTMLElement) {
			const { IslandDeck } = await import("@musepi/client-ui-agents/src/client/island-deck");
			const { connectionIslandPod, memoryIslandPod } = await import(
				"@musepi/client-ui-agents/src/client/island-pods"
			);
			const pods = [
				memoryIslandPod({ count: 12, onOpen: () => {} }),
				connectionIslandPod({ state: "closed", onReconnect: () => {} }),
			].filter((pod): pod is NonNullable<typeof pod> => pod !== null);
			await mount(
				<div style={{ position: "relative", height: 200, background: "var(--bg)", width: 720 } as CSSProperties}>
					<IslandDeck pods={pods} openId={"connection"} onToggle={() => {}} />
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 500));
		},
		async measure(body: ParentNode) {
			const text = body.textContent ?? "";
			return {
				podRows: body.querySelectorAll(".gui-island-pod").length,
				memoryLabel: text.includes("12"),
				connectionLabel: text.includes("连接断开") || text.includes("Connection lost"),
				reconnectOffered: text.includes("重新连接") || text.includes("Reconnect"),
			};
		},
		expect: {
			podRows: 2,
			memoryLabel: true,
			connectionLabel: true,
			reconnectOffered: true,
		},
	},

	// The goal-surface preview: REAL components (island pill + deck + goal
	// pod, composer chip + goal card) against a stub goal — the choice is
	// judged by the surfaces themselves, and both start expended/open.
	"goal-surface-preview": {
		capture: "body",
		async render(root: HTMLElement) {
			const { GoalSurfacePreview } = await import("../../src/plugins/ui-settings-appearance/GoalSurfacePreview");
			const stubRpc = {
				request: async (method: string, params: { keys?: string[] }) => {
					if (method === "settings.get") return { "goal.surface": "island" };
					if (params?.keys) return {};
					return {};
				},
				addEventListener: () => () => {},
			};
			await mount(
				<div style={{ background: "var(--bg)", width: 900, padding: 16 } as CSSProperties}>
					<GoalSurfacePreview rpc={stubRpc as never} />
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 700));
		},
		steps: [
			{ waitMs: 500 },
			{ hover: '[data-goal-preview-button="composer"]' },
			{ waitMs: 800 },
			{ click: ".gui-menu-popup .gui-mode-chip" },
			{ waitMs: 600 },
			{ hover: '[data-goal-preview-button="island"]' },
			{ waitMs: 900 },
		],
		async measure(body: ParentNode) {
			const text = body.textContent ?? "";
			const deck = body.querySelector<HTMLElement>(".gui-island-deck");
			const pill = body.querySelector<HTMLElement>(".gui-agent-island");
			const banner = body.querySelector<HTMLElement>("[data-goal-banner]");
			const deckBox = deck ? deck.getBoundingClientRect() : null;
			const pillBox = pill ? pill.getBoundingClientRect() : null;
			return {
				composerCard: text.includes("Composer") || text.includes("Composer 卡片"),
				islandCard: text.includes("Agent 岛") || text.includes("Agent island"),
				bannerDeck: deck !== null,
				// The banner is a fixed-size category portrait: its height never
				// follows the pod panel inside it.
				bannerHeight: banner ? Math.round(banner.getBoundingClientRect().height) : null,
				optionRows: body.querySelectorAll("[data-goal-surface-option]").length,
				previewButtons: body.querySelectorAll("[data-goal-preview-button]").length,
				// The deck is INSIDE the island body now: its top edge meets the
				// pill row's bottom (the hairline lives inside the deck box).
				deckGap: pillBox && deckBox ? Math.round(deckBox.top - pillBox.bottom) : null,
			};
		},
		expect: {
			composerCard: true,
			islandCard: true,
			bannerDeck: true,
			bannerHeight: 132,
			optionRows: 2,
			previewButtons: 2,
			deckGap: 0,
		},
	},

	// The integrated island body expanding: pill row + deck in ONE surface.
	// The regression this guards: body width must morph WITH the height
	// spring when the pod opens (not snap wide first), and the height spring
	// must run to completion (not stop halfway and jump).
	"island-body-animate": {
		capture: "body",
		steps: [
			{ waitMs: 600 },
			{ hover: '[data-goal-preview-button="island"]' },
			{ waitMs: 1300 },
			{ hover: '[data-goal-preview-button="composer"]' },
			{ waitMs: 1000 },
		],
		async render(root: HTMLElement) {
			const { GoalSurfacePreview } = await import("../../src/plugins/ui-settings-appearance/GoalSurfacePreview");
			const stubRpc = {
				request: async (method: string, params: { keys?: string[] }) => {
					if (method === "settings.get") return { "goal.surface": "island" };
					if (params?.keys) return {};
					return {};
				},
				addEventListener: () => () => {},
			};
			await mount(
				<div style={{ background: "var(--bg)", width: 900, padding: 16 } as CSSProperties}>
					<GoalSurfacePreview rpc={stubRpc as never} />
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 400));
		},
		async measure(body: ParentNode) {
			const banner = body.querySelector<HTMLElement>("[data-goal-banner]");
			return {
				bannerHeight: banner ? Math.round(banner.getBoundingClientRect().height) : null,
				bodyPresent: body.querySelector(".gui-agent-island-body") !== null,
			};
		},
		expect: {
			bannerHeight: 132,
			bodyPresent: true,
		},
	},

	// Every live activity in one deck: approvals/asks jump rows, todo/jobs/
	// works/learning/goal panels, memory + connection pods. The steps walk the
	// expandable ones open one at a time (single-open, like the real island).
	"island-activities": {
		capture: "body",
		steps: [
			{ waitMs: 500 },
			{ click: '.gui-island-pod[data-pod="todo"]' },
			{ waitMs: 900 },
			{ click: '.gui-island-pod[data-pod="jobs"]' },
			{ waitMs: 900 },
			{ click: '.gui-island-pod[data-pod="works"]' },
			{ waitMs: 900 },
			{ click: '.gui-island-pod[data-pod="learning"]' },
			{ waitMs: 900 },
			{ click: '.gui-island-pod[data-pod="session-goal"]' },
			{ waitMs: 1100 },
		],
		async render(root: HTMLElement) {
			const { useState } = await import("react");
			const { IslandDeck } = await import("@musepi/client-ui-agents/src/client/island-deck");
			const podsMod = await import("@musepi/client-ui-agents/src/client/island-pods");
			const stubRpc = {
				request: async () => ({
					enabled: true,
					objective: "Ship the 0.8.0 release notes",
					status: "active",
					tokensUsed: 123400,
					tokenBudget: 200000,
					timeUsedSeconds: 754,
				}),
				addEventListener: () => () => {},
			};
			function ActivitiesDeck(): React.ReactNode {
				const [openId, setOpenId] = useState<string | null>(null);
				const pods = [
					podsMod.approvalsIslandPod({ count: 1, onJump: () => {} }),
					podsMod.asksIslandPod({ count: 1, onJump: () => {} }),
					podsMod.todoIslandPod({
						phases: [
							{
								name: "Ship",
								done: 0,
								total: 2,
								tasks: [
									{ content: "write the pod", status: "in_progress" },
									{ content: "verify the morph", status: "pending" },
								],
							},
						] as never,
						total: 2,
						done: 0,
						hasActive: true,
						current: "write the pod",
						appendText: "",
						onAppendChange: () => {},
						onOp: () => {},
					}),
					podsMod.jobsIslandPod({
						running: [
							{ id: "job-1", type: "bash", status: "running", label: "bun test", startTime: Date.now() },
						] as never,
						now: Date.now(),
						onCancel: () => {},
						onDetails: () => {},
					}),
					podsMod.worksIslandPod({
						works: [
							{
								id: "w2-aa",
								fromBotId: "chief",
								toBotId: "writer",
								fromName: "Chief",
								toName: "Writer",
								task: "做 A 版海报",
								status: "running",
								question: "尺寸用多大？",
								createdAt: 1,
								updatedAt: 2,
							},
						],
						nudges: {},
						onNudgeChange: () => {},
						onCancel: () => {},
						onResume: () => {},
						onAbandon: () => {},
						onNudge: () => {},
						onOpenBotChat: () => {},
					}),
					podsMod.sessionGoalIslandPod({
						detail: {
							enabled: true,
							objective: "Ship the 0.8.0 release notes",
							status: "active",
							tokensUsed: 123400,
							tokenBudget: 200000,
							timeUsedSeconds: 754,
						},
						rpc: stubRpc as never,
						sessionId: "preview",
						onChanged: () => {},
						onClose: () => setOpenId(null),
					}),
					podsMod.learningIslandPod({
						items: [
							{
								id: "learn-aa",
								action: "create",
								name: "poster-flow",
								description: "画海报的流程：先定尺寸再排版",
								body: "# 海报流程",
								at: 1,
							},
						],
						onDecide: () => {},
					}),
					podsMod.memoryIslandPod({ count: 12, onOpen: () => {} }),
					podsMod.connectionIslandPod({ state: "closed", onReconnect: () => {} }),
				].filter((pod): pod is NonNullable<typeof pod> => pod !== null);
				return (
					<div style={{ position: "relative", height: 640, background: "var(--bg)", width: 720 } as CSSProperties}>
						<IslandDeck pods={pods} openId={openId} onToggle={id => setOpenId(open => (open === id ? null : id))} />
					</div>
				);
			}
			await mount(<ActivitiesDeck />, root);
			await new Promise(resolve => setTimeout(resolve, 500));
		},
		async measure(body: ParentNode) {
			return {
				podRows: body.querySelectorAll(".gui-island-pod").length,
			};
		},
		expect: {
			podRows: 9,
		},
	},

	// The asks pod: a pending questionnaire rides as a warn-toned jump row
	// (the card itself stays docked above the composer).
	"island-asks-pod": {
		capture: "body",
		async render(root: HTMLElement) {
			const { IslandDeck } = await import("@musepi/client-ui-agents/src/client/island-deck");
			const { asksIslandPod } = await import("@musepi/client-ui-agents/src/client/island-pods");
			const pod = asksIslandPod({ count: 2, onJump: () => {} });
			await mount(
				<div style={{ position: "relative", height: 160, background: "var(--bg)", width: 720 } as CSSProperties}>
					<IslandDeck pods={pod ? [pod] : []} openId={null} onToggle={() => {}} />
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 400));
		},
		async measure(body: ParentNode) {
			const row = body.querySelector<HTMLElement>(".gui-island-pod[data-pod='asks']");
			return {
				rowTone: row?.dataset.tone ?? null,
				countBadge: row?.querySelector(".gui-island-pod-count")?.textContent ?? null,
			};
		},
		expect: {
			rowTone: "warn",
			countBadge: "2",
		},
	},

	// The delegations pod: a running work with a question waiting on an
	// answer, an abandoned one offering resume — the person's window into
	// work the bots handed each other.
	"island-works-pod": {
		capture: "body",
		async render(root: HTMLElement) {
			const { IslandDeck } = await import("@musepi/client-ui-agents/src/client/island-deck");
			const { worksIslandPod } = await import("@musepi/client-ui-agents/src/client/island-pods");
			const pod = worksIslandPod({
				works: [
					{
						id: "w2-aa",
						fromBotId: "chief",
						toBotId: "writer",
						fromName: "Chief",
						toName: "Writer",
						task: "做 A 版海报",
						status: "running",
						question: "尺寸用多大？",
						createdAt: 1,
						updatedAt: 2,
					},
					{
						id: "w1-bb",
						fromBotId: "chief",
						toBotId: "writer",
						fromName: "Chief",
						toName: "Writer",
						task: "写发布说明",
						status: "abandoned",
						createdAt: 1,
						updatedAt: 2,
					},
				],
				nudges: {},
				onNudgeChange: () => {},
				onCancel: () => {},
				onResume: () => {},
				onAbandon: () => {},
				onNudge: () => {},
				onOpenBotChat: () => {},
			});
			await mount(
				<div style={{ position: "relative", height: 420, background: "var(--bg)", width: 720 } as CSSProperties}>
					<IslandDeck pods={pod ? [pod] : []} openId="works" onToggle={() => {}} />
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 500));
		},
		async measure(body: ParentNode) {
			const rows = body.querySelectorAll(".gui-island-work");
			const text = body.textContent ?? "";
			return {
				workRows: rows.length,
				questionVisible: text.includes("尺寸用多大？"),
				hasNudgeInput: body.querySelector(".gui-island-work-nudge") !== null,
				resumeOffered: text.includes("恢复") || text.includes("Resume"),
			};
		},
		expect: {
			workRows: 2,
			questionVisible: true,
			hasNudgeInput: true,
			resumeOffered: true,
		},
	},

	// Deck fold/unfold motion: the HeightMorph spring must produce
	// intermediate heights (no pop), the folding deck must show its exit
	// snapshot while collapsing (content retracts instead of vanishing into
	// an empty box), and the box must settle at zero rows height.
	"island-deck-collapse-motion": {
		capture: "body",
		async render(root: HTMLElement) {
			const { useEffect, useRef, useState } = await import("react");
			const { IslandDeck } = await import("@musepi/client-ui-agents/src/client/island-deck");
			function DeckFoldProbe(): React.ReactNode {
				const [hidden, setHidden] = useState(false);
				const wrapRef = useRef<HTMLDivElement | null>(null);
				useEffect(() => {
					const wrap = wrapRef.current;
					if (!wrap) return;
					const heights: number[] = [];
					let exitSeen = false;
					const t0 = performance.now();
					let raf = 0;
					const sample = (): void => {
						const deck = wrap.querySelector<HTMLElement>(".gui-island-deck");
						if (deck) heights.push(Math.round(deck.getBoundingClientRect().height));
						if (wrap.querySelector(".gui-island-deck-exit")) exitSeen = true;
						if (performance.now() - t0 < 950) {
							raf = requestAnimationFrame(sample);
						} else {
							wrap.dataset.collapseTrace = heights.join(",");
							wrap.dataset.collapseExit = exitSeen ? "1" : "0";
						}
					};
					raf = requestAnimationFrame(sample);
					const timer = window.setTimeout(() => setHidden(true), 160);
					return () => {
						cancelAnimationFrame(raf);
						clearTimeout(timer);
					};
				}, []);
				return (
					<div ref={wrapRef} style={{ position: "relative", height: 220, background: "var(--bg)", width: 720 }}>
						<IslandDeck
							pods={[
								{ id: "todo", label: "任务", panelLabel: "任务" },
								{ id: "jobs", label: "后台任务", panelLabel: "后台任务" },
							]}
							hidden={hidden}
							openId={null}
							onToggle={() => {}}
						/>
					</div>
				);
			}
			await mount(<DeckFoldProbe />, root);
			await new Promise(resolve => setTimeout(resolve, 1100));
		},
		async measure(body: ParentNode) {
			const host = (body.querySelector<HTMLElement>("[data-collapse-trace]") ??
				body.querySelector<HTMLElement>(".gui-island-deck")?.parentElement) as HTMLElement | null;
			const trace = (host?.dataset?.collapseTrace ?? "")
				.split(",")
				.map(Number)
				.filter(n => Number.isFinite(n));
			const start = trace[0] ?? null;
			const end = trace[trace.length - 1] ?? null;
			const lo = start !== null && end !== null ? Math.min(start, end) : null;
			const hi = start !== null && end !== null ? Math.max(start, end) : null;
			return {
				samples: trace.length,
				start,
				end,
				distinct: new Set(trace).size,
				hasIntermediate:
					lo !== null && hi !== null && trace.some(h => h > lo + 2 && h < hi - 2),
				exitSeen: host?.dataset?.collapseExit === "1",
				endHeight: end,
			};
		},
		expect: {
			hasIntermediate: true,
			exitSeen: true,
			endHeight: { max: 2 },
		},
	},

	// Deck fold/unfold recording scenario: steps click a probe toggle to fold
	// and unfold so --gif captures both directions in motion.
	"island-deck-fold-animate": {
		capture: "body",
		steps: [
			{ waitMs: 350 },
			{ click: "[data-probe-fold]" },
			{ waitMs: 900 },
			{ click: "[data-probe-fold]" },
			{ waitMs: 900 },
		],
		async render(root: HTMLElement) {
			const { useState } = await import("react");
			const { IslandDeck } = await import("@musepi/client-ui-agents/src/client/island-deck");
			function DeckFoldInteractive(): React.ReactNode {
				const [hidden, setHidden] = useState(false);
				return (
					<div style={{ position: "relative", height: 220, background: "var(--bg)", width: 720 }}>
						<IslandDeck
							pods={[
								{ id: "todo", label: "任务", panelLabel: "任务" },
								{ id: "jobs", label: "后台任务", panelLabel: "后台任务" },
							]}
							hidden={hidden}
							openId={null}
							onToggle={() => {}}
						/>
						<button
							type="button"
							data-probe-fold=""
							onClick={() => setHidden(v => !v)}
							style={{ position: "absolute", left: 8, top: 8, fontSize: 10 }}
						>
							fold
						</button>
					</div>
				);
			}
			await mount(<DeckFoldInteractive />, root);
			await new Promise(resolve => setTimeout(resolve, 300));
		},
		async measure(body: ParentNode) {
			const deck = body.querySelector<HTMLElement>(".gui-island-deck");
			const box = readBox(deck);
			return {
				collapsed: deck?.hasAttribute("data-collapsed") ?? false,
				deckHeight: box?.h ?? null,
			};
		},
		expect: {
			collapsed: false,
			deckHeight: { min: 32 },
		},
	},

	// Pod panel collapse motion: opening a pod then closing it must spring
	// its height smoothly while the closing panel keeps painting through the
	// exit snapshot instead of disappearing on frame 0.
	"island-pod-collapse-motion": {
		capture: "body",
		async render(root: HTMLElement) {
			const { useEffect, useRef, useState } = await import("react");
			const { IslandDeck } = await import("@musepi/client-ui-agents/src/client/island-deck");
			function PodCollapseProbe(): React.ReactNode {
				const [openId, setOpenId] = useState<string | null>("todo");
				const wrapRef = useRef<HTMLDivElement | null>(null);
				useEffect(() => {
					const wrap = wrapRef.current;
					if (!wrap) return;
					const heights: number[] = [];
					let exitSeen = false;
					let raf = 0;
					const t0 = performance.now();
					let closedAt = 0;
					const sample = (): void => {
						const now = performance.now();
						if (closedAt === 0 && now - t0 > 520) {
							closedAt = now;
							setOpenId(null);
						}
						if (closedAt > 0) {
							const deck = wrap.querySelector<HTMLElement>(".gui-island-deck");
							if (deck) heights.push(Math.round(deck.getBoundingClientRect().height));
							if (wrap.querySelector(".gui-island-pod-panel-exit")) exitSeen = true;
						}
						if (closedAt === 0 || now - closedAt < 650) {
							raf = requestAnimationFrame(sample);
						} else {
							wrap.dataset.collapseTrace = heights.join(",");
							wrap.dataset.collapseExit = exitSeen ? "1" : "0";
						}
					};
					raf = requestAnimationFrame(sample);
					return () => cancelAnimationFrame(raf);
				}, []);
				return (
					<div ref={wrapRef} style={{ position: "relative", height: 260, background: "var(--bg)", width: 720 }}>
						<IslandDeck
							pods={[
								{
									id: "todo",
									label: "任务",
									panelLabel: "任务",
									panel: <div style={{ padding: 8 }}>面板内容</div>,
								},
							]}
							hidden={false}
							openId={openId}
							onToggle={id => setOpenId(open => (open === id ? null : id))}
						/>
					</div>
				);
			}
			await mount(<PodCollapseProbe />, root);
			await new Promise(resolve => setTimeout(resolve, 1300));
		},
		async measure(body: ParentNode) {
			const host = (body.querySelector<HTMLElement>("[data-collapse-trace]") ??
				body.querySelector<HTMLElement>(".gui-island-deck")?.parentElement) as HTMLElement | null;
			const trace = (host?.dataset?.collapseTrace ?? "")
				.split(",")
				.map(Number)
				.filter(n => Number.isFinite(n));
			const start = trace[0] ?? null;
			const end = trace[trace.length - 1] ?? null;
			const lo = start !== null && end !== null ? Math.min(start, end) : null;
			const hi = start !== null && end !== null ? Math.max(start, end) : null;
			return {
				samples: trace.length,
				start,
				end,
				distinct: new Set(trace).size,
				hasIntermediate:
					lo !== null && hi !== null && trace.some(h => h > lo + 2 && h < hi - 2),
				exitSeen: host?.dataset?.collapseExit === "1",
			};
		},
		expect: {
			hasIntermediate: true,
			exitSeen: true,
		},
	},

	// DM capsule switch: switching the island head from the single-bot pill to
	// the DM two-face capsule must spring the body width through intermediate
	// frames instead of snapping to the capsule width.
	"island-dm-switch-motion": {
		capture: "body",
		async render(root: HTMLElement) {
			const { useEffect, useRef, useState } = await import("react");
			const { useMorphWidth } = await import("@musepi/client-core/src/lib/scene-morph");
			const { BotDmCapsule } = await import("@musepi/client-ui-agents/src/client/BotDirectMessageButton");
			function DmSwitchProbe(): React.ReactNode {
				const [mode, setMode] = useState<"pill" | "dm">("pill");
				const bodyRef = useRef<HTMLDivElement | null>(null);
				useMorphWidth(bodyRef, mode, { maxWidth: 520 });
				useEffect(() => {
					const bodyEl = bodyRef.current;
					if (!bodyEl) return;
					const widths: number[] = [];
					const t0 = performance.now();
					let raf = 0;
					const sample = (): void => {
						widths.push(Math.round(bodyEl.getBoundingClientRect().width));
						if (performance.now() - t0 < 950) {
							raf = requestAnimationFrame(sample);
						} else {
							root.dataset.widthTrace = widths.join(",");
						}
					};
					raf = requestAnimationFrame(sample);
					const timer = window.setTimeout(() => setMode("dm"), 160);
					return () => {
						cancelAnimationFrame(raf);
						clearTimeout(timer);
					};
				}, []);
				return (
					<div style={{ position: "relative", height: 96, background: "var(--bg)", width: 720 }}>
						<div ref={bodyRef} className="gui-agent-island-body">
							{mode === "dm" ? (
								<BotDmCapsule
									bots={[
										{ id: "leo", name: "Leo", avatar: "hex", color: "#22c55e" },
										{ id: "hagen", name: "Hagen", avatar: "punk:notes", color: "#4f7cff" },
									]}
								/>
							) : (
								<button type="button" className="gui-agent-island" data-agent-status="idle">
									<span className="gui-agent-island-avatar">
										<span className="gui-agent-avatar" style={{ width: 28, height: 28, display: "block" }} />
									</span>
									<span className="gui-agent-island-copy">
										<span className="gui-agent-island-line">
											<span className="gui-agent-island-name">Leo</span>
										</span>
										<span className="gui-agent-island-meta">
											<span className="gui-agent-island-dot" aria-hidden="true" />
											<span className="gui-agent-island-status">空闲</span>
										</span>
									</span>
								</button>
							)}
						</div>
					</div>
				);
			}
			await mount(<DmSwitchProbe />, root);
			await new Promise(resolve => setTimeout(resolve, 1100));
		},
		async measure(body: ParentNode) {
			const host = body.querySelector<HTMLElement>("[data-width-trace]") ?? (body as HTMLElement);
			const trace = (host.dataset?.widthTrace ?? "")
				.split(",")
				.map(Number)
				.filter(n => Number.isFinite(n) && n > 0);
			const start = trace[0] ?? null;
			const end = trace[trace.length - 1] ?? null;
			const lo = start !== null && end !== null ? Math.min(start, end) : null;
			const hi = start !== null && end !== null ? Math.max(start, end) : null;
			return {
				samples: trace.length,
				start,
				end,
				distinct: new Set(trace).size,
				hasIntermediate:
					lo !== null && hi !== null && trace.some(w => w > lo + 2 && w < hi - 2),
				isDmCapsule: body.querySelector("[data-bot-dm-capsule]") !== null,
			};
		},
		expect: {
			hasIntermediate: true,
			isDmCapsule: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
