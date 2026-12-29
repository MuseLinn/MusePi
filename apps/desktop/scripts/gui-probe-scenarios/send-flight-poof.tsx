import {
	cancelActiveSendFlights,
	captureSendFlight,
	playSendFlight,
} from "@musepi/client-core/src/lib/send-flight";
import { type ReactNode, useEffect, useRef } from "react";
import { type GuiScenario, mount, sleep } from "../gui-probe-helpers";

function SendFlightPoofStage(): ReactNode {
	const composerRef = useRef<HTMLDivElement | null>(null);
	const rowRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		const composer = composerRef.current;
		const row = rowRef.current;
		if (!composer || !row) return;
		cancelActiveSendFlights();
		captureSendFlight(composer, "流体弹簧 + 随机白烟噗实机校验", { scopeKey: "probe-flight" });
		playSendFlight(row, {
			scopeKey: "probe-flight",
			curveId: "fluid",
			effectId: "poof-dense",
			playbackRate: 0.25,
		});
		return () => cancelActiveSendFlights();
	}, []);

	return (
		<div className="send-flight-probe" style={{ display: "flex", width: 920, height: 380, position: "relative" }}>
			{/* Simulated 260px sidebar to expose any containing-block offset bug */}
			<aside style={{ width: 260, flexShrink: 0, borderRight: "1px solid var(--border)", padding: 16 }}>
				<div style={{ fontSize: 12, opacity: 0.7 }}>Sidebar 260px</div>
			</aside>
			<div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
				<header style={{ height: 48, flexShrink: 0, borderBottom: "1px solid var(--border)", padding: "12px 16px" }}>
					<span style={{ fontSize: 12, opacity: 0.7 }}>Header 48px</span>
				</header>
				<div className="gui-scenes" style={{ position: "relative", flex: 1, minHeight: 0 }}>
					<div
						className="gui-scene gui-scene-chat"
						style={{
							position: "absolute",
							inset: 0,
							overflow: "clip",
							contain: "layout style",
							display: "flex",
							flexDirection: "column",
						}}
					>
						<div
							className="gui-chat-column"
							style={{
								position: "relative",
								zIndex: 0,
								display: "flex",
								flex: 1,
								minHeight: 0,
								flexDirection: "column",
							}}
						>
							<div
								className="gui-transcript"
								data-top-scroll="true"
								style={{
									flex: 1,
									minHeight: 0,
									overflowY: "auto",
									WebkitMaskImage: "linear-gradient(to bottom, transparent 0, #000 36px)",
									maskImage: "linear-gradient(to bottom, transparent 0, #000 36px)",
								}}
							>
								<div className="tr-root" style={{ padding: "24px 20px", display: "flex", flexDirection: "column", gap: 16 }}>
									<div className="tr-vrow" data-entry-key="prev-1">
										<div className="tr-row tr-row--assistant">
											<div className="tr-gutter" />
											<div className="tr-body">
												<div className="tr-md">上一条消息，应随高度弹簧上滑让位。</div>
											</div>
										</div>
									</div>
									<div className="tr-vrow" data-entry-key="user-1">
										<div ref={rowRef} className="tr-row tr-row--user">
											<div className="tr-body">
												<div className="tr-md">流体弹簧 + 随机白烟噗实机校验</div>
											</div>
										</div>
									</div>
								</div>
							</div>
							<div style={{ padding: "0 20px 18px" }}>
								<div ref={composerRef} className="gui-composer-shell" style={{ padding: "10px 14px" }}>
									<div className="musepi-composer-editor">输入预览</div>
								</div>
							</div>
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}

const scenarios = {
	"send-flight-poof": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(<SendFlightPoofStage />, root);
			// At 0.25x playbackRate, fluid landingMs (~320ms) fires around ~1280ms; capture mid-poof.
			await sleep(1750);
		},
		async measure(body: ParentNode) {
			const restBubble = body.querySelector<HTMLElement>(".tr-row--user .tr-md:not(.tr-send-flight-ghost)");
			const clone = body.querySelector<HTMLElement>(".tr-send-flight-ghost--text");
			const poofLayer = body.querySelector<HTMLElement>(".mp-fx-layer");
			const lobes = body.querySelectorAll(".mp-poof-lobe").length;
			const specks = body.querySelectorAll(".mp-poof-speck").length;
			const restRect = restBubble?.getBoundingClientRect() ?? null;
			const cloneRect = clone?.getBoundingClientRect() ?? null;
			const restCs = restBubble ? getComputedStyle(restBubble) : null;
			const cloneCs = clone ? getComputedStyle(clone) : null;
			return {
				elements: {
					result: {
						hasRestBubble: Boolean(restBubble),
						hasClone: Boolean(clone),
						cloneParentIsBody: clone?.parentElement === document.body,
						restLeft: restRect ? Math.round(restRect.left) : null,
						cloneLeft: cloneRect ? Math.round(cloneRect.left) : null,
						leftDeltaPx: restRect && cloneRect ? Math.round(Math.abs(cloneRect.left - restRect.left)) : null,
						restTop: restRect ? Math.round(restRect.top) : null,
						cloneTop: cloneRect ? Math.round(cloneRect.top) : null,
						cloneZIndex: cloneCs?.zIndex ?? null,
						poofZIndex: poofLayer ? getComputedStyle(poofLayer).zIndex : null,
						bgMatch: Boolean(restCs && cloneCs && restCs.backgroundColor === cloneCs.backgroundColor),
						borderWidthMatch: Boolean(restCs && cloneCs && restCs.borderTopWidth === cloneCs.borderTopWidth),
						brRadiusMatch: Boolean(
							restCs && cloneCs && restCs.borderBottomRightRadius === cloneCs.borderBottomRightRadius,
						),
						restBorderBottomRightRadius: restCs?.borderBottomRightRadius ?? null,
						cloneBorderBottomRightRadius: cloneCs?.borderBottomRightRadius ?? null,
						lobes,
						specks,
						hasPoofCluster: body.querySelector(".mp-poof-cluster") !== null,
					},
				},
			};
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
