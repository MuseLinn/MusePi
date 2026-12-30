/**
 * Library page probe (W476): the left-rail 资料库 destination against a
 * stateful in-memory `library.*` RPC stub + an optional fake desktop
 * `window.electronAPI.appInstall` bridge.
 *
 * Runs at desktop (~1180×760) and narrow (~860×720) widths; both layouts
 * share the same scenarios. Every frame asserts the facts it exists to prove
 * (selection, pin, save, menu, file renderers, states, layout containment)
 * instead of only existing as a picture.
 */
import type {
	LibraryApp,
	LibraryItem,
	LibraryListResult,
	LibraryReadFileResult,
	LibraryReadResult,
} from "@musepi/library";
import { LIBRARY_CATEGORIES } from "@musepi/library";
import { ArtifactsPage } from "../../src/plugins/panel-artifacts/page";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep, typeInto } from "../gui-probe-helpers";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const APP1 = "la_aaaaaaaaaaaaaaaa";
const APP2 = "la_bbbbbbbbbbbbbbbb";
const APP_NEW = "la_cccccccccccccccc";
const CWD_BOT = "/repo/bots/hagen";

type Renderer = "html" | "markdown" | "react-component" | "deck-html";
type ArtifactKind = "page" | "component" | "poster" | "deck";
interface Doc {
	content: string;
	renderer: Renderer;
	artifactKind: ArtifactKind;
}
interface AppRecord {
	app: LibraryApp;
	docs: Map<number, Doc>;
}

function appHtml(version: number): string {
	const stats =
		version >= 3
			? [
					["128", "新增会话"],
					["4.8k", "活跃任务"],
					["99.2%", "运行成功"],
				]
			: version === 2
				? [
						["96", "新增会话"],
						["3.2k", "活跃任务"],
						["98.6%", "运行成功"],
					]
				: [
						["12", "新增会话"],
						["800", "活跃任务"],
						["95%", "运行成功"],
					];
	const sub =
		version >= 3
			? "今天的三个关键数字，30 秒读完。"
			: version === 2
				? "昨日回顾与今日重点。"
				: "第一版：每天一页简报。";
	return `<!doctype html><html><head><meta charset="utf-8"><style>
:root { color-scheme: light; }
* { box-sizing: border-box; }
body { margin:0; min-height:100vh; padding:30px; background:#f6f1e7; color:#1d1a15; font-family:-apple-system,"Segoe UI","Microsoft YaHei",sans-serif; }
.wrap { max-width:740px; margin:0 auto; }
.badge { display:inline-block; padding:4px 10px; border-radius:999px; background:#d9a441; color:#2b1e05; font-size:12px; font-weight:700; letter-spacing:.04em; }
h1 { margin:14px 0 6px; font-size:34px; letter-spacing:-.02em; }
p.sub { margin:0 0 22px; color:#6b6257; font-size:14px; }
.grid { display:grid; grid-template-columns:repeat(3,1fr); gap:12px; }
.card { padding:16px; border-radius:16px; background:#fff; border:1px solid #eadfcd; }
.card b { display:block; font-size:26px; margin-bottom:4px; }
.card span { font-size:12px; color:#776d60; }
.foot { margin-top:20px; font-size:12px; color:#8b8173; }
</style></head><body><div class="wrap">
<span class="badge">MORNING BRIEF · v${version}</span>
<h1>晨间简报</h1>
<p class="sub">${sub}</p>
<div class="grid">
<div class="card"><b>${stats[0]![0]}</b><span>${stats[0]![1]}</span></div>
<div class="card"><b>${stats[1]![0]}</b><span>${stats[1]![1]}</span></div>
<div class="card"><b>${stats[2]![0]}</b><span>${stats[2]![1]}</span></div>
</div>
<div class="foot">MusePi · 每天 08:00 自动生成</div>
</div></body></html>`;
}

