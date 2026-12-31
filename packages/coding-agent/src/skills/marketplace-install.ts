/**
 * skills.marketplace.install / preview —— 能力中心「发现」屏的
 * 来源感知安装与预览（SkillHub zip 直装 + skills.sh 子目录 git 安装 +
 * skills.sh 的 SKILL.md 远程预览）。
 *
 * 背景（2026-09-26 线上实测修复）：
 *
 *   - SkillHub 目录项只暴露主页 `https://api.skillhub.cn/<ns>/<slug>`，
 *     旧 GUI 把它当 git URL 喂给 `skills.install` → git clone 403。
 *     SkillHub 的正道是 `/api/v1/download?slug=…`（302 → 对象存储 zip），
 *     本模块下载并解压后走与 git 安装同一套 resolve/copy 约定。
 *   - skills.sh 的 installUrl 是整个 monorepo（如 `anthropics/skills`），
 *     根目录有几十个子技能，不带 subdir 的 clone 必然命中
 *     "multiple SKILL.md" 歧义错误。skillId 就是仓库内子目录，
 *     必须作为 `subdir` 传给安装器。
 *   - skills.sh 搜索接口（legacy `/api/search`）不返回描述，卡片内容
 *     为空；预览时从 `raw.githubusercontent.com/<repo>/<branch>/<slug>/SKILL.md`
 *     拉正文前段补上（main → master 回退，仅读不执行）。
 *
 * 所有网络调用超时收敛，错误以可读消息跨 RPC 边界抛出。
 */
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { unzipSync } from "fflate";
import { resolveSkillDir, skillTargetName } from "./install";

const FETCH_TIMEOUT_MS = 30_000;
/** Preview bodies are capped — the dialog shows a taste, not the whole file. */
const PREVIEW_MAX_BYTES = 24 * 1024;

export async function fetchBytes(url: string, opts: { signal?: AbortSignal } = {}): Promise<Uint8Array> {
	const ctrl = new AbortController();
	const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
	// A caller signal joins the timeout controller: cancelling the install
	// (state machine) aborts the in-flight download immediately.
	if (opts.signal) {
		const relay = () => ctrl.abort();
		opts.signal.addEventListener("abort", relay, { once: true });
		try {
			return await fetchBytesOnce(url, ctrl.signal);
		} finally {
			opts.signal.removeEventListener("abort", relay);
			clearTimeout(timer);
		}
	}
	try {
		return await fetchBytesOnce(url, ctrl.signal);
	} finally {
		clearTimeout(timer);
	}
}

async function fetchBytesOnce(url: string, signal: AbortSignal): Promise<Uint8Array> {
	const res = await fetch(url, { signal, redirect: "follow" });
	if (!res.ok) throw new Error(`HTTP ${res.status}`);
	return new Uint8Array(await res.arrayBuffer());
}

/** Write zip entries under `root` (zip-slip guarded). Shared by the direct
 *  zip installer and the install state machine's verify stage. Throws a
 *  readable error on garbage bytes. */
export async function extractZipEntries(zip: Uint8Array, root: string): Promise<void> {
	let entries: Record<string, Uint8Array>;
	try {
		entries = unzipSync(zip);
	} catch {
		throw new Error("skillhub download is not a valid zip archive");
	}
	for (const [rel, data] of Object.entries(entries)) {
		const safe = rel.replace(/\\/g, "/").replace(/^\/+/, "");
		if (!safe || safe.split("/").includes("..")) continue;
		const target = path.join(root, safe);
		if (safe.endsWith("/")) continue;
		await mkdir(path.dirname(target), { recursive: true });
		await writeFile(target, data);
	}
}

/** Zip-extract half, exported for offline tests: feed a synthetic archive
 *  (fflate `zipSync`) through the same entry-guard + resolve/copy path.
 *  (The stateful download+install flow lives in marketplace-install-machine.ts.) */
export async function installSkillFromSkillHubZip(
	zip: Uint8Array,
	destRoot: string,
	opts: { name?: string; overwrite?: boolean } = {},
): Promise<{ name: string; dir: string }> {
	const scratch = await mkdtemp(path.join(tmpdir(), "musepi-skillhub-"));
	try {
		const root = path.join(scratch, "zip");
		await extractZipEntries(zip, root);
		const skillDir = resolveSkillDir(root);
		if (!skillDir) {
			throw new Error("skillhub zip has no SKILL.md at its root or a single subdirectory");
		}
		const name = skillTargetName(skillDir, opts.name);
		if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) {
			throw new Error(`derived skill name is not filesystem-safe: "${name}"`);
		}
		const dest = path.join(destRoot, name);
		if (existsSync(dest) && !opts.overwrite) {
			throw new Error(`skill "${name}" already exists (pass overwrite to replace)`);
		}
		await cp(skillDir, dest, { recursive: true });
		return { name, dir: dest };
	} finally {
		await rm(scratch, { recursive: true, force: true }).catch(() => {});
	}
}

