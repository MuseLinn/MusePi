import { setLocale } from "@musepi/client-core";
import { ContextMenu } from "@musepi/client-ui-conversation/src/client/ContextMenu";
import { type GuiScenario, mount, sleep } from "../gui-probe-helpers";

const LONG_QUOTE =
	"。现改为同一时刻只保留一份活动页面：打开全屏时内联卡卸下，wrapper 以打开前测得的高度占位（飞入/飞回几何和转录布局都不变），关闭后内联卡按记忆的 frame 高度恢复。探针新增断言并实测：全屏期间存活 iframe 数 liveFrames = 1，关闭后内联卡以 385px 恢复。";

export default {
	"context-menu-long-quote": {
		capture: "viewport",
		async render(root) {
			setLocale("zh-CN");
			await mount(
				<div style={{ width: 680, height: 380, background: "var(--color-bg)", position: "relative" }}>
					<ContextMenu
						open
						x={120}
						y={60}
						quotePreview={LONG_QUOTE}
						footerHint="Shift+右键：原生菜单"
						onClose={() => {}}
						items={[
							{ label: "复制", icon: "file-copy", onSelect: () => {} },
							{ label: "引用到输入框", icon: "file-text", onSelect: () => {} },
							{ divider: true, label: "旁路追问选区", icon: "sparkling", hint: "/btw", onSelect: () => {} },
							{ label: "基于选区规划", icon: "git-branch", hint: "/plan", onSelect: () => {} },
							{ label: "沉淀为记忆", icon: "star-fill", onSelect: () => {} },
							{
								divider: true,
								label: "压缩上下文",
								icon: "collapse-vertical",
								hint: "/compact",
								onSelect: () => {},
							},
							{ label: "引导设定目标", icon: "star", hint: "/guided-goal", onSelect: () => {} },
						]}
					/>
				</div>,
				root,
			);
			await sleep(220);
		},
		async measure() {
			const menu = document.body.querySelector<HTMLElement>(".gui-context-menu");
			const quote = document.body.querySelector<HTMLElement>(".gui-context-quote");
			const menuW = Math.round(menu?.getBoundingClientRect().width ?? 0);
			const quoteOverflow = quote ? quote.scrollWidth > quote.clientWidth : false;
			return {
				menuW,
				capped: menuW > 180 && menuW <= 304,
				quoteTruncated: quoteOverflow,
			};
		},
	},
} satisfies Record<string, GuiScenario>;