const POSTER_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
:root { color-scheme: light; }
* { box-sizing:border-box; }
body { margin:0; min-height:100vh; display:grid; place-items:center; background:#120e09; color:#f8edd8; font-family:-apple-system,"Segoe UI","Microsoft YaHei",sans-serif; }
.poster { width:min(680px,88vw); padding:42px; border-radius:28px; background:linear-gradient(150deg,#f2c66b,#b6761f 60%,#7c4b0f); color:#1c1305; box-shadow:0 24px 60px rgba(0,0,0,.35); }
.kicker { font-size:12px; font-weight:700; letter-spacing:.18em; opacity:.7; }
h1 { margin:20px 0 8px; font-size:clamp(34px,7vw,64px); line-height:1.02; letter-spacing:-.03em; }
p { margin:0; font-size:16px; opacity:.75; }
.row { display:flex; gap:8px; margin-top:28px; }
.pill { padding:6px 12px; border-radius:999px; background:rgba(28,19,5,.12); font-size:12px; font-weight:600; }
</style></head><body><div class="poster"><div class="kicker">MUSEPI · v0.9</div><h1>发布倒计时</h1><p>资料库、应用版本与安装到电脑。</p><div class="row"><span class="pill">资料库</span><span class="pill">版本历史</span><span class="pill">桌面应用</span></div></div></body></html>`;

const ROADMAP_MD = `# 路线图

## 本季度

- 统一的 **资料库**：应用、看板、产物与文件
- 应用版本历史与安装到电脑
- 桌面端常用入口收敛

> 小步发布，持续验证。

| 阶段 | 重点 |
| --- | --- |
| 7 月 | 资料库与版本 |
| 8 月 | 机器人与桌面 |
`;

const MEMORY_MD = `# 工作记忆

- 发布前先跑 \`check:tools\`，再核对探针帧。
- 用户偏好：说明保持克制，让控件表达状态。
- 常用目录：/repo，周一检查路线图。
`;

const HANDBOOK_MD = `# 协作手册

## 提交

每次只暂存本单改动；不 push、不合 main。

## 验证

真实组件 + 真实样式表跑探针，放大逐张检查。
`;

const COMPONENT_SOURCE = `import { useMemo } from "react";

export function ChartBuilder({ rows }: { rows: number[][] }) {
  const max = useMemo(() => Math.max(...rows.flat()), [rows]);
  return (
    <div className="chart-builder">
      {rows.map((row, i) => (
        <span key={i} style={{ height: (row[0] / max) * 100 + "%" }} />
      ))}
    </div>
  );
}

export { ChartBuilder as default };
`;

const coverSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f3c669"/><stop offset="1" stop-color="#8c5a16"/></linearGradient></defs><rect width="800" height="500" fill="#17130d"/><rect x="40" y="40" width="720" height="420" rx="28" fill="url(#g)"/><circle cx="640" cy="120" r="70" fill="#fff" fill-opacity=".25"/><text x="84" y="250" fill="#17130d" font-family="sans-serif" font-size="56" font-weight="700">MusePi</text><text x="84" y="310" fill="#17130d" fill-opacity=".7" font-family="sans-serif" font-size="26">Library cover</text></svg>`;
const COVER_URL = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(coverSvg)}`;
const VIDEO_URL = "data:video/mp4;base64,AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDE=";
const AUDIO_URL = "data:audio/mpeg;base64,SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjU4Ljc2LjEwMAAAAAAAAAAAAAAA";

interface WorldOptions {
	empty?: boolean;
	loading?: boolean;
	error?: boolean;
	bridge?: boolean;
}
interface World {
	now: number;
	calls: string[];
	queries: string[];
	baseItems: LibraryItem[];
	artifactDocs: Map<string, Doc>;
	fileReads: Map<string, Omit<LibraryReadFileResult, "kind" | "item">>;
	apps: Map<string, AppRecord>;
	options: WorldOptions;
	boardEvent: { id?: string; title?: string } | null;
	bridge: { calls: string[]; installed: Set<string>; desktop: Set<string> } | null;
}

function botOwner(id: string, name: string, color?: string): LibraryItem["owner"] {
	return { kind: "bot", id, name, ...(color ? { color } : {}) };
}
function workspaceOwner(path: string, name: string): LibraryItem["owner"] {
	return { kind: "workspace", path, name };
}

function createWorld(options: WorldOptions = {}): World {
	const now = Date.now();
	const world: World = {
		now,
		calls: [],
		queries: [],
		baseItems: [],
		artifactDocs: new Map(),
		fileReads: new Map(),
		apps: new Map(),
		options,
		boardEvent: null,
		bridge: null,
	};
	const hagen = botOwner("hagen", "Hagen", "#d9a441");
	const workspace = workspaceOwner("/repo", "MusePi");

	// ── Apps ──────────────────────────────────────────────────────────
	const source1 = { cwd: CWD_BOT, dir: "morning-brief", entry: "index.html" };
	const app1: LibraryApp = {
		id: APP1,
		name: "晨间简报",
		description: "每天把关键数字整理成一页",
		ownerBotId: "hagen",
		createdAt: now - 5 * DAY,
		updatedAt: now - 2 * HOUR,
		rev: 2,
		revisions: [
			{ rev: 0, at: now - 3 * DAY, source: source1, artifactKind: "page", renderer: "html", bytes: 1200 },
			{ rev: 1, at: now - DAY, source: source1, artifactKind: "page", renderer: "html", bytes: 1500 },
			{ rev: 2, at: now - 2 * HOUR, source: source1, artifactKind: "page", renderer: "html", bytes: 1800 },
		],
		source: source1,
		createdBy: "bot",
	};
	world.apps.set(APP1, {
		app: app1,
		docs: new Map([
			[0, { content: appHtml(1), renderer: "html", artifactKind: "page" }],
			[1, { content: appHtml(2), renderer: "html", artifactKind: "page" }],
			[2, { content: appHtml(3), renderer: "html", artifactKind: "page" }],
		]),
	});
	const source2 = { cwd: "/repo", dir: "tools/chart-builder", entry: "index.html" };
	const app2: LibraryApp = {
		id: APP2,
		name: "数据看板生成器",
		description: "把 CSV 变成可分享的图表页",
		createdAt: now - 6 * DAY,
		updatedAt: now - DAY,
		rev: 0,
		revisions: [
			{ rev: 0, at: now - DAY, source: source2, artifactKind: "component", renderer: "react-component", bytes: 900 },
		],
		source: source2,
		createdBy: "user",
	};
	world.apps.set(APP2, {
		app: app2,
		docs: new Map([[0, { content: COMPONENT_SOURCE, renderer: "react-component", artifactKind: "component" }]]),
	});

	// ── Artifacts ─────────────────────────────────────────────────────
	const addArtifact = (
		base: {
			cwd: string;
			dir: string;
			title: string;
			description?: string;
			owner: LibraryItem["owner"];
			updatedAt: number;
			errors?: string[];
		},
		ref: { entry: string; kind: string; renderer: string; exports?: string[] },
		doc?: Doc,
	): void => {
		const id = `artifact:${base.cwd}::${base.dir}`;
		world.baseItems.push({
			id,
			kind: "artifact",
			category: "artifact",
			title: base.title,
			...(base.description ? { description: base.description } : {}),
			owner: base.owner,
			updatedAt: base.updatedAt,
			artifact: { cwd: base.cwd, dir: base.dir, ...ref },
			...(base.errors ? { errors: base.errors } : {}),
		});
		if (doc) world.artifactDocs.set(id, doc);
	};
	addArtifact(
		{
			cwd: CWD_BOT,
			dir: "morning-brief",
			title: "晨间简报",
			description: "每日关键数字的一页简报",
			owner: hagen,
			updatedAt: now - 2 * HOUR,
		},
		{ entry: "index.html", kind: "page", renderer: "html", exports: ["default"] },
		{ content: appHtml(3), renderer: "html", artifactKind: "page" },
	);
	addArtifact(
		{
			cwd: "/repo",
			dir: "docs/roadmap",
			title: "路线图",
			description: "下一季度计划",
			owner: workspace,
			updatedAt: now - 4 * HOUR,
		},
		{ entry: "README.md", kind: "deck", renderer: "markdown" },
		{ content: ROADMAP_MD, renderer: "markdown", artifactKind: "deck" },
	);
	addArtifact(
		{
			cwd: "/repo",
			dir: "design/poster",
			title: "发布海报",
			description: "v0.9 发布倒计时",
			owner: workspace,
			updatedAt: now - 3 * HOUR,
		},
		{ entry: "index.html", kind: "poster", renderer: "html", exports: ["default"] },
		{ content: POSTER_HTML, renderer: "html", artifactKind: "poster" },
	);
	addArtifact(
		{
			cwd: "/repo",
			dir: "tools/chart-builder",
			title: "数据看板生成器",
			description: "把 CSV 变成可分享的图表页",
			owner: workspace,
			updatedAt: now - DAY,
		},
		{ entry: "index.html", kind: "component", renderer: "react-component" },
		{ content: COMPONENT_SOURCE, renderer: "react-component", artifactKind: "component" },
	);
	world.baseItems.push({
		id: "artifact:/repo::drafts/broken",
		kind: "artifact",
		category: "artifact",
		title: "drafts/broken",
		owner: workspace,
		updatedAt: now - 2 * DAY,
		artifact: { cwd: "/repo", dir: "drafts/broken", entry: "index.html", kind: "", renderer: "" },
		errors: [
			'artifact.manifest.json: entry "index.html" not found',
			"kind: expected one of page, component, poster, deck",
		],
	});

	// ── Boards ────────────────────────────────────────────────────────
	world.baseItems.push(
		{
			id: "board:board-main",
			kind: "board",
			category: "board",
			title: "产品路线",
			description: "里程碑与发布节奏",
			owner: { kind: "global" },
			updatedAt: now - 6 * HOUR,
			board: { boardId: "board-main", widgetCount: 6, builtin: false },
		},
		{
			id: "board:board-welcome",
			kind: "board",
			category: "board",
			title: "欢迎看板",
			owner: { kind: "global" },
			updatedAt: now - 12 * DAY,
			board: { boardId: "board-welcome", widgetCount: 4, builtin: true },
		},
	);

	// ── Files ─────────────────────────────────────────────────────────
	const addFile = (item: Omit<LibraryItem, "kind">, read: Omit<LibraryReadFileResult, "kind" | "item">): void => {
		const full = { ...item, kind: "file" as const } as LibraryItem;
		world.baseItems.push(full);
		world.fileReads.set(full.id, read);
	};
	addFile(
		{
			id: "file:memory::MEMORY.md",
			category: "doc",
			title: "MEMORY.md",
			owner: hagen,
			updatedAt: now - 30 * MIN,
			file: { root: "memory", rel: "MEMORY.md", name: "MEMORY.md", ext: "md", size: 1840, scope: "memory" },
		},
		{ text: MEMORY_MD },
	);
	addFile(
		{
			id: "file:/repo::notes/handbook.md",
			category: "doc",
			title: "handbook.md",
			owner: workspace,
			updatedAt: now - 2 * DAY,
			file: {
				root: "/repo",
				rel: "notes/handbook.md",
				name: "handbook.md",
				ext: "md",
				size: 3200,
				scope: "workspace",
				path: "/repo/notes/handbook.md",
			},
		},
		{ text: HANDBOOK_MD },
	);
	addFile(
		{
			id: "file:/repo::assets/cover.svg",
			category: "image",
			title: "cover.svg",
			owner: workspace,
			updatedAt: now - DAY,
			file: {
				root: "/repo",
				rel: "assets/cover.svg",
				name: "cover.svg",
				ext: "svg",
				size: 4821,
				mime: "image/svg+xml",
				scope: "workspace",
				path: "/repo/assets/cover.svg",
			},
		},
		{ dataUrl: COVER_URL, mime: "image/svg+xml" },
	);
	addFile(
		{
			id: "file:/repo::media/demo.mp4",
			category: "video",
			title: "demo.mp4",
			owner: workspace,
			updatedAt: now - 3 * DAY,
			file: {
				root: "/repo",
				rel: "media/demo.mp4",
				name: "demo.mp4",
				ext: "mp4",
				size: 2_400_000,
				mime: "video/mp4",
				scope: "workspace",
				path: "/repo/media/demo.mp4",
			},
		},
		{ dataUrl: VIDEO_URL, mime: "video/mp4" },
	);
	addFile(
		{
			id: "file:/repo::media/theme.mp3",
			category: "audio",
			title: "theme.mp3",
			owner: hagen,
			updatedAt: now - 5 * DAY,
			file: {
				root: "/repo",
				rel: "media/theme.mp3",
				name: "theme.mp3",
				ext: "mp3",
				size: 640_000,
				mime: "audio/mpeg",
				scope: "workspace",
				path: "/repo/media/theme.mp3",
			},
		},
		{ dataUrl: AUDIO_URL, mime: "audio/mpeg" },
	);
	addFile(
		{
			id: "file:/repo::data/export.bin",
			category: "file",
			title: "export.bin",
			owner: workspace,
			updatedAt: now - 7 * DAY,
			file: {
				root: "/repo",
				rel: "data/export.bin",
				name: "export.bin",
				ext: "bin",
				size: 9_400_000,
				scope: "workspace",
				path: "/repo/data/export.bin",
			},
		},
		{ tooLarge: true },
	);

	// ── Skills ────────────────────────────────────────────────────────
	world.baseItems.push(
		{
			id: "skill:hagen:release-notes",
			kind: "skill",
			category: "skill",
			title: "release-notes",
			owner: hagen,
			updatedAt: now - 8 * HOUR,
			skill: { name: "release-notes", state: "approved" },
		},
		{
			id: "skill:hagen:changelog-writer",
			kind: "skill",
			category: "skill",
			title: "changelog-writer",
			owner: hagen,
			updatedAt: now - HOUR,
			skill: { name: "changelog-writer", state: "pending" },
		},
	);
	return world;
}

function clone<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

function appItem(world: World, app: LibraryApp): LibraryItem {
	const owner: LibraryItem["owner"] = app.ownerBotId
		? botOwner(
				app.ownerBotId,
				app.ownerBotId === "hagen" ? "Hagen" : app.ownerBotId,
				app.ownerBotId === "hagen" ? "#d9a441" : undefined,
			)
		: app.source
			? workspaceOwner(
					app.source.cwd === "/repo" ? "/repo" : app.source.cwd,
					app.source.cwd === "/repo" ? "MusePi" : app.source.cwd.split("/").pop() || app.source.cwd,
				)
			: { kind: "global" };
	const revMeta = app.revisions.find(revision => revision.rev === app.rev) ?? app.revisions[app.revisions.length - 1];
	return {
		id: `app:${app.id}`,
		kind: "app",
		category: "app",
		title: app.name,
		...(app.description ? { description: app.description } : {}),
		owner,
		createdAt: app.createdAt,
		updatedAt: app.updatedAt,
		...(app.source
			? {
					artifact: {
						cwd: app.source.cwd,
						dir: app.source.dir,
						entry: app.source.entry,
						kind: revMeta?.artifactKind ?? "page",
						renderer: revMeta?.renderer ?? "html",
					},
				}
			: {}),
		app: {
			appId: app.id,
			rev: app.rev,
			...(app.pinnedRev !== undefined ? { pinnedRev: app.pinnedRev } : {}),
			openRev: app.pinnedRev ?? app.rev,
			versionCount: app.revisions.length,
		},
	};
}

function buildItems(world: World): LibraryItem[] {
	if (world.options.empty) return [];
	const apps = [...world.apps.values()].map(record => appItem(world, record.app));
	return [...apps, ...world.baseItems];
}

function ownerNames(item: LibraryItem): string {
	const owner = item.owner;
	if (owner.kind === "bot") return `${owner.name ?? ""} ${owner.id}`;
	if (owner.kind === "workspace") return `${owner.name ?? ""} ${owner.path}`;
	return "";
}

function listResult(world: World, params: Record<string, unknown>): LibraryListResult {
	const query = String(params.query ?? "")
		.trim()
		.toLowerCase();
	const items = buildItems(world).filter(item => {
		if (!query) return true;
		const haystack = [
			item.title,
			item.description ?? "",
			item.artifact?.dir ?? "",
			item.file?.rel ?? "",
			ownerNames(item),
		]
			.join("\n")
			.toLowerCase();
		return haystack.includes(query);
	});
	const counts = Object.fromEntries(
		LIBRARY_CATEGORIES.map(category => [
			category,
			category === "all" ? items.length : items.filter(item => item.category === category).length,
		]),
	) as LibraryListResult["counts"];
	const sorted = [...items].sort(
		(a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0) || a.title.localeCompare(b.title),
	);
	return { items: sorted, counts };
}

function readItem(world: World, params: Record<string, unknown>): LibraryReadResult {
	const id = String(params.id);
	const item = buildItems(world).find(candidate => candidate.id === id);
	if (!item) throw new Error("not found");
	if (item.kind === "app") {
		const record = world.apps.get(item.app!.appId);
		if (!record) throw new Error("app not found");
		const app = record.app;
		const rev = params.rev !== undefined ? Number(params.rev) : (app.pinnedRev ?? app.rev);
		const doc = record.docs.get(rev);
		if (!doc) throw new Error(`revision ${rev} not found`);
		return {
			kind: "app",
			item,
			app: clone(app),
			rev,
			content: doc.content,
			renderer: doc.renderer,
			artifactKind: doc.artifactKind,
			title: app.name,
			...(app.description ? { description: app.description } : {}),
		};
	}
	if (item.kind === "artifact") {
		if ((item.errors?.length ?? 0) > 0) return { kind: "artifact", item, error: item.errors!.join("; ") };
		const doc = world.artifactDocs.get(id);
		return {
			kind: "artifact",
			item,
			content: doc?.content ?? "",
			renderer: item.artifact?.renderer,
			artifactKind: item.artifact?.kind,
			truncated: false,
		};
	}
	if (item.kind === "file") {
		const read = world.fileReads.get(id) ?? { error: "file unavailable" };
		return { kind: "file", item, ...read };
	}
	return { kind: "unsupported", item };
}

function saveApp(world: World, params: Record<string, unknown>): { app: LibraryApp; created: boolean } {
	const cwd = String(params.cwd ?? "");
	const dir = String(params.dir ?? "");
	const botId = typeof params.botId === "string" && params.botId ? params.botId : undefined;
	const doc = world.artifactDocs.get(`artifact:${cwd}::${dir}`);
	if (!doc) throw new Error("artifact not found");
	const now = Date.now();
	const existing = [...world.apps.values()].find(
		record =>
			record.app.source?.cwd === cwd &&
			record.app.source?.dir === dir &&
			(record.app.ownerBotId ?? undefined) === botId,
	);
	if (existing) {
		const nextRev = existing.app.rev + 1;
		const revision = {
			rev: nextRev,
			at: now,
			source: existing.app.source,
			artifactKind: doc.artifactKind,
			renderer: doc.renderer,
			bytes: doc.content.length,
		};
		existing.app = {
			...existing.app,
			rev: nextRev,
			updatedAt: now,
			revisions: [...existing.app.revisions, revision],
		};
		existing.docs.set(nextRev, doc);
		return { app: clone(existing.app), created: false };
	}
	const artifactItem = world.baseItems.find(
		item => item.kind === "artifact" && item.artifact?.cwd === cwd && item.artifact?.dir === dir,
	);
	const name = String(params.name ?? artifactItem?.title ?? dir)
		.trim()
		.slice(0, 80);
	const entry = artifactItem?.artifact?.entry ?? "index.html";
	const app: LibraryApp = {
		id: APP_NEW,
		name,
		...(typeof params.description === "string" && params.description ? { description: params.description } : {}),
		...(botId ? { ownerBotId: botId } : {}),
		createdAt: now,
		updatedAt: now,
		rev: 0,
		revisions: [
			{
				rev: 0,
				at: now,
				source: { cwd, dir, entry },
				artifactKind: doc.artifactKind,
				renderer: doc.renderer,
				bytes: doc.content.length,
			},
		],
		source: { cwd, dir, entry },
		createdBy: "user",
	};
	world.apps.set(app.id, { app, docs: new Map([[0, doc]]) });
	return { app: clone(app), created: true };
}

function updateApp(world: World, params: Record<string, unknown>): { app: LibraryApp } {
	const record = world.apps.get(String(params.id));
	if (!record) throw new Error("app not found");
	const source = record.app.source;
	const doc = source ? world.artifactDocs.get(`artifact:${source.cwd}::${source.dir}`) : undefined;
	if (!doc) throw new Error("source artifact not found");
	const now = Date.now();
	const nextRev = record.app.rev + 1;
	record.app = {
		...record.app,
		rev: nextRev,
		updatedAt: now,
		revisions: [
			...record.app.revisions,
			{
				rev: nextRev,
				at: now,
				source: record.app.source,
				artifactKind: doc.artifactKind,
				renderer: doc.renderer,
				bytes: doc.content.length,
			},
		],
	};
	record.docs.set(nextRev, doc);
	return { app: clone(record.app) };
}

function pinApp(world: World, params: Record<string, unknown>): { app: LibraryApp } {
	const record = world.apps.get(String(params.id));
	if (!record) throw new Error("app not found");
	const rev = params.rev === null || params.rev === undefined ? null : Number(params.rev);
	if (rev === null) {
		const rest = { ...record.app };
		delete rest.pinnedRev;
		record.app = rest;
	} else {
		if (!record.app.revisions.some(revision => revision.rev === rev)) throw new Error("revision not found");
		record.app = { ...record.app, pinnedRev: rev };
	}
	return { app: clone(record.app) };
}

function renameApp(world: World, params: Record<string, unknown>): { app: LibraryApp } {
	const record = world.apps.get(String(params.id));
	if (!record) throw new Error("app not found");
	const name = String(params.name ?? "").trim();
	if (!name) throw new Error("name required");
	record.app = { ...record.app, name: name.slice(0, 80), updatedAt: Date.now() };
	return { app: clone(record.app) };
}

function removeApp(world: World, params: Record<string, unknown>): { ok: true } {
	world.apps.delete(String(params.id));
	return { ok: true };
}

function makeRpc(world: World) {
	return {
		async request(method: string, params?: Record<string, unknown>): Promise<unknown> {
			world.calls.push(method);
			const p = params ?? {};
			switch (method) {
				case "library.list":
					if (world.options.loading) return new Promise(() => {});
					if (world.options.error) throw new Error("daemon offline");
					world.queries.push(String(p.query ?? ""));
					return listResult(world, p);
				case "library.read":
					return readItem(world, p);
				case "library.app.save": {
					world.calls.push(`save:${String(p.cwd)}::${String(p.dir)}`);
					return saveApp(world, p);
				}
				case "library.app.update":
					world.calls.push(`update:${String(p.id)}`);
					return updateApp(world, p);
				case "library.app.setPinnedRev":
					world.calls.push(`pin:${String(p.id)}:${String(p.rev)}`);
					return pinApp(world, p);
				case "library.app.rename":
					world.calls.push(`rename:${String(p.id)}:${String(p.name)}`);
					return renameApp(world, p);
				case "library.app.remove":
					world.calls.push(`remove:${String(p.id)}`);
					return removeApp(world, p);
				default:
					return {};
			}
		},
	};
}

function fakeBridge(world: World) {
	const calls: string[] = [];
	const installed = new Set<string>();
	const desktop = new Set<string>();
	const bridge = {
		list: async () => {
			calls.push("list");
			return {
				available: true,
				canDesktop: true,
				apps: [...installed].map(id => ({ id, name: id, path: `/tmp/${id}`, desktop: desktop.has(id) })),
			};
		},
		install: async (input: { id: string; name: string }) => {
			calls.push(`install:${input.id}`);
			installed.add(input.id);
			return { ok: true };
		},
		uninstall: async (id: string) => {
			calls.push(`uninstall:${id}`);
			installed.delete(id);
			desktop.delete(id);
			return { ok: true };
		},
		addToDesktop: async (id: string) => {
			calls.push(`addToDesktop:${id}`);
			if (!installed.has(id)) return { ok: false, error: "not-installed" };
			desktop.add(id);
			return { ok: true };
		},
		removeFromDesktop: async (id: string) => {
			calls.push(`removeFromDesktop:${id}`);
			desktop.delete(id);
			return { ok: true };
		},
		openWindow: async (input: { appId: string }) => {
			calls.push(`openWindow:${input.appId}`);
			return { ok: true };
		},
	};
	world.bridge = { calls, installed, desktop };
	return bridge;
}

const APP1_ID = `app:${APP1}`;
const APP2_ID = `app:${APP2}`;
const LINKED_ARTIFACT_ID = `artifact:${CWD_BOT}::morning-brief`;
const ROADMAP_ID = "artifact:/repo::docs/roadmap";
const POSTER_ID = "artifact:/repo::design/poster";
const INVALID_ID = "artifact:/repo::drafts/broken";
const BOARD_MAIN_ID = "board:board-main";
const MEMORY_ID = "file:memory::MEMORY.md";
const IMAGE_ID = "file:/repo::assets/cover.svg";
const VIDEO_ID = "file:/repo::media/demo.mp4";
const AUDIO_ID = "file:/repo::media/theme.mp3";
const LARGE_ID = "file:/repo::data/export.bin";
const SKILL_PENDING_ID = "skill:hagen:changelog-writer";

interface ProbeContext {
	world: World | null;
}
const ctx: ProbeContext = { world: null };

function itemEl(id: string): HTMLElement | null {
	return (
		[...document.querySelectorAll<HTMLElement>("[data-library-id]")].find(el => el.dataset.libraryId === id) ?? null
	);
}

async function openItem(id: string): Promise<void> {
	const el = itemEl(id);
	if (!el) throw new Error(`library item not rendered: ${id}`);
	el.click();
	await sleep(260);
}

async function selectCategory(category: string): Promise<void> {
	document.querySelector<HTMLElement>(`[data-library-category-button="${category}"]`)?.click();
	await sleep(120);
}

function rectOf(el: Element | null): { x: number; y: number; w: number; h: number } | null {
	if (!el) return null;
	const r = el.getBoundingClientRect();
	return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
}

function snapshot(world: World | null): Record<string, unknown> {
	const page = document.querySelector<HTMLElement>(".gui-lib-page");
	const body = document.querySelector<HTMLElement>(".gui-lib-body");
	const side = document.querySelector<HTMLElement>(".gui-lib-side");
	const list = document.querySelector<HTMLElement>(".gui-lib-list");
	const detail = document.querySelector<HTMLElement>(".gui-lib-detail");
	const notice = document.querySelector<HTMLElement>("[data-library-notice]");
	const versionBtn = document.querySelector<HTMLElement>("[data-library-version-button]");
	const iframe = document.querySelector<HTMLIFrameElement>(".gui-app-doc-frame");
	const img = document.querySelector<HTMLImageElement>(".gui-lib-media-img");
	const pageBox = rectOf(page);
	const detailBox = rectOf(detail);
	const sideStyle = side ? getComputedStyle(side) : null;
	return {
		viewport: { w: window.innerWidth, h: window.innerHeight },
		page: pageBox,
		pageFits:
			pageBox !== null &&
			pageBox.x >= 0 &&
			pageBox.y >= 0 &&
			pageBox.x + pageBox.w <= window.innerWidth + 1 &&
			pageBox.y + pageBox.h <= window.innerHeight + 1,
		noHorizontalOverflow:
			page !== null &&
			body !== null &&
			page.scrollWidth <= page.clientWidth + 1 &&
			body.scrollWidth <= body.clientWidth + 1,
		sideDirection: sideStyle?.flexDirection ?? null,
		responsiveSide: sideStyle?.flexDirection === (window.innerWidth <= 1080 ? "row" : "column"),
		sideWidth: side?.getBoundingClientRect().width ?? 0,
		list: rectOf(list),
		detail: detailBox,
		detailInsidePage:
			detailBox !== null && pageBox !== null && detailBox.x + detailBox.w <= pageBox.x + pageBox.w + 1,
		cards: document.querySelectorAll(".gui-lib-card").length,
		visibleCount: document.querySelector("[data-library-visible-count]")?.textContent?.trim() ?? null,
		total: document.querySelector("[data-library-total]")?.textContent?.trim() ?? null,
		counts: [...document.querySelectorAll<HTMLElement>("[data-library-count]")].map(
			el => `${el.dataset.libraryCount}:${el.textContent?.trim() ?? ""}`,
		),
		activeCategory:
			document.querySelector<HTMLElement>("[data-library-category-button][aria-current='page']")?.dataset
				.libraryCategoryButton ?? null,
		selectedId: document.querySelector<HTMLElement>(".gui-lib-card[aria-current='true']")?.dataset.libraryId ?? null,
		detailId: detail?.dataset.libraryDetail ?? null,
		detailKind: detail?.dataset.libraryDetailKind ?? null,
		detailTitle: document.querySelector<HTMLElement>(".gui-lib-detail-title")?.textContent?.trim() ?? null,
		renderer: document.querySelector<HTMLElement>("[data-library-renderer]")?.dataset.libraryRenderer ?? null,
		hasIframe: iframe !== null,
		hasMarkdown: document.querySelector(".gui-lib-markdown, .gui-app-doc--markdown") !== null,
		hasAppDoc: document.querySelector(".gui-app-doc") !== null,
		docRenderer: document.querySelector<HTMLElement>("[data-app-doc-renderer]")?.dataset.appDocRenderer ?? null,
		hasSource: document.querySelector(".gui-lib-source") !== null,
		hasImage: img !== null && img.complete && img.naturalWidth > 0,
		hasVideo: document.querySelector("video.gui-lib-media-video") !== null,
		hasAudio: document.querySelector("audio.gui-lib-audio-player") !== null,
		fileState: document.querySelector<HTMLElement>("[data-library-file-state]")?.dataset.libraryFileState ?? null,
		versionLabel: versionBtn?.textContent?.trim() ?? null,
		pinned: versionBtn?.dataset.libraryPinned ?? null,
		menuOpen: document.querySelector(".gui-lib-menu") !== null,
		versionItems: [...document.querySelectorAll<HTMLElement>("[data-library-version]")].map(
			el => `${el.dataset.libraryVersion}:${el.getAttribute("aria-checked")}`,
		),
		actions: [...document.querySelectorAll<HTMLElement>("[data-library-detail] [data-library-action]")].map(
			el => el.dataset.libraryAction,
		),
		linked: document.querySelector("[data-library-linked-app]")?.textContent?.trim() ?? null,
		notice: notice?.textContent?.trim() ?? null,
		noticeTone: notice?.dataset.libraryNotice ?? null,
		errorPanel: document.querySelector(".gui-lib-errors") !== null,
		errorCount: document.querySelectorAll(".gui-lib-errors-list li").length,
		stateTitle: document.querySelector(".gui-lib-state-title")?.textContent?.trim() ?? null,
		noResults: document.querySelector("[data-library-no-results]") !== null,
		empty: document.querySelector("[data-library-empty]") !== null,
		skeletons: document.querySelectorAll(".gui-lib-skeleton-card").length,
		boardEvent: world?.boardEvent ?? null,
		rpcCalls: world?.calls ?? [],
		queries: world?.queries ?? [],
		bridgeCalls: world?.bridge?.calls ?? [],
	};
}

function resetWindow(): void {
	delete (window as unknown as { electronAPI?: unknown }).electronAPI;
}

function installWorld(options: WorldOptions = {}): World {
	resetWindow();
	const world = createWorld(options);
	if (options.bridge) {
		const bridge = fakeBridge(world);
		(window as unknown as { electronAPI?: unknown }).electronAPI = { appInstall: bridge };
	}
	ctx.world = world;
	return world;
}

function renderPage(world: World) {
	// The probe's `body` is a flex container, so `#root` shrink-wraps its
	// content; give the page an explicit full-viewport box like the app's page
	// card (`gui-page-card`) so the three-column grid measures at real width.
	return (
		<div
			className="gui-lib-probe-host"
			style={{
				width: "calc(100vw - 40px)",
				maxWidth: "100%",
				height: "100%",
				minHeight: 0,
				display: "flex",
				flexDirection: "column",
			}}
		>
			<ArtifactsPage rpc={makeRpc(world) as never} cwd="/repo" onBack={() => {}} />
		</div>
	);
}

const pageBase = {
	pageFits: true,
	noHorizontalOverflow: true,
	responsiveSide: true,
};

const scenarios = {
	"library-default": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const world = installWorld();
			await mount(renderPage(world), root);
			await sleep(500);
		},
		async measure() {
			return snapshot(ctx.world);
		},
		expect: { ...pageBase, cards: 17, total: "17", detailId: null, selectedId: null },
	},
	"library-category-apps": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const world = installWorld();
			await mount(renderPage(world), root);
			await sleep(450);
			await selectCategory("app");
		},
		async measure() {
			return snapshot(ctx.world);
		},
		expect: {
			...pageBase,
			activeCategory: "app",
			cards: 2,
			counts: [
				"all:17",
				"app:2",
				"board:2",
				"artifact:5",
				"doc:2",
				"image:1",
				"video:1",
				"audio:1",
				"file:1",
				"skill:2",
			],
		},
	},
	"library-app": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const world = installWorld();
			await mount(renderPage(world), root);
			await sleep(450);
			await openItem(APP1_ID);
			await sleep(400);
		},
		async measure() {
			return snapshot(ctx.world);
		},
		expect: {
			...pageBase,
			detailId: APP1_ID,
			detailKind: "app",
			detailTitle: "晨间简报",
			hasIframe: true,
			versionLabel: "最新 · 版本 3",
			pinned: "false",
			actions: ["more"],
			renderer: "html",
		},
	},
	"library-versions-open": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const world = installWorld();
			await mount(renderPage(world), root);
			await sleep(450);
			await openItem(APP1_ID);
			await sleep(350);
			document.querySelector<HTMLElement>("[data-library-version-button]")?.click();
			await sleep(350);
		},
		async measure() {
			return snapshot(ctx.world);
		},
		expect: {
			...pageBase,
			menuOpen: true,
			versionItems: ["latest:true", "2:false", "1:false", "0:false"],
		},
	},
	"library-pinned": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const world = installWorld();
			await mount(renderPage(world), root);
			await sleep(450);
			await openItem(APP1_ID);
			await sleep(350);
			document.querySelector<HTMLElement>("[data-library-version-button]")?.click();
			await sleep(350);
			document.querySelector<HTMLElement>('[data-library-version="1"]')?.click();
			await sleep(650);
		},
		async measure() {
			return {
				...snapshot(ctx.world),
				pinCalls: (ctx.world?.calls ?? []).filter(call => call.startsWith("pin:")),
				readCount: (ctx.world?.calls ?? []).filter(call => call === "library.read").length,
			};
		},
		expect: {
			...pageBase,
			pinned: "true",
			versionLabel: "固定 · 版本 2",
			pinCalls: [`pin:${APP1}:1`],
			selectedId: APP1_ID,
		},
	},
	"library-linked-artifact": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const world = installWorld();
			await mount(renderPage(world), root);
			await sleep(450);
			await openItem(LINKED_ARTIFACT_ID);
			await sleep(450);
		},
		async measure() {
			return snapshot(ctx.world);
		},
		expect: {
			...pageBase,
			detailId: LINKED_ARTIFACT_ID,
			detailKind: "artifact",
			linked: "已保存为应用 · 版本 3",
			actions: ["open-linked-app", "update-linked-app"],
		},
	},
	"library-artifact-unsaved": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const world = installWorld();
			await mount(renderPage(world), root);
			await sleep(450);
			await openItem(ROADMAP_ID);
			await sleep(450);
		},
		async measure() {
			return snapshot(ctx.world);
		},
		expect: {
			...pageBase,
			detailId: ROADMAP_ID,
			detailKind: "artifact",
			hasMarkdown: true,
			renderer: "markdown",
			actions: ["save-as-app"],
		},
	},
	"library-save-new": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const world = installWorld();
			await mount(renderPage(world), root);
			await sleep(450);
			await openItem(POSTER_ID);
			await sleep(400);
			document.querySelector<HTMLElement>('[data-library-action="save-as-app"]')?.click();
			await sleep(800);
		},
		async measure() {
			return {
				...snapshot(ctx.world),
				saveCalls: (ctx.world?.calls ?? []).filter(call => call.startsWith("save:")),
				listCalls: (ctx.world?.calls ?? []).filter(call => call === "library.list").length,
			};
		},
		expect: {
			...pageBase,
			detailId: `app:${APP_NEW}`,
			detailKind: "app",
			detailTitle: "发布海报",
			selectedId: `app:${APP_NEW}`,
			noticeTone: "ok",
			saveCalls: [`save:/repo::design/poster`],
			hasIframe: true,
		},
	},
	"library-board": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const world = installWorld();
			await mount(renderPage(world), root);
			await sleep(450);
			await openItem(BOARD_MAIN_ID);
			await sleep(250);
		},
		async measure() {
			return {
				...snapshot(ctx.world),
				hasBoardSummary: document.querySelector(".gui-lib-stat-value")?.textContent?.trim() ?? null,
			};
		},
		expect: {
			...pageBase,
			detailId: BOARD_MAIN_ID,
			detailKind: "board",
			hasBoardSummary: "6",
			actions: ["open-board"],
		},
	},
	"library-board-open": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const world = installWorld();
			world.boardEvent = null;
			window.addEventListener("musepi-open-board", event => {
				const detail = (event as CustomEvent<{ id?: string; title?: string }>).detail;
				world.boardEvent = { id: detail?.id, title: detail?.title };
			});
			await mount(renderPage(world), root);
			await sleep(450);
			await openItem(BOARD_MAIN_ID);
			await sleep(250);
			document.querySelector<HTMLElement>('[data-library-action="open-board"]')?.click();
			await sleep(150);
		},
		async measure() {
			return { ...snapshot(ctx.world), boardEvent: ctx.world?.boardEvent };
		},
		expect: { ...pageBase, boardEvent: { id: "board-main", title: "产品路线" } },
	},
	"library-doc": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const world = installWorld();
			await mount(renderPage(world), root);
			await sleep(450);
			await openItem(MEMORY_ID);
			await sleep(450);
		},
		async measure() {
			return snapshot(ctx.world);
		},
		expect: { ...pageBase, detailId: MEMORY_ID, detailKind: "file", hasMarkdown: true, fileState: "markdown" },
	},
	"library-image": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const world = installWorld();
			await mount(renderPage(world), root);
			await sleep(450);
			await openItem(IMAGE_ID);
			await sleep(450);
		},
		async measure() {
			return snapshot(ctx.world);
		},
		expect: { ...pageBase, detailId: IMAGE_ID, hasImage: true },
	},
	"library-video": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const world = installWorld();
			await mount(renderPage(world), root);
			await sleep(450);
			await openItem(VIDEO_ID);
			await sleep(450);
		},
		async measure() {
			return snapshot(ctx.world);
		},
		expect: { ...pageBase, detailId: VIDEO_ID, hasVideo: true, fileState: "video" },
	},
	"library-audio": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const world = installWorld();
			await mount(renderPage(world), root);
			await sleep(450);
			await openItem(AUDIO_ID);
			await sleep(450);
		},
		async measure() {
			return snapshot(ctx.world);
		},
		expect: { ...pageBase, detailId: AUDIO_ID, hasAudio: true, fileState: "audio" },
	},
	"library-file-large": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const world = installWorld();
			await mount(renderPage(world), root);
			await sleep(450);
			await openItem(LARGE_ID);
			await sleep(400);
		},
		async measure() {
			return snapshot(ctx.world);
		},
		expect: { ...pageBase, detailId: LARGE_ID, fileState: "too-large" },
	},
	"library-invalid": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const world = installWorld();
			await mount(renderPage(world), root);
			await sleep(450);
			await openItem(INVALID_ID);
			await sleep(400);
		},
		async measure() {
			return snapshot(ctx.world);
		},
		expect: { ...pageBase, detailId: INVALID_ID, errorPanel: true, errorCount: 3 },
	},
	"library-skill": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const world = installWorld();
			await mount(renderPage(world), root);
			await sleep(450);
			await openItem(SKILL_PENDING_ID);
			await sleep(250);
		},
		async measure() {
			return {
				...snapshot(ctx.world),
				skillState: document.querySelector(".gui-lib-skill-badge")?.textContent?.trim() ?? null,
			};
		},
		expect: { ...pageBase, detailId: SKILL_PENDING_ID, detailKind: "skill", skillState: "待批准" },
	},
	"library-search-none": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const world = installWorld();
			await mount(renderPage(world), root);
			await sleep(450);
			const input = document.querySelector<HTMLInputElement>(".gui-lib-search input");
			if (input) await typeInto(input, "zzzzz");
			await sleep(550);
		},
		async measure() {
			return { ...snapshot(ctx.world), queries: ctx.world?.queries ?? [] };
		},
		expect: { ...pageBase, noResults: true, cards: 0, queries: ["", "zzzzz"] },
	},
	"library-empty": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const world = installWorld({ empty: true });
			await mount(renderPage(world), root);
			await sleep(400);
		},
		async measure() {
			return snapshot(ctx.world);
		},
		expect: { ...pageBase, empty: true, cards: 0, total: "0" },
	},
	"library-loading": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const world = installWorld({ loading: true });
			await mount(renderPage(world), root);
			await sleep(450);
		},
		async measure() {
			return { ...snapshot(ctx.world), skeletons: document.querySelectorAll(".gui-lib-skeleton-card").length };
		},
		expect: { ...pageBase, skeletons: 5 },
	},
	"library-error": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const world = installWorld({ error: true });
			await mount(renderPage(world), root);
			await sleep(450);
		},
		async measure() {
			return {
				...snapshot(ctx.world),
				hasRetry: [...document.querySelectorAll(".gui-lib-state .gui-lib-act")].some(
					el => (el.textContent ?? "").trim().length > 0,
				),
			};
		},
		expect: { ...pageBase, hasRetry: true, cards: 0 },
	},
	"library-installed": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const world = installWorld({ bridge: true });
			world.bridge?.installed.add(APP1);
			world.bridge?.desktop.add(APP1);
			await mount(renderPage(world), root);
			await sleep(500);
			await openItem(APP1_ID);
			await sleep(450);
		},
		async measure() {
			return {
				...snapshot(ctx.world),
				cardBadges: [...(itemEl(APP1_ID)?.querySelectorAll(".gui-lib-pill") ?? [])].map(
					el => el.textContent?.trim() ?? "",
				),
			};
		},
		expect: {
			...pageBase,
			detailId: APP1_ID,
			actions: ["open-window", "uninstall", "remove-desktop", "more"],
			cardBadges: ["v3", "已安装", "桌面"],
		},
	},
	"library-desktop-action": {
		capture: "viewport",
		async render(root: HTMLElement) {
			const world = installWorld({ bridge: true });
			await mount(renderPage(world), root);
			await sleep(500);
			await openItem(APP2_ID);
			await sleep(400);
			document.querySelector<HTMLElement>('[data-library-action="add-desktop"]')?.click();
			await sleep(600);
		},
		async measure() {
			return {
				...snapshot(ctx.world),
				bridgeCalls: ctx.world?.bridge?.calls ?? [],
				actionsAfter: [
					...document.querySelectorAll<HTMLElement>("[data-library-detail] [data-library-action]"),
				].map(el => el.dataset.libraryAction),
				notice: document.querySelector("[data-library-notice]")?.textContent?.trim() ?? null,
			};
		},
		expect: {
			...pageBase,
			detailId: APP2_ID,
			actionsAfter: ["open-window", "uninstall", "remove-desktop", "more"],
			notice: "已添加到桌面",
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
