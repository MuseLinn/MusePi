/**
 * The inner foldable screen: a panel as a centred modal over the chat.
 *
 * On an unfolded foldable the conversation and a panel share the screen. This
 * scenario mounts the modal chrome the inner screen renders — backdrop, rounded
 * card, the still-visible transcript behind — so a layout pass can judge that
 * the panel floats clear of the tab bar and does not bury the chat.
 *
 * It is markup, not the live `App`: the live shell needs a peer connection and
 * a fold posture the probe cannot set (`data-harmony-fold` is written by the
 * native bridge). The behavior — panel opens in the modal instead of replacing
 * the chat, backdrop closes it — is covered by
 * `client-core/test/app-mobile-navigation.test.tsx`, which drives the real App
 * with the attribute set.
 */
import { type GuiScenario, measure, mount } from "../gui-probe-helpers";

const SELECTORS = {
	backdrop: ".sh-panel-modal-backdrop",
	modal: ".sh-panel-modal",
	body: ".sh-panel-modal-body",
};

export default {
	"inner-screen-panel-modal": {
		rootClasses: ["sh-has-tabbar"],
		// The modal is `position: fixed`, so an element/full-page capture of the
		// scroll content crops it. `viewport` captures what is painted, which is
		// exactly the surface a person sees.
		capture: "viewport",
		async render(root) {
			await mount(
				<div
					className="sh-app"
					data-surface="mobile"
					style={{ position: "relative", height: "100%", width: "100%" }}
				>
					{/* The chat behind the modal: composer and a couple of messages. */}
					<section className="sh-content" data-rail="false">
						<div className="sh-transcript">
							<div className="tr-root">
								<div className="tr-row tr-row--user">
									<div className="tr-body">
										<div className="tr-prose">帮我建一个数据库迁移。</div>
									</div>
									<div className="tr-gutter" />
								</div>
								<div className="tr-row tr-row--assistant">
									<div className="tr-gutter" />
									<div className="tr-body">
										<div className="tr-prose">好的，我先把迁移脚本写出来，再确认用哪种数据库。</div>
									</div>
								</div>
							</div>
						</div>
					</section>
					<div className="sh-composer" style={{ padding: 12 }}>
						<div className="gui-input" style={{ padding: 10 }}>
							继续…
						</div>
					</div>
					{/* The modal the inner screen renders over it. */}
					<div className="sh-panel-modal-backdrop" />
					<div className="sh-panel-modal" role="dialog" aria-modal="true" aria-label="Panels">
						<div className="sh-panel-modal-body">
							<div className="sh-panel">
								<div className="sh-panel-head">
									<h2 className="sh-panel-title">Files</h2>
								</div>
								<div style={{ padding: 8, opacity: 0.7 }}>src/ · package.json · README.md</div>
							</div>
						</div>
					</div>
				</div>,
				root,
			);
			// The modal animates in over 180ms; capture after it settles, or the
			// screenshot shows a half-entered card the geometry assertions (run
			// later, on the settled DOM) would disagree with.
			await new Promise(resolve => setTimeout(resolve, 260));
		},
		async measure(body) {
			const modal = body.querySelector<HTMLElement>(".sh-panel-modal");
			const box = modal?.getBoundingClientRect();
			return {
				elements: measure(body, SELECTORS),
				composerVisible: body.querySelector(".sh-composer") !== null,
				// The modal body must not clip its content horizontally: a panel
				// wider than its column scrolls sideways, which reads as cut text.
				modalNoHOverflow: (() => {
					const m = body.querySelector<HTMLElement>(".sh-panel-modal");
					if (!m) return false;
					return m.scrollWidth <= m.clientWidth + 1;
				})(),
				headLeftInset: (() => {
					const m = body.querySelector<HTMLElement>(".sh-panel-modal")?.getBoundingClientRect();
					const h = body.querySelector<HTMLElement>(".sh-panel-head")?.getBoundingClientRect();
					return m && h ? Math.round(h.left - m.left) : null;
				})(),
				// Centred on the viewport, not pinned to it.
				centred:
					box !== undefined &&
					Math.abs(box.left + box.width / 2 - window.innerWidth / 2) <= 2 &&
					Math.abs(box.top + box.height / 2 - window.innerHeight / 2) <= 2,
				// Leaves room around itself rather than filling the screen.
				insetFromViewport:
					box !== undefined && box.width < window.innerWidth - 16 && box.height < window.innerHeight - 16,
			};
		},
		expect: {
			modal: { display: "flex" },
			composerVisible: true,
			centred: true,
			insetFromViewport: true,
			// The panel's own padding survives inside the modal: a head flush
			// against the card edge was the clipping this scenario first caught.
			modalNoHOverflow: true,
			headLeftInset: { min: 12, max: 40 },
		},
	},
} satisfies Record<string, GuiScenario>;
