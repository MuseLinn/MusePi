/**
 * W466: 「会话与记忆」→ 记忆 tab. The real memory settings page (backend
 * schema + live status/maintenance + workspace browser) inside the settings
 * column's own page rhythm.
 *
 * Run at `--width 1000` (desktop) and `--width 390` (narrow) with separate
 * out dirs. Before: the live status is a plain card below the backend schema
 * form. After: a top-of-page status banner with icon, backend/state summary,
 * key counters and maintenance actions, above the backend settings/workspace
 * browser.
 */
import { Segmented, t } from "@musepi/client-core";
import MemorySettingsPage from "../../src/plugins/memory/page";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

const STATUS = {
	id: "local",
	status: {
		backend: "local",
		active: true,
		writable: true,
		searchable: true,
		scope: "workspace",
		workingCount: 42,
		episodicCount: 128,
		tripleCount: 7,
		projectLessons: 3,
		globalLessons: 4,
		lastMemory: "今天 10:24 · 本周发布清单",
		lastRecall: true,
		summaryBytes: 18_432,
		database: "/home/universe/.musepi/memory/local.db",
		message: "local memory backend ready",
		error: "",
		capabilities: { stats: true, diagnose: true, queue: true, clearGlobal: true },
	},
};

const rpc = {
	request: async (method: string) => {
		if (method === "memory.status") return STATUS;
		if (method === "settings.schema") {
			return {
				memory: [
					{
						key: "memory.backend",
						type: "enum",
						default: "local",
						ui: {
							tab: "memory",
							group: "后端",
							label: "记忆后端",
							description: "选择记忆存储后端。",
							options: [
								{ value: "local", label: t("settings.memoryBackendLocal") },
								{ value: "musemem", label: t("settings.memoryBackendMusemem") },
								{ value: "mnemopi", label: t("settings.memoryBackendMnemopi") },
								{ value: "hindsight", label: t("settings.memoryBackendHindsight") },
								{ value: "sharpshooter", label: t("settings.memoryBackendSharpshooter") },
								{ value: "off", label: t("settings.memoryBackendOff") },
							],
						},
					},
					{
						key: "memory.local.maxEntries",
						type: "number",
						default: 500,
						ui: {
							tab: "memory",
							group: "后端",
							label: "本地摘要条目上限",
							description: "超过后按最近使用淘汰。",
						},
					},
				],
			};
		}
		if (method === "settings.get") return { "memory.backend": "local", "memory.local.maxEntries": 500 };
		if (method === "memory.workspace") {
			return {
				root: "/home/universe/.musepi/memory/workspace",
				slug: "app",
				workspaces: ["app", "docs"],
				files: [
					{ name: "MEMORY.md", size: 1240, mtimeMs: Date.now() - 120_000 },
					{ name: "release-notes.md", size: 860, mtimeMs: Date.now() - 3_600_000 },
				],
			};
		}
		return {};
	},
	addEventListener: () => () => {},
} as never;

function PageWidth() {
	return (
		<div
			style={{
				width: "100%",
				minHeight: 760,
				boxSizing: "border-box",
				padding: "24px clamp(16px, 4vw, 40px)",
				background: "var(--color-background)",
				color: "var(--color-text)",
			}}
		>
			<div className="gui-settings-content" style={{ width: "100%", overflow: "visible" }}>
				<h2 className="gui-settings-page-title">{t("settings.sessionMemory")}</h2>
				<p className="gui-settings-page-desc">{t("settings.sessionMemoryDescription")}</p>
				<div className="gui-settings-subnav">
					<Segmented
						value="memory"
						options={[
							{ value: "session", label: t("general.sessions") },
							{ value: "memory", label: t("settings.memorySettings") },
							{ value: "prompts", label: t("settings.starterPrompts") },
						]}
						onChange={() => {}}
						ariaLabel={t("settings.sessionMemory")}
					/>
				</div>
				<MemorySettingsPage rpc={rpc} />
			</div>
		</div>
	);
}

export default {
	"w466-memory-settings": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(<PageWidth />, root);
			await sleep(450);
		},
		measure(body: ParentNode) {
			const page = body.querySelector<HTMLElement>(".gui-memory-backend-page")!;
			const maintenance = body.querySelector<HTMLElement>(".gui-memory-maintenance")!;
			const strip = body.querySelector<HTMLElement>(".gui-memory-strip")!;
			const schema = page.querySelector<HTMLElement>(
				".gui-schema-card, .gui-settings-group-card, [class*='schema']",
			);
			const workspace = body.querySelector<HTMLElement>(".gui-memory-workspace")!;
			const p = page.getBoundingClientRect();
			const m = maintenance.getBoundingClientRect();
			const s = strip.getBoundingClientRect();
			const w = workspace.getBoundingClientRect();
			const bannerIcon = strip.querySelector<HTMLElement>(".gui-memory-banner-icon svg") !== null;
			const bannerActions = strip.querySelectorAll<HTMLElement>("button.gui-memory-action").length;
			const facts = strip.querySelectorAll<HTMLElement>(".gui-memory-metric").length;
			const grid = maintenance.querySelector<HTMLElement>(".gui-memory-status-grid");
			const pageText = body.textContent ?? "";
			return {
				elements: {
					page: readElement(page),
					maintenance: readElement(maintenance),
					strip: readElement(strip),
					workspace: readElement(workspace),
				},
				maintenanceFirst: m.top < p.top + p.height / 2,
				stripTop: Math.round(s.top),
				pageTop: Math.round(p.top),
				maintenanceTop: Math.round(m.top),
				pageBottom: Math.round(p.bottom),
				workspaceTop: Math.round(w.top),
				bannerFullWidth: s.width >= p.width - 2,
				bannerIcon,
				bannerActions,
				facts,
				hasSeparateGrid: grid !== null,
				hasBackendSchema: schema !== null,
				hasStatusText: /Local|本地/.test(pageText) && /运行中|Running|Ready|活跃/.test(pageText),
				hasCounters: pageText.includes("42") && pageText.includes("128") && pageText.includes("7"),
				hasFailure: maintenance.querySelectorAll("[data-memory-error], .gui-memory-status-note--error").length,
			};
		},
		expect: {
			maintenanceFirst: true,
			bannerFullWidth: true,
			bannerIcon: true,
			bannerActions: { min: 5 },
			hasBackendSchema: true,
			hasStatusText: true,
			hasCounters: true,
			hasSeparateGrid: false,
		},
	},
} satisfies Record<string, GuiScenario>;
