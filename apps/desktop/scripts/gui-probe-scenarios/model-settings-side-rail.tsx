/**
 * Settings → 模型与供应商 → 角色模型: the labeled side rail must keep its
 * 180px grid column.
 *
 * Regression: the page rail shared the class `.gui-model-rail` with the model
 * selector's ICONS-ONLY 43px rail (gui-settings.css). The icon definitions
 * leaked `width: 43px; align-items: center` into the labeled list, squeezing
 * entries to one character per line. The page rail is `.gui-model-side-rail`
 * now; this scenario pins both widths apart (selector rail stays 43px — see
 * model-menu-filter-rail — this one stays a labeled column).
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

/** The page.tsx rail markup, verbatim classes (roles tab split pane). */
function fixture() {
	return (
		<div
			className="gui-settings-content--fill"
			style={{ width: "100%", height: 640 } as CSSProperties}
		>
			<div className="gui-model-pane-body">
				<div className="gui-model-rail-wrap">
					<nav className="gui-model-side-rail" aria-label="角色模型">
						<button type="button" className="gui-model-rail-entry gui-model-rail-entry--active">
							<span className="gui-model-rail-label">角色模型</span>
							<span className="gui-model-rail-count">2/10</span>
						</button>
						<button type="button" className="gui-model-rail-entry">
							<span className="gui-model-rail-label">所有模型</span>
							<span className="gui-model-rail-count">426</span>
						</button>
						<div className="gui-model-rail-group">已注册的供应商</div>
						<button type="button" className="gui-model-rail-entry">
							<span className="gui-model-rail-logo" aria-hidden="true" />
							<span className="gui-model-rail-label truncate">Agnes</span>
							<span className="gui-model-rail-count">3</span>
						</button>
						<button type="button" className="gui-model-rail-entry">
							<span className="gui-model-rail-logo" aria-hidden="true" />
							<span className="gui-model-rail-label truncate">OpenCode Go</span>
							<span className="gui-model-rail-count">30</span>
						</button>
						<div className="gui-model-rail-group">未注册的供应商</div>
						<button type="button" className="gui-model-rail-entry">
							<span className="gui-model-rail-logo" aria-hidden="true" />
							<span className="gui-model-rail-label truncate">Anthropic</span>
						</button>
					</nav>
					<div className="gui-model-rail-body">
						<div className="gui-role-grid">
							<div className="gui-role-card">
								<div className="gui-role-card-head">
									<span className="gui-role-tag">DEFAULT</span>
								</div>
							</div>
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}

export default {
	"model-settings-side-rail": {
		capture: ".gui-model-rail-wrap",
		async render(root) {
			await mount(fixture(), root);
		},
		measure(body: ParentNode) {
			const rail = body.querySelector<HTMLElement>(".gui-model-side-rail");
			const firstLabel = body.querySelector<HTMLElement>(".gui-model-side-rail .gui-model-rail-label");
			const group = body.querySelector<HTMLElement>(".gui-model-side-rail .gui-model-rail-group");
			return {
				entries: body.querySelectorAll(".gui-model-side-rail .gui-model-rail-entry").length,
				elements: {
					sideRail: readElement(rail),
					firstLabel: readElement(firstLabel),
					group: readElement(group),
				},
			};
		},
		expect: {
			// The labeled column keeps its 180px grid track (minus the wrap's own
			// padding); the 43px icon-rail width leaking in is the regression.
			sideRail: { "box.w": { min: 160, max: 200 } },
			// Entries rendered at all: a squeezed rail still contains the nodes.
			entries: { min: 4 },
			// One line per label: squeezed into 43px, "角色模型" wrapped to one
			// character per line and the label box grew past 60px tall.
			firstLabel: { "box.h": { max: 24 }, "box.w": { min: 40 } },
			group: { "box.w": { min: 100 } },
		},
	},
} satisfies Record<string, GuiScenario>;