const GITHUB_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const DOMAIN_HOST_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(:\d+)?$/i;

function isSafeSegment(value: string): boolean {
	return value.length > 0 && !value.includes("..") && !value.includes("\\") && !value.startsWith("/");
}

/** Extract a single-line or folded YAML frontmatter `description` for preview
 *  overviews when the search index omits descriptions (skills.sh legacy API). */
export function extractFrontmatterDescription(markdown: string): string | undefined {
	const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(markdown);
	if (!match?.[1]) return undefined;
	const lines = match[1].split(/\r?\n/);
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i] ?? "";
		const hit = /^description:\s*(.*)$/.exec(line);
		if (!hit) continue;
		const rest = (hit[1] ?? "").trim();
		if (rest && rest !== "|" && rest !== ">" && rest !== "|-" && rest !== ">-") {
			return rest.replace(/^["']|["']$/g, "").trim() || undefined;
		}
		const block: string[] = [];
		for (let j = i + 1; j < lines.length; j++) {
			const next = lines[j] ?? "";
			if (/^\s+/.test(next)) block.push(next.trim());
			else break;
		}
		return block.join(" ").trim() || undefined;
	}
	return undefined;
}

function skillsShGitHubPaths(repo: string, skillId: string): string[] {
	const encoded = encodeURIComponent(skillId);
	const paths = [
		`${encoded}/SKILL.md`,
		`skills/${encoded}/SKILL.md`,
		`.agents/skills/${encoded}/SKILL.md`,
		`.claude/skills/${encoded}/SKILL.md`,
	];
	// Some monorepos prefix published skillIds with the org token
	// (e.g. `vercel-labs/agent-skills` publishes `vercel-react-best-practices`
	// from `skills/react-best-practices/SKILL.md`).
	const owner = repo.split("/")[0]?.toLowerCase() ?? "";
	const ownerToken = owner.split("-")[0] ?? "";
	const dashIdx = skillId.indexOf("-");
	if (ownerToken && dashIdx > 0 && skillId.slice(0, dashIdx).toLowerCase() === ownerToken) {
		const stripped = encodeURIComponent(skillId.slice(dashIdx + 1));
		if (stripped) {
			paths.push(`skills/${stripped}/SKILL.md`, `${stripped}/SKILL.md`);
		}
	}
	return paths;
}

function toPreviewResult(rawText: string): { content: string; description?: string } {
	const description = extractFrontmatterDescription(rawText);
	const content =
		rawText.length > PREVIEW_MAX_BYTES ? `${rawText.slice(0, PREVIEW_MAX_BYTES)}\n… (truncated)` : rawText;
	return description ? { content, description } : { content };
}

/**
 * skills.sh preview: pull the SKILL.md body straight from the publisher's
 * GitHub repo or well-known skills host (`https://<domain>/.well-known/skills/<id>/SKILL.md`).
 * Read-only text — nothing is cloned or executed. Returns null when no candidate exposes a file.
 */
export async function previewSkillsShSkill(
	repo: string,
	skillId: string,
): Promise<{ content: string; description?: string } | null> {
	const trimmedRepo = repo.trim();
	const trimmedId = skillId.trim();
	if (!trimmedRepo || !isSafeSegment(trimmedId)) return null;

	// Standard Well-Known Skills Discovery host (e.g. open.feishu.cn).
	if (DOMAIN_HOST_RE.test(trimmedRepo)) {
		try {
			const bytes = await fetchBytes(
				`https://${trimmedRepo}/.well-known/skills/${encodeURIComponent(trimmedId)}/SKILL.md`,
			);
			const text = new TextDecoder().decode(bytes);
			if (text.trim()) return toPreviewResult(text);
		} catch {
			return null;
		}
		return null;
	}

	if (!GITHUB_REPO_RE.test(trimmedRepo)) return null;
	const base = `https://raw.githubusercontent.com/${trimmedRepo}`;
	const candidates = skillsShGitHubPaths(trimmedRepo, trimmedId);
	for (const branch of ["main", "master"]) {
		for (const rel of candidates) {
			try {
				const bytes = await fetchBytes(`${base}/${branch}/${rel}`);
				const text = new TextDecoder().decode(bytes);
				if (!text.trim()) continue;
				return toPreviewResult(text);
			} catch {
				// try the next candidate path/branch
			}
		}
	}
	return null;
}
