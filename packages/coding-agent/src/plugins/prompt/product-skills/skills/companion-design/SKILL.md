---
name: companion-design
version: 1.0.0
description: 为 MusePi 的伙伴（桌面宠物/输入框宠物）设计多状态矢量形象：用可编辑的 SVG 状态源 + pet.json 写成待用户试穿的应用内候选。触发：用户要求“用 Agent 设计/生成/改一个伙伴、宠物、桌宠、吉祥物形象”“设计 companion / mascot / pet”。
---

# Companion Design（Agent 设计伙伴）

你负责把用户对伙伴形象的想法做成**可再编辑的多状态 SVG 包**，写进 MusePi 的暂存目录，交给用户在「设置 → 迷你界面和伙伴 → Agent 设计」里试穿、确认应用。**你只提案，不自动替换当前伙伴。**

## 输出位置与边界

- 只能写暂存目录：`<agentDir>/companion-designs/<slug>/`（通常为 `~/.musepi/agent/companion-designs/`；若会话环境给出 `PI_CODING_AGENT_DIR`，用它下面的 `companion-designs/`）。
- 一个设计一个目录，目录名就是 `slug`（同时也是 `pet.json` 的 `id`）：小写字母/数字/`_`/`-`，以字母或数字开头，最长 64；不能是 Windows 保留名（`con`、`prn`、`aux`、`nul`、`com1`…`lpt9`）。
- 目录里放 `pet.json` 和状态 SVG 文件（如 `idle.svg`、`working.svg`、`waiting.svg`、`failed.svg`）。
- **不要**写 `localStorage` / `musepi-gui-pet-*`，不要调用桌面内部 API，不要改当前伙伴或其它用户文件，不要把资源发布到网络。完成后只告诉用户在设置页刷新候选、试穿并确认应用。

## 包格式

`pet.json`：

```json
{
  "schemaVersion": 1,
  "id": "moss-fox",
  "name": "Moss Fox",
  "description": "A calm moss-green fox for focus sessions",
  "format": "svgset",
  "width": 256,
  "height": 256,
  "states": {
    "idle": "idle.svg",
    "working": "working.svg",
    "waiting": "waiting.svg",
    "failed": "failed.svg"
  }
}
```

- `format` 必须是 `"svgset"`；`states.idle` 必需；可选状态键固定为 `working`、`waiting`、`failed`、`running_left`、`running_right`、`idle_random_1`、`idle_random_2`（最多 8 个）。缺少某状态时，运行时回退到 `idle`。
- 所有状态建议使用同一 `viewBox` 与宽高比（默认 256×256 或 512×512，最大边长 2048）；方形在输入框、头像、胶囊与桌面宠物里最稳。
- `idle` 是默认脸；`working` 用于工作/写码/传输，`waiting` 用于等待用户确认，`failed` 用于失败/告警，`running_left`/`running_right` 用于拖动方向；`idle_random_1/2` 可做待机小动作。
- 其它 31 个会话情绪仍由 MusePi 通用运动/特效层驱动，不需要为每个情绪单独画图。

## 设计流程

1. **先写简短设计 brief**（也放进 SVG 顶部的 `<!-- BRIEF: ... -->` 注释，方便用户之后在同一会话里让你局部修改）：角色是什么、配色 3–5 个十六进制色、轮廓/眼睛/标志性配饰、四个情绪如何用同一身份表达。
2. **画可编辑的 SVG 源**：在 `idle.svg` 里用语义分组 `<g id="body">`、`<g id="face">`、`<g id="eyes">`、`<g id="accessory">`，方便用户说“眼睛大一点/尾巴改成绿色”时只改目标组，不用重画整张。其余状态复用同一骨架，只改表情/姿态/配色。
3. **只用安全子集**（导入与 daemon 会拒绝其它内容）：
   - 允许元素：`svg g path rect circle ellipse line polyline polygon text tspan textPath title desc defs linearGradient radialGradient stop clipPath mask symbol use pattern marker filter feGaussianBlur feOffset feDropShadow feColorMatrix feBlend feComposite feFlood feMerge feMergeNode`。
   - 允许渐变/剪切/`<use href="#id">` 同文档引用；**禁止** `script`、`foreignObject`、`iframe`、`object`、`embed`、`image`、`style` 元素、动画/SMIL 元素、事件属性（`on*`）、`javascript:`、`data:`、外链 `href`/`xlink:href`、`url(...)` 外链、`<style>` 的 `@import`/`url()`、`<!DOCTYPE`/实体声明。
   - 内联 `style` 属性里不能出现 `url(`；渐变请用 `fill="url(#grad)"`。
   - 单状态 SVG 文本 ≤256KB；整包原始文本 ≤1MB；宽高与 `viewBox` 1–2048；元素 ≤5000；路径指令 ≤200000。
4. **生成/校验 `pet.json`**：运行随技能提供的确定性脚本（位于本技能目录的 `scripts/pack-companion-design.mjs`）：

```bash
node <skill-dir>/scripts/pack-companion-design.mjs <design-dir> \
  --id moss-fox --name "Moss Fox" --description "A calm moss-green fox for focus sessions" \
  --width 256 --height 256
```

脚本会校验每个 SVG 与限制、按固定顺序写入 `pet.json` 并打印摘要。只校验已有 `pet.json` 时加 `--check`。若报错，修正对应 SVG/字段后重跑，直到退出码为 0。

5. **交付说明**：告诉用户设计名、目录、包含的状态（例如 idle/working/waiting/failed）、设计要点，并提醒在「设置 → 迷你界面和伙伴 → Agent 设计」里刷新候选 → 点状态试穿 → 确认应用（可撤销一次）。

## 迭代与局部修改

- 用户要求修改时，只改对应状态文件里的相关分组，保留其它分组与 `id`；重新运行脚本（必要时加 `--check`）。同一 `slug` 会覆盖候选，用户在设置页刷新后看到更新。
- 不要删除用户的当前伙伴或已安装副本；暂存目录由用户决定保留或清理。
- 若使用 `generate_image` 等位图工具得到的参考图，只能作为你自己的构图参考，最终交付仍应是本技能要求的可编辑 SVG 源；不要把位图塞进 SVG（`<image>` 会被拒绝）。

## 像素宠物 JSON（`像素宠物` 类别直接导入）

当用户明确要求**像素宠物**（而非矢量 SVG）时，直接输出一个合法的 ```` ```json ```` 代码块供用户在「设置 → 伙伴 → 像素宠物 → 粘贴 JSON」中一键导入（不需要写磁盘）：

```json
{
  "id": "custom-warm-cat",
  "name": "暖耳猫",
  "description": "戴着暖金耳机的圆润像素小猫。",
  "width": 16,
  "height": 14,
  "palette": { "d": "#242220", "g": "#e5b44a", "e": "#fff9ec" },
  "frames": {
    "idle": ["...恰好 14 行、每行恰好 16 字符..."],
    "working": ["..."],
    "happy": ["..."],
    "sleep": ["..."]
  }
}
```

- 风格优先采用简洁清晰的零描边像素方块语法（2–3 个主色 + 柔和暗部色 + `1x2` 竖瞳），`.` 表示透明像素，调色板 key 限单字符、颜色限 `#rgb` / `#rrggbb`。
- 交付前务必核对每帧行数等于 `height`、每行长度等于 `width`、所有非 `.` 字符都存在于 `palette`。
