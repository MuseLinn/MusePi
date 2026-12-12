/**
 * Tray menu visual contract: the redesigned hierarchy (approvals first,
 * recent Bots with faces and state words, at most four recent sessions,
 * one worst-credential bar per limit window, two-row icon footer) on
 * the solid ultrathick glass root that fills the whole window width.
 */
import { Menu, type TraySnapshot } from "../../src/tray-menu-main";
import { mount } from "../gui-probe-helpers";

const HOUR = 3_600_000;

const SNAPSHOT: TraySnapshot = {
	activeCount: 2,
	approvals: [
		{
			id: "a1",
			sessionId: "s1",
			tool: "bash",
			prompt: "rm -rf /tmp/build-cache && npm run build",
		},
	],
	bots: [
		{
			id: "b1",
			name: "砥柱",
			title: "插件架构",
			state: "waiting",
			sessionId: "bs1",
			avatar: "aora/blob",
			color: "#7c3aed",
			updatedAt: new Date(Date.now() - 2 * 60_000).toISOString(),
		},
		{
			id: "b2",
			name: "陆见",
			title: "参考研究与逆向",
			state: "working",
			sessionId: "bs2",
			avatar: "punk",
			color: "#f97316",
			updatedAt: new Date(Date.now() - 9 * 60_000).toISOString(),
		},
		{
			id: "b3",
			name: "鲸娘主人人",
			title: "Chief of Staff",
			state: "unread",
			sessionId: "bs3",
			color: "#0ea5e9",
			updatedAt: new Date(Date.now() - 42 * 60_000).toISOString(),
		},
		{
			id: "b4",
			name: "听澜",
			title: "移动端",
			state: "idle",
			sessionId: "bs4",
			color: "#ef4444",
			updatedAt: new Date(Date.now() - 3 * HOUR).toISOString(),
		},
		{
			id: "b5",
			name: "观澜",
			title: "Android 端",
			state: "idle",
			sessionId: "bs5",
			color: "#22c55e",
			updatedAt: new Date(Date.now() - 26 * HOUR).toISOString(),
		},
	],
	sessions: [
		{ id: "s1", title: "修复设置面板本地化显示与迁移", timestamp: new Date(Date.now() - 31 * 60_000).toISOString() },
		{
			id: "s2",
			title: "Three.js 实现 3d 动态骑自行车",
			timestamp: new Date(Date.now() - 3 * HOUR).toISOString(),
			paused: true,
		},
		{ id: "s3", title: "TUI 与客户端工作区目录对齐", timestamp: new Date(Date.now() - 5 * HOUR).toISOString() },
		{
			id: "s4",
			title: "工具调用汇总展开后消失问题对比排查",
			timestamp: new Date(Date.now() - 26 * HOUR).toISOString(),
		},
		{ id: "s5", title: "第五条不会出现（上限四条）", timestamp: new Date(Date.now() - 30 * HOUR).toISOString() },
	],
	usage: {
		totalTokens: 1_240_000,
		totalCost: 3.4182,
		accounts: [
			{
				provider: "opencode-go",
				plan: "OpenCode Go",
				windows: [
					{
						label: "5 HOUR LIMIT",
						windowLabel: "5 HOUR",
						accounts: [{ label: "account 1", used: 0, fraction: 0, resetsIn: 5 * HOUR }],
					},
					{
						label: "WEEKLY LIMIT",
						windowLabel: "WEEKLY",
						accounts: [
							{ label: "account 1", used: 41, fraction: 0.41, resetsIn: 58 * HOUR },
							{ label: "account 2", used: 12, fraction: 0.12, resetsIn: 61 * HOUR },
						],
					},
					{
						label: "MONTHLY LIMIT",
						windowLabel: "MONTHLY",
						accounts: [{ label: "account 1", used: 20, fraction: 0.2, resetsIn: 687 * HOUR }],
					},
				],
			},
		],
	},
};

async function renderTray(root: HTMLElement): Promise<void> {
	await mount(
		<div style={{ width: 316, height: 440 }}>
			<Menu snap={SNAPSHOT} />
		</div>,
		root,
	);
	await new Promise(resolve => setTimeout(resolve, 250));
}

function measureRoot(body: ParentNode): Record<string, unknown> {
	const el = body.querySelector<HTMLElement>(".gui-tray-menu");
	if (!el) return { root: null };
	return {
		root: {
			className: el.className,
			background: getComputedStyle(el).backgroundColor,
			width: el.getBoundingClientRect().width,
		},
	};
}

export default {
	"tray-menu": {
		capture: ".gui-tray-menu",
		async render(root: HTMLElement) {
			await renderTray(root);
		},
		async measure(body: ParentNode) {
			return measureRoot(body);
		},
	},
};
