import { cancelActiveSendFlights, captureSendFlight, playSendFlight } from "@musepi/client-core/src/lib/send-flight";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { type GuiScenario, mount, sleep } from "../gui-probe-helpers";

function SendFlightPoofStage(): ReactNode {
	const composerRef = useRef<HTMLDivElement | null>(null);
	const scrollerRef = useRef<HTMLDivElement | null>(null);
	const rowRef = useRef<HTMLDivElement | null>(null);
	const [showTail, setShowTail] = useState(false);

	useEffect(() => {
		const composer = composerRef.current;
		const row = rowRef.current;
		if (!composer || !row) return;
		cancelActiveSendFlights();
		captureSendFlight(composer, "你好", { scopeKey: "probe-flight" });
		playSendFlight(row, {
			scopeKey: "probe-flight",
			curveId: "fluid",
			effectId: "poof-dense",
			playbackRate: 0.25,
		});
		const tailTimer = window.setTimeout(() => {
			setShowTail(true);
		}, 140);
		return () => {
			window.clearTimeout(tailTimer);
			cancelActiveSendFlights();
		};
	}, []);

	useEffect(() => {
		if (!showTail) return;
		const scroller = scrollerRef.current;
		if (scroller) scroller.scrollTop = scroller.scrollHeight;
	}, [showTail]);

	return (
		<div className="send-flight-probe" style={{ display: "flex", width: 920, height: 380, position: "relative" }}>
			{/* Simulated 260px sidebar to expose any containing-block offset bug */}
			<aside style={{ width: 260, flexShrink: 0, borderRight: "1px solid var(--border)", padding: 16 }}>
				<div style={{ fontSize: 12, opacity: 0.7 }}>Sidebar 260px</div>
			</aside>
			<div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
				<header
					style={{ height: 48, flexShrink: 0, borderBottom: "1px solid var(--border)", padding: "12px 16px" }}
				>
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
								ref={scrollerRef}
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
								<div
									className="tr-root"
									style={{
										minHeight: "100%",
										padding: "24px 20px 16px",
										display: "flex",
										flexDirection: "column",
										justifyContent: "flex-end",
										gap: 16,
									}}
								>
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
												<div className="tr-md">你好</div>
											</div>
										</div>
									</div>
									{showTail ? (
										<div className="tr-vrow" data-entry-key="tail-working">
											<div className="tr-row tr-row--assistant">
												<div className="tr-gutter" />
												<div className="tr-body">
													<div
														className="tr-ghost-working"
														style={{ fontSize: 13, opacity: 0.78, padding: "8px 0" }}
													>
														正在仔细思考 · 0:00
													</div>
												</div>
											</div>
										</div>
									) : null}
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
			// Tail mounts at 140ms; at 0.25x playbackRate, fluid landingMs (~356ms) fires around ~1424ms.
			await sleep(1750);
		},
		async measure(body: ParentNode) {
			const restBubbles = Array.from(
				body.querySelectorAll<HTMLElement>(".tr-row--user .tr-md:not(.tr-send-flight-ghost)"),
			);
			const visibleRestBubbles = restBubbles.filter(
				el => Number.parseFloat(getComputedStyle(el).opacity || "1") > 0.05,
			).length;
			const restBubble = restBubbles[0] ?? null;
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
						visibleRestBubbles,
						hasClone: Boolean(clone),
						cloneParentIsBody: clone?.parentElement === document.body,
						hasTailRow: Boolean(body.querySelector(".tr-ghost-working")),
						restLeft: restRect ? Math.round(restRect.left) : null,
						cloneLeft: cloneRect ? Math.round(cloneRect.left) : null,
						leftDeltaPx: restRect && cloneRect ? Math.round(Math.abs(cloneRect.left - restRect.left)) : null,
						restTop: restRect ? Math.round(restRect.top) : null,
						cloneTop: cloneRect ? Math.round(cloneRect.top) : null,
						topDeltaPx: restRect && cloneRect ? Math.round(Math.abs(cloneRect.top - restRect.top)) : null,
						cloneZIndex: cloneCs?.zIndex ?? null,
						poofZIndex: poofLayer ? getComputedStyle(poofLayer).zIndex : null,
						bgMatch: Boolean(restCs && cloneCs && restCs.backgroundColor === cloneCs.backgroundColor),
						borderWidthMatch: Boolean(restCs && cloneCs && restCs.borderTopWidth === cloneCs.borderTopWidth),
						brRadiusMatch: Boolean(
							restCs && cloneCs && restCs.borderBottomRightRadius === cloneCs.borderBottomRightRadius,
						),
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
