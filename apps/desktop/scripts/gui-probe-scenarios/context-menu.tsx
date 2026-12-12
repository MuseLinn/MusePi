/**
 * Session right-click menu visual contract: the shared floating-menu shell
 * wears the liquid-glass material (regular step), so context menus match
 * every other popup instead of the old flat wash.
 */
import { ContextMenu } from "@musepi/client-ui-conversation/src/client/ContextMenu";
import { mount } from "../gui-probe-helpers";

export default {
	"context-menu": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(
				<div style={{ width: 720, height: 480, padding: 40 }}>
					<ContextMenu
						open
						x={180}
						y={140}
						onClose={() => {}}
						items={[
							{ label: "置顶任务", icon: "pushpin" },
							{ label: "设置 Emoji", icon: "emotion-happy" },
							{ divider: true },
							{ label: "重命名", icon: "edit-2", hint: "F2" },
							{ label: "归档", icon: "archive" },
							{ label: "删除会话", icon: "delete-bin", danger: true },
						]}
					/>
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 350));
		},
	},
};
