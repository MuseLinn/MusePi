import { captureSendFlight } from "@musepi/client-core/src/lib/send-flight";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import { ChatView } from "@musepi/client-ui-conversation/src/client/ChatView";
import { type CSSProperties, useState } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const rpc = {
	request: async (method: string) => {
		if (method.startsWith("models.list")) return [];
		if (method === "git.branches") return { error: "not a repository" };
		return {};
	},
	addEventListener: () => () => {},
} as never;

interface Sample {
	t: number;
	shellRect: { x: number; y: number; w: number; h: number; r: string } | null;
	wrapTransform: string;
	flightRect: { x: number; y: number; w: number; h: number } | null;
	hasPoof: boolean;
	hasWorkingRow: boolean;
	hasExitLayer: boolean;
	sceneMorphAttr: string | null;
	composerMorphingAttr: string | null;
}

function readSample(t: number): Sample {
	const shell = document.querySelector<HTMLElement>(".gui-composer-morph-shell");
	const wrap = document.querySelector<HTMLElement>(".gui-composer-wrap");
	const flight = document.querySelector<HTMLElement>(".tr-send-flight-ghost--text");
	const scenes = document.querySelector<HTMLElement>(".gui-scenes");
	const sr = shell?.getBoundingClientRect();
	const fr = flight?.getBoundingClientRect();
	return {
		t,
		shellRect: sr
			? {
					x: Math.round(sr.left),
					y: Math.round(sr.top),
					w: Math.round(sr.width),
					h: Math.round(sr.height),
					r: getComputedStyle(shell!).borderTopLeftRadius,
				}
			: null,
		wrapTransform: wrap ? getComputedStyle(wrap).transform : "none",
		flightRect: fr
			? { x: Math.round(fr.left), y: Math.round(fr.top), w: Math.round(fr.width), h: Math.round(fr.height) }
			: null,
		hasPoof: Boolean(document.querySelector(".mp-poof-cluster")),
		hasWorkingRow: Boolean(document.querySelector(".tr-ghost-working")),
		hasExitLayer: Boolean(document.querySelector(".gui-welcome-exit-layer")),
		sceneMorphAttr: scenes?.dataset.sceneMorph ?? null,
		composerMorphingAttr: wrap?.dataset.composerMorphing ?? null,
	};
}

let setOuterStore: ((next: GuiSessionStore | null) => void) | null = null;

function MorphHarness() {
	const [store, setStore] = useState<GuiSessionStore | null>(null);
	setOuterStore = setStore;

	return (
		<div style={{ width: 1200, height: 800, position: "relative", overflow: "hidden" } as CSSProperties}>
			<ChatView
				store={store}
				rpc={rpc}
				onSend={() => {}}
				onStop={() => {}}
				onDecideApproval={() => {}}
				busy={false}
				project="C:/workspace"
				onProject={() => {}}
				onSubmitNewSession={text => {
					const pending = new GuiSessionStore(
						"pending:probe-1",
						{
							entries: [],
							cursor: 0,
							state: {
								isStreaming: true,
								queuedMessageCount: 0,
								cwd: "C:/workspace",
								participants: [],
							},
						},
						"C:/workspace",
						{},
					);
					pending.optimisticEcho(text, undefined, undefined, null, "msg:probe:1");
					setStore(pending);
				}}
				rightPanelOpen={false}
				terminalOpen={false}
				focusMode={false}
				onToggleFocus={() => {}}
				sessionInfoOpen={false}
				onToggleSessionInfo={() => {}}
				renderComposer={props => {
					const isHero = "mode" in props && props.mode === "hero";
					return isHero ? (
						<div className="gui-welcome-inner flex h-full w-full flex-col items-center justify-center">
							<div className="gui-brand mb-3 text-[22px] font-bold">MusePi</div>
							<p className="gui-welcome-greet mb-4 text-[14px]">你好，想先做点什么？</p>
							<form
								className="gui-welcome-form w-full max-w-[680px]"
								onSubmit={e => {
									e.preventDefault();
									captureSendFlight(e.currentTarget, "你好，看看这个一镜到底过渡", { scopeKey: null });
									props.onSubmit("你好，看看这个一镜到底过渡", {});
								}}
							>
								<div className="gui-composer-shell" style={{ width: "100%", borderRadius: 22 }}>
									<div
										className="gui-composer-frame"
										style={{
											width: "100%",
											height: 124,
											borderRadius: 22,
											padding: "14px 16px",
											background: "rgba(255,255,255,0.94)",
											border: "1px solid rgba(0,0,0,0.14)",
											boxShadow: "0 10px 30px rgba(0,0,0,0.08)",
										}}
									>
										<textarea
											className="musepi-composer-editor w-full resize-none bg-transparent"
											defaultValue="你好，看看这个一镜到底过渡"
											style={{ height: 48 }}
										/>
										<div className="mt-2 flex justify-end">
											<button type="submit" className="gui-send-btn">
												发送
											</button>
										</div>
									</div>
								</div>
							</form>
							<p className="gui-tip mt-4 text-[13px]">Enter 发送</p>
						</div>
					) : (
						<div
							className="gui-composer-shell gui-composer-shell--pill mx-auto w-full max-w-[740px]"
							style={{ borderRadius: 999 }}
						>
							<div
								className="gui-composer-frame gui-composer-frame--pill flex items-center gap-2"
								style={{
									width: "100%",
									height: 48,
									borderRadius: 999,
									padding: "0 14px",
									background: "rgba(255,255,255,0.94)",
									border: "1px solid rgba(0,0,0,0.14)",
									boxShadow: "0 8px 24px rgba(0,0,0,0.08)",
								}}
							>
								<textarea
									className="musepi-composer-editor flex-1 resize-none bg-transparent"
									rows={1}
									style={{ height: 24 }}
								/>
							</div>
						</div>
					);
				}}
			/>
		</div>
	);
}

