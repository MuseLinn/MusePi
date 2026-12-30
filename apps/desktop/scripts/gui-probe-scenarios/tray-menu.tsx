/**
 * Tray menu visual contract: the redesigned hierarchy (approvals first,
 * recent Bots with faces and state words, at most four recent sessions,
 * one worst-credential bar per limit window, two-row icon footer) on
 * the solid ultrathick glass root that fills the whole window width.
 */
import { Menu, type TraySnapshot } from "../../src/tray-menu-main";
import { mount } from "../gui-probe-helpers";

const HOUR = 3_600_000;
const PHOTO_DATA_URL = `data:image/svg+xml;utf8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#38bdf8"/><stop offset="1" stop-color="#6366f1"/></linearGradient></defs><rect width="48" height="48" fill="url(#g)"/><circle cx="24" cy="19" r="8" fill="#ffffff" fill-opacity="0.92"/><path d="M10 42c2.5-8 8.5-12 14-12s11.5 4 14 12" fill="#ffffff" fill-opacity="0.92"/></svg>')}`;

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
			id: "xiaozi",
			name: "小紫 copy",
			title: "打招呼专员",
			state: "waiting",
			sessionId: "bs0",
			avatar: "pet/star",
			color: "#8b5cf6",
			mascotFaceColor: "white",
			material: "matte",
			updatedAt: new Date(Date.now() - 2 * 60_000).toISOString(),
		},
		{
			id: "b1",
			name: "砥柱",
			title: "插件架构",
			state: "working",
			sessionId: "bs1",
			avatar: "aora/blob",
			color: "#7c3aed",
			updatedAt: new Date(Date.now() - 6 * 60_000).toISOString(),
		},
		{
			id: "b2",
			name: "晴空",
			title: "照片头像",
			state: "unread",
			sessionId: "bs2",
			avatar: "photo",
			color: "#0ea5e9",
			photoSrc: PHOTO_DATA_URL,
			updatedAt: new Date(Date.now() - 18 * 60_000).toISOString(),
		},
		{
			id: "b3",
			name: "像素仔",
			title: "Pixel 伙伴",
			state: "idle",
			sessionId: "bs3",
			avatar: "pixel",
			color: "#f97316",
			updatedAt: new Date(Date.now() - 42 * 60_000).toISOString(),
		},
		{
			id: "b4",
			name: "听澜",
			title: "Orbs 默认",
			state: "idle",
			sessionId: "bs4",
			avatar: "orbs",
			color: "#22c55e",
			updatedAt: new Date(Date.now() - 3 * HOUR).toISOString(),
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
	const faces = Array.from(body.querySelectorAll<HTMLElement>(".gui-tray-menu__bot-face"));
	const faceBoxes = faces.map(f => {
		const child = f.querySelector<HTMLElement>(".gui-agent-avatar > *");
		const svg = f.querySelector<SVGElement>("svg");
		const img = f.querySelector<HTMLImageElement>("img");
		const canvas = f.querySelector<HTMLCanvasElement>("canvas");
		const rect = f.getBoundingClientRect();
		const target = svg ?? img ?? canvas ?? child;
		const tRect = target?.getBoundingClientRect();
		return {
			w: Math.round(rect.width),
			h: Math.round(rect.height),
			innerW: Math.round(tRect?.width ?? 0),
			innerH: Math.round(tRect?.height ?? 0),
			kind: svg ? "svg" : img ? "img" : canvas ? "canvas" : (child?.className ?? "none"),
		};
	});
	const petShell = body.querySelector<SVGElement>(".gui-pet-svg__shell");
	const petShellFill = petShell ? getComputedStyle(petShell).fill : null;
	const allFacesSized =
		faceBoxes.length === 5 && faceBoxes.every(b => b.w > 0 && b.h > 0 && b.innerW > 0 && b.innerH > 0);
	const petShellPainted =
		typeof petShellFill === "string" &&
		petShellFill !== "none" &&
		petShellFill !== "rgb(0, 0, 0)" &&
		petShellFill !== "rgba(0, 0, 0, 0)";
	return {
		root: {
			className: el.className,
			background: getComputedStyle(el).backgroundColor,
			width: el.getBoundingClientRect().width,
		},
		faceBoxes,
		allFacesSized,
		petShellFill,
		petShellPainted,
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
