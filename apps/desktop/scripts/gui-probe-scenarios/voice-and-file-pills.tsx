import { Markdown } from "@musepi/client-core/src/components/transcript/Markdown";
import {
	VoiceCallEventDivider,
	VoiceCallSummaryCard,
} from "@musepi/client-core/src/components/transcript/VoiceCallCard";
import { SendOrStopButton } from "@musepi/client-ui-composer/src/composer/action-buttons";
import { VoiceCallPanel } from "@musepi/client-ui-composer/src/composer/VoiceCallPanel";
import type { VoiceCallStateSnapshot } from "@musepi/pi-wire";
import { mount } from "../gui-probe-helpers";

const SAMPLE_MD = [
	"### 文件图标与行内代码规范",
	"",
	"- 显式可跳转链接：[file-badge.ts](file:///D:/repo/src/file-badge.ts)、[run.mjs](file:///D:/repo/scripts/run.mjs)、[transcript.css](file:///D:/repo/src/transcript.css)、[README.md](file:///D:/repo/README.md)",
	"- 常见图形图标：src/App.tsx、scripts/build.py、crates/core/lib.rs、cmd/main.go、web/index.html、package.json",
	"- 仅冷门后缀缩写兜底：variant/board.kicad_pcb、env/flake.nix",
	"- 普通反引号行内代码保持原样：`markdown-chips.test.tsx`、`fill_zones.py`、`plain.ts`",
].join("\n");

const LIVE_CALL: VoiceCallStateSnapshot = {
	callId: "call-probe-1",
	sessionId: "sess-probe",
	mode: "realtime",
	surface: "workbench",
	title: "MusePi",
	phase: "working",
	muted: false,
	speakerMuted: false,
	startedAt: new Date(2026, 11, 24, 19, 8).getTime(),
	inputLevel: 0.42,
	outputLevel: 0.68,
	lines: [
		{
			id: "u1",
			role: "user",
			text: "帮我把 TS、JS、CSS 和 MD 的实心底框去掉，另外普通行内代码不要渲染成胶囊。",
			timestamp: 1,
			final: true,
		},
		{
			id: "a1",
			role: "assistant",
			text: "收到，已经换成无底框字母和线性符号，并统一了所有可跳转文件胶囊的细描边；现在正在跑类型检查和视觉验证。",
			timestamp: 2,
			final: true,
		},
	],
	activeDelegationText: "后台正在执行类型检查与 gui-probe…",
};