const sampled: { forward: Sample[]; reverse: Sample[] } = { forward: [], reverse: [] };

const scenarios = {
	"welcome-session-morph": {
		width: 1200,
		height: 800,
		async render(root) {
			sampled.forward = [];
			sampled.reverse = [];

			await mount(<MorphHarness />, root);
			await sleep(100);
			root.querySelector<HTMLButtonElement>("button.gui-send-btn")?.click();
			await sleep(40);
			sampled.forward.push(readSample(40));
			await sleep(100);
			sampled.forward.push(readSample(140));
			await sleep(110);
			sampled.forward.push(readSample(250));
			await sleep(140);
			sampled.forward.push(readSample(390));
			await sleep(210);
			sampled.forward.push(readSample(600));

			setOuterStore?.(null);
			await sleep(40);
			sampled.reverse.push(readSample(40));
			await sleep(120);
			sampled.reverse.push(readSample(160));
			await sleep(340);
			sampled.reverse.push(readSample(500));
		},
		measure() {
			const fwd0 = sampled.forward[0];
			const fwdMid = sampled.forward[1];
			const fwdEnd = sampled.forward[4];
			const rev0 = sampled.reverse[0];
			const revMid = sampled.reverse[1];
			const revEnd = sampled.reverse[2];
			const fwdRadiusMid = Number.parseFloat(fwdMid?.shellRect?.r ?? "0");
			return {
				samples: sampled,
				forwardStartedMorph: Boolean(
					fwd0?.shellRect && fwd0.sceneMorphAttr === "1" && fwd0.composerMorphingAttr === "1",
				),
				forwardMidInterpolated: Boolean(fwdMid?.shellRect && fwdMid.shellRect.h > 48 && fwdMid.shellRect.h < 124),
				forwardRadiusSmooth: fwdRadiusMid >= 21.5 && fwdRadiusMid <= 24.5,
				forwardFlightVisible: Boolean(fwd0?.flightRect || fwdMid?.flightRect),
				forwardWorkingGatedOnLaunch: fwd0 ? fwd0.hasWorkingRow === false : false,
				forwardSettledClean: Boolean(fwdEnd && !fwdEnd.shellRect && !fwdEnd.hasExitLayer && !fwdEnd.sceneMorphAttr),
				reverseStartedMorph: Boolean(rev0?.shellRect && rev0.sceneMorphAttr === "1"),
				reverseMidInterpolated: Boolean(revMid?.shellRect && revMid.shellRect.h > 48 && revMid.shellRect.h < 124),
				reverseSettledClean: Boolean(revEnd && !revEnd.shellRect && !revEnd.sceneMorphAttr),
			};
		},
		expect: {
			forwardStartedMorph: true,
			forwardMidInterpolated: true,
			forwardRadiusSmooth: true,
			forwardFlightVisible: true,
			forwardWorkingGatedOnLaunch: true,
			forwardSettledClean: true,
			reverseStartedMorph: true,
			reverseMidInterpolated: true,
			reverseSettledClean: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
