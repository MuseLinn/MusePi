# Changelog Fragments (`changelog.d/`)

PR 和并行开发不要直接修改 `packages/coding-agent/CHANGELOG.musepi.md` 的 `## [Unreleased]` 段落，而是在本目录下新增一个独立的 `.md` 碎片文件（例如 `changelog.d/fix-foo.md`），避免多个 PR 之间产生合并冲突或重复条目。

发版时，`scripts/release.ts` 会自动：

1. 校验并收集 `changelog.d/*.md` 碎片，按分类归并进 `CHANGELOG.musepi.md` 的 `## [Unreleased]`；
2. 删除已归并的碎片文件；
3. 在主文件超过 1 MB 预算时，自动把最旧的已发布版本原样归档到 `CHANGELOG.archive.md`；
4. 重新生成精简版 `packages/coding-agent/CHANGELOG.recent.md`（最近 10 个版本，随客户端与 npm 包分发）。

## 碎片格式

```markdown
---
category: 新功能 # 新功能 | 改进 | 修复
---

- **中文标题**：面向用户的中文说明。
  - EN: English title: user-facing English description.
```

- `category` 支持 `新功能` / `改进` / `修复`（也兼容英文别名 `added` / `improved` / `changed` / `fixed`）。
- **一件事一条要点**：每条独立的改动拆成单独的 `- **短标题**：1~2 句说明。`（不要把多件无关事项揉进同一条长要点），并紧跟一行缩进的 `  - EN: Short title: ...` 完整英文翻译（Release 页会自动把英文冒号前的短标题加粗，最长 160 字符）。
- 标题遵循用户视角写作规范，避免写入内部流程词或 PR 来源（详见 `.agents/rules/release.md`）。

## 本地校验

```bash
bun scripts/changelog-fragments.ts --check
```

该检查已接入 `bun run check:tools`。
