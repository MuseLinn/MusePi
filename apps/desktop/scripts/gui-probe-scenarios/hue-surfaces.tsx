/**
 * Hue modifiers on real surfaces (KiroCrew parity):
 *  - incognito memory chip wears the warn on-pane tint, persistent does not;
 *  - the queued chip uses the warn step, not the accent wash;
 *  - a pending approval card breathes the warm glow ring;
 *  - the disconnected instance pill tints danger, the connected one does not.
 *
 * Computed-style assertions: each pair must differ in the hue direction —
 * a modifier that silently stops applying (selector/order) reddens here.
 */
import type { CSSProperties } from "react";
import { InstanceButton } from "../../src/components/InstanceButton";
import { MemoryModeChip } from "../../src/components/MemoryModePicker";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

const seat = { display: "flex", flexWrap: "wrap", gap: 16, padding: 24, alignItems: "flex-start" } as CSSProperties;
const noop = () => {};

function fixture() {
	return (
		<div style={seat}>
			<span id="chip-persistent">
				<MemoryModeChip value="persistent" onChange={noop} />
			</span>
			<span id="chip-incognito">
				<MemoryModeChip value="incognito" onChange={noop} />
			</span>
			<button type="button" className="sh-queued" id="queued-chip">
				排队 ×2
			</button>
			<div
				id="accent-probe"
				style={{ width: 60, height: 24, background: "var(--accent-muted)" } as CSSProperties}
			/>
			<div
				id="warn-probe"
				style={{ width: 60, height: 24, background: "var(--glass-on-pane-tint-warn)" } as CSSProperties}
			/>
			<span id="inst-on">
				<InstanceButton
					rpc={null}
					connected={true}
					daemonUrl="http://127.0.0.1:1"
					hosts={[]}
					onSwitchHost={noop}
					onAddTarget={noop}
					onRemoveHost={noop}
					onReconnect={noop}
					onDisconnect={noop}
					onOpenWorkspace={noop}
					onOpenManager={noop}
					onOpenDisclaimer={noop}
					compact
				/>
			</span>
			<span id="inst-off">
				<InstanceButton
					rpc={null}
					connected={false}
					daemonUrl="http://127.0.0.1:1"
					hosts={[]}
					onSwitchHost={noop}
					onAddTarget={noop}
					onRemoveHost={noop}
					onReconnect={noop}
					onDisconnect={noop}
					onOpenWorkspace={noop}
					onOpenManager={noop}
					onOpenDisclaimer={noop}
					compact
				/>
			</span>
		</div>
	);
}

function approvalFixture() {
	return (
		<div style={{ padding: 24 } as CSSProperties}>
			<div
				id="approval"
				className="sh-approval"
				style={
					{
						position: "relative",
						left: 0,
						transform: "none",
						width: 340,
						maxHeight: "none",
					} as CSSProperties
				}
			>
				<div className="sh-approval-title">等待批准</div>
				<div className="sh-approval-prompt">run: rm -rf build</div>
				<div className="sh-approval-actions">
					<button type="button" className="sh-btn">
						拒绝
					</button>
					<button type="button" className="sh-btn sh-btn-approve">
						允许一次
					</button>
				</div>
			</div>
		</div>
	);
}

let reads: Record<string, string | boolean> = {};

export default {
	"hue-surfaces": {
		capture: "viewport",
		async render(root) {
			await mount(fixture(), root);
			await sleep(150);
			const bg = (sel: string) => {
				const el = document.querySelector(sel);
				return el ? getComputedStyle(el).backgroundColor : "missing";
			};
			reads = {
				chipPersistentBg: bg("#chip-persistent .gui-memory-chip"),
				chipIncognitoBg: bg("#chip-incognito .gui-memory-chip"),
				queuedBg: bg("#queued-chip"),
				accentBg: bg("#accent-probe"),
				warnBg: bg("#warn-probe"),
				instOnBg: bg("#inst-on .gui-instance-btn"),
				instOffBg: bg("#inst-off .gui-instance-btn"),
				approvalGlow: false,
			};
		},
		measure() {
			return {
				// Incognito wears exactly the warn step (not merely "different");
				// persistent stays on the plain tint.
				incognitoTinted: reads.chipIncognitoBg === reads.warnBg && reads.chipIncognitoBg !== reads.chipPersistentBg,
				// Queued chip left the accent wash for the warn step.
				queuedWarned: reads.queuedBg === reads.warnBg && reads.queuedBg !== reads.accentBg,
				// Offline pill tints danger; online does not.
				offlineTinted: reads.instOffBg !== reads.instOnBg,
				approvalGlow: reads.approvalGlow,
				reads,
			};
		},
		expect: {
			incognitoTinted: true,
			queuedWarned: true,
			offlineTinted: true,
		},
	},

	"hue-approval-glow": {
		capture: "viewport",
		async render(root) {
			await mount(approvalFixture(), root);
			await sleep(600);
			const approval = document.getElementById("approval");
			reads = {
				approvalGlow:
					approval !== null &&
					(approval.getAnimations().some(a => a.animationName.includes("glow")) ||
						getComputedStyle(approval).animationName.includes("glow")),
				approvalShadow: approval ? getComputedStyle(approval).boxShadow : "missing",
			};
		},
		measure() {
			return {
				approvalGlow: reads.approvalGlow,
				reads,
				elements: {
					approval: readElement(document.getElementById("approval")),
				},
			};
		},
		expect: {
			// Pending approval breathes the warm glow (animation running).
			approvalGlow: true,
			approval: { "box.w": { min: 300, max: 380 } },
		},
	},
} satisfies Record<string, GuiScenario>;