function ProbeScene() {
	return (
		<div
			className="voice-file-probe"
			style={{
				display: "flex",
				flexDirection: "column",
				gap: 16,
				padding: 18,
				background: "var(--bg)",
				color: "var(--fg)",
				borderRadius: "var(--radius-xl)",
			}}
		>
			<div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
				<div style={{ fontSize: 12, opacity: 0.65 }}>1. Transcript 图标重量 / 统一描边 / 普通行内代码</div>
				<div className="tr-md">
					<Markdown text={SAMPLE_MD} repair="off" />
				</div>
			</div>

			<div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
				<div style={{ fontSize: 12, opacity: 0.65 }}>2. 通话开始/结束分割线与语音转写摘要卡</div>
				<VoiceCallEventDivider
					details={{
						callId: "c-prev",
						event: "started",
						timestamp: new Date(2026, 11, 24, 19, 8).getTime(),
						mode: "realtime",
						surface: "workbench",
					}}
				/>
				<VoiceCallSummaryCard
					details={{
						callId: "c-prev",
						startedAt: new Date(2026, 11, 24, 19, 8).getTime(),
						endedAt: new Date(2026, 11, 24, 19, 17).getTime(),
						durationSeconds: 541,
						mode: "realtime",
						surface: "workbench",
						title: "统一文件类型胶囊图标并接入双层语音通话",
						bullets: [
							"TS/JS/CSS/MD 改为无底框字形与线性符号，统一可跳转胶囊 0.5px 描边",
							"普通反引号行内代码恢复为标准 Markdown 渲染",
							"新增悬浮实时语音字幕浮层与可展开的语音转写摘要卡",
						],
						transcript: [
							{ id: "u1", role: "user", text: "统一一下胶囊样式并参考双层语音架构", timestamp: 1, final: true },
							{ id: "a1", role: "assistant", text: "已完成并提交验证。", timestamp: 2, final: true },
						],
					}}
				/>
				<VoiceCallEventDivider
					details={{
						callId: "c-prev",
						event: "ended",
						timestamp: new Date(2026, 11, 24, 19, 17).getTime(),
						durationSeconds: 541,
						mode: "realtime",
						surface: "workbench",
					}}
				/>
			</div>

			<div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
				<div style={{ fontSize: 12, opacity: 0.65 }}>3. 实时语音浮层（展开 + 折叠）</div>
				<VoiceCallPanel
					call={LIVE_CALL}
					collapsed={false}
					onToggleCollapse={() => {}}
					onToggleMute={() => {}}
					onToggleSpeakerMute={() => {}}
					onOpenSettings={() => {}}
					onEnd={() => {}}
				/>
				<VoiceCallPanel
					call={{
						...LIVE_CALL,
						callId: "call-probe-2",
						surface: "bot",
						title: "小紫",
						phase: "listening",
						mode: "turn",
					}}
					collapsed={true}
					onToggleCollapse={() => {}}
					onToggleMute={() => {}}
					onToggleSpeakerMute={() => {}}
					onEnd={() => {}}
				/>
			</div>

			<div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
				<div style={{ fontSize: 12, opacity: 0.65 }}>
					4. 输入框主按钮三态复用（空草稿语音 / 有草稿发送 / 工作中停止）
				</div>
				<div style={{ display: "flex", alignItems: "center", gap: 18 }}>
					<div style={{ display: "flex", alignItems: "center", gap: 8 }}>
						<span style={{ fontSize: 12, opacity: 0.7 }}>空草稿</span>
						<SendOrStopButton
							canSend={false}
							busy={false}
							working={false}
							hasContent={false}
							onToggleVoiceMode={() => {}}
							onPress={() => {}}
							onStop={() => {}}
						/>
					</div>
					<div style={{ display: "flex", alignItems: "center", gap: 8 }}>
						<span style={{ fontSize: 12, opacity: 0.7 }}>有内容</span>
						<SendOrStopButton
							canSend={true}
							busy={false}
							working={false}
							hasContent={true}
							onToggleVoiceMode={() => {}}
							onPress={() => {}}
							onStop={() => {}}
						/>
					</div>
					<div style={{ display: "flex", alignItems: "center", gap: 8 }}>
						<span style={{ fontSize: 12, opacity: 0.7 }}>工作中</span>
						<SendOrStopButton
							canSend={false}
							busy={false}
							working={true}
							hasContent={false}
							onToggleVoiceMode={() => {}}
							onPress={() => {}}
							onStop={() => {}}
						/>
					</div>
				</div>
			</div>
		</div>
	);
}

export default {
	"voice-and-file-pills": {
		capture: ".voice-file-probe",
		async render(root: HTMLElement) {
			await mount(<ProbeScene />, root);
		},
		async measure(body: HTMLElement) {
			const tsBorder = body.querySelector(".tr-path[data-file-kind='ts']")
				? getComputedStyle(body.querySelector(".tr-path[data-file-kind='ts']")!).borderTopWidth
				: "";
			const tsxBorder = body.querySelector("button[data-open-path='src/App.tsx']")
				? getComputedStyle(body.querySelector("button[data-open-path='src/App.tsx']")!).borderTopWidth
				: "";
			return {
				elements: {},
				plainInlineCodeCount: body.querySelectorAll(".tr-md code").length,
				iconPillCount: body.querySelectorAll("[data-file-icon]").length,
				glyphFallbackCount: body.querySelectorAll("[data-file-glyph]").length,
				tsBorder,
				tsxBorder,
				bordersMatch: tsBorder !== "" && tsBorder === tsxBorder,
				hasVoiceSlot: Boolean(body.querySelector("button.gui-composer-send--voice")),
				hasLivePanel: Boolean(body.querySelector(".gui-vcall-panel")),
				hasSummaryCard: Boolean(body.querySelector(".tr-vcall-card")),
				noHorizontalOverflow: body.scrollWidth <= window.innerWidth + 1,
			};
		},
		expect: {},
	},
};
