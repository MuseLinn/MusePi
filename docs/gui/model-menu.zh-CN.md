---
layout: default
title: 模型菜单与供应商选择器
status: living
summary: 模型标识、输入卡上的单一触发点、筛选 rail、菜单内的思考档位阶梯，以及自定义供应商的拉取表单。
scope:
  - packages/client/ui-composer/src/composer/ModelSelector.tsx
  - packages/client-core/src/components/model-brand-icon.tsx
  - packages/client/ui-composer/src/composer/avatar-presets.tsx
  - apps/desktop/src/styles
lang: zh-CN
---

# 模型菜单与供应商选择器

[English](model-menu.md) | 中文

> 本文拥有产品里「怎么选一个模型」：标识、菜单的形状与动效，以及添加模型的自定义供应商表单。模型加载、角色解析与凭据顺序属于 `docs/models.md`；组件目录属于 `docs/gui/components.md`。

## 模型菜单

- **模型标识 = `provider/id`**，绝不是裸 id——两个供应商可能暴露同一个裸 id（opencode-go / opencode-zen 都发 `deepseek-v4-flash`）：收藏（`musepi-gui-fav-models`）、DEFAULT 钉住项（`modelRoles.default`）、选中状态与角色行赋值全部按 `provider/id` 索引（旧裸 id 条目兼容匹配，并在切换时清理）；`session.setModel` 携带 `provider`，daemon 才能精确解析（daemon 侧已补供应商限定查找）。
- **输入卡与欢迎页的模型菜单行** = 模型名 + 供应商徽章 + 收藏星标 + **DEFAULT 钉住项**（靶心图标，当前默认填实）——点该钉写入 `modelRoles.default`（与设置页 DEFAULT 角色同一个键，两侧一致）；菜单固定 480px 宽、420px 高，窄窗口时夹到 `calc(100vw - 24px)`。
- **单一触发点，一个菜单（ds-bot 对等）**：输入卡与欢迎页的胶囊是**一个**按钮——品牌图标 + 模型名 + 作为安静尾部读数的思考档位（`gui-model-capsule-level`，不是控件）。档位在模型菜单**内部**选：`ThinkingSection` 把 agent-island 阶梯（`LadderSlider`，模型真实 efforts 每一档一个点，含 `off` 与 `auto`，超出模型上限的档位画成空心）放在模型列表下方、**一张内嵌卡上**：弹窗表面是 `--radius-xl` 加 4px 边衬，所以这张卡取 `--radius-lg`（12 − 4）并与托着它的卡同心——和输入卡用的是同一套外壳/内框配方。整宽的 `border-top` 色带读成强行接在列表下方并另起一节；内凹卡读成菜单自己的材质，因为档位是同一个决定的另一半。一个决定给两个按钮，会让用户猜档位归哪个管；模型行选**跑什么**，它下面的阶梯选**跑多用力**。`efforts` 缺失或为空时不渲染阶梯也不渲染分隔。Bot 的选择器（设置对话框与右侧管理面板里的 `BotChoicePicker`）把同一条 ladder 放在模型字段下方的面板上（`BotThinkingRow`，W435），不再塞进弹窗列表——这正是 DS Bot 内联模型菜单给滑块的座位：列表只负责选**跑什么**，档位（`provider/id:level`）就在旁边一直可见。本地引擎绑定时档位保存在身份单独的 `effort` 字段，`useModelLadder` 用 `local:<engine>[/<model>]` 选择器请求 `models.detail`；该行显示「引擎默认」档加上引擎 ACP 声明的 efforts（不伪造 `auto`），`models.detail` 没有 efforts 时整行隐藏。输入卡框宽度不足时，模型标签与档位一起收成品牌图标（`@container` 查询 `.gui-composer-frame`，180ms 淡出，`gui-motion-off` 下即时）；胶囊先缩，底排才换行，所以拥挤的动作行既不挤掉它也不把控件推到第二行。悬停高亮贴合胶囊。零新 RPC：`models.detail` / `session.thinkingInfo` 提供阶梯（本地选择器由引擎会话按需回答），`getSupportedEfforts` 语义不变。
- **筛选 rail（magpie 对等）**：菜单主体是列表旁的一条 rail，几何照参考实现——43px 宽的一列、31px 方块、3px 间隙，一个同样尺寸的移动滑块，原生滚动条隐藏因为只有那个滑块该动。每个 rail 项只是一个标记，没有别的：网格（全部模型）、星标（收藏）、24px 分隔，然后每个供应商一个品牌标记。名字来自 rail 自己画的提示（固定在图标旁，靠窗口边缘时翻到左侧，首次悬停 450ms、之后同组即时，rail 滚动时隐藏）——绝不用原生 title，它会落在指针下方并盖住下面那个图标。悬停涂满整行，按下缩到 .94，激活行的标记以与滑块相同的 220ms 曲线放大 4%。切换筛选时列表**交叉**：75ms 朝选中项离开的方向淡出，透明状态下换行，190ms 从它到达的那一侧淡入（`gui-motion-off` / 减弱动效下即时）。它一次只列一组，所以不会出现重复的可见行。收藏是**快捷方式**而不是排他视图：钉住的模型仍然留在它的供应商组里。收藏筛选只列收藏（不重排供应商）；最近列表仍是快捷方式，不在供应商下重复。内联插槽（agent 标签）不渲染 rail；Bot 模型选择器用自己的 agent 分类 rail 复用同一套契约（见下一条）。rail 内的 ↑↓ 移动 rail 焦点，不干扰列表的键盘高亮。
- **Bot 模型选择器的 agent 分类 rail（W549）**：Bot 设置与右侧 Bot 管理面板共用的模型字段（`BotChoicePicker` 的 rail 模式）把原先的 `Segmented` 双标签 + 可展开本地引擎分组，改成 workbench 式左侧分类 rail + 右侧列表。rail 顺序：顶部内置引擎（与全部模型席位同一个 `apps-2-ai` 图标）、24px 分隔线、随后每个本地 agent 引擎一项（沿用现有 `BotEngineBadge` 标记；状态点区分已登录 / 未登录 / 未检测到或登录态未知；悬停/聚焦提示显示完整引擎名；未检测到的引擎也能选中查看状态）。选中分类驱动右侧：引擎名 + 状态/提示行组成的 header、搜索框、列表。内置分类保留继承/默认行（「跟随默认 · …」）及按供应商分组的内置模型；本地分类直接列出 CLI 默认行（`local:<engine>`）和该引擎的模型（`local:<engine>/<model>`），命名账号仍作为嵌套分组；未检测到或无驱动的行置灰禁用。搜索限定在当前分类内（沿用原 tab 内搜索；切换分类会清空查询，避免旧关键词遮住新分类的行）。键盘：列表 ↑↓ / Enter / Escape 不变；搜索框内 ←/→ 切换分类（rail 获得焦点时按当前聚焦项切换，rail 内 ↑↓ 移动焦点），用 `aria-keyshortcuts` 与 header 可见的 `← →` 提示写明。stored value 继续钉在列表顶部，但只在其所属分类内钉住（内置值不会出现在本地引擎下，反之亦然）；trigger 文案、effort 尾部读数、disabled/busy 触发按钮、W530 引擎切换确认框与 effort ladder 逻辑均不变。「本地 Agent 设置」footer 与本地提示只在本地分类出现。弹层宽度为 `min(440px, calc(100vw - 24px))`（360px 视口下为 336px）；右侧标签与引擎 header 折行而不被裁切；只有列表滚动。其他字段（preset/template/permission/codeMode/computerLevel）继续使用原扁平选择器，不受影响。
- **内置分类的供应商筛选（W560）**：仅在「内置引擎」分类内、搜索框上方增加一条紧凑可横向滚动的品牌 chip 行（`role="radiogroup"`、roving `tabindex`、←/→/Home/End 选中并移动焦点）：`全部` + 按内置目录首次出现顺序（用 `provider/modelId` 前缀分组）的每个供应商一个 chip，含 workbench 的 `ModelBrandIcon`、名称与计数。点 chip 按供应商过滤目录行；搜索与筛选叠加，切换 chip 保留关键词；点 `全部` 一键恢复完整目录。继承行在任何供应商视图下都可选；仅被供应商筛选隐藏的已存模型不会被误当成缺失去置顶，而真正从目录删除的值仍在内置分类内置顶；切换分类或重新打开会重置为「全部」；本地分类不显示该行。`BotEngineBadge` 的内置引擎图标改用 `@lobehub/icons` Mono（详见 `docs/bot-lane.zh-CN.md`）。
- **一个菜单，一个宽度**：卡片是 `width: 480px`（夹到 `calc(100vw - 24px)`），绝不用 `min-width`/`max-width`。作为定宽弹窗的 flex 子项，更窄的组曾把整张卡拉窄，于是切换 rail 让搜索框跳动、行重新截断。固定宽度把「换筛选」变成「换内容」。高度同理固定 420px：用 `max-height` 时搜索框与列表会因滚动条和行加载状态重新测量，贴底弹窗肉眼可见地跳。
- **两个滚动区都羽化，且渐变是按实测画的**：rail 与列表都带 `gui-fade-scroll` 并用 `useScrollShadow` 订阅，各自在自己溢出的那条边淡化内容——行中间硬切会读成列表被截断而不是还能继续，而供应商多于菜单行数时 rail 立刻溢出。移动滑块的两个轴偏移、尺寸与行程都取自激活行（`offsetLeft`/`offsetTop`/`offsetWidth`/`offsetHeight`），绝不用带 padding 的常量：rail 的 padding、分隔线与隐藏的滚动条槽都会移动内容盒，写死的 `left: 5px` 让渐变每个标记都偏 3px。
- **行随滚动增长，没有「显示更多」按钮**：列表先挂 `MODEL_LIST_INITIAL_ROWS` 行供应商，之后每次读到距末尾 `LIST_GROW_AT_PX` 以内就加 `MODEL_LIST_GROWTH_ROWS` 行。滚动**就是**在要更多；列表中间的按钮会读成需要用户操作的折叠，而在 400 个模型的目录里它永远停在行与阶梯之间。收藏与最近总是整份渲染（它们是用户钉的、通常很少，且收藏区拥有必须看到整组的拖拽排序）。
- **会缓动的折叠，以及一个无法被锁死的筛选**：折叠一个分组时对它做高度动画（240ms，`cubic-bezier(.22,1,.36,1)`）——分组的行在折叠期间**保持挂载**，因为决定挂载多少行的预算绝不能同时决定可见性：在开始折叠的同一帧里把它清零，会让 `Reveal` 无处可测、过渡跑成 `0 → 0`（一次突跳）。可见性归折叠，不归行预算。在 rail 上选中一个供应商是「要**看**它的模型」的请求，所以先前记录的折叠不得拦截它：筛选视图总是显示行，且其表头保持隐藏（已经没东西可折，rail 也已经说了供应商名）。此前，在全模型列表里折起的供应商在 rail 上被选中时会显示**空**列表，而表头——它唯一的控件——也被隐藏了。
- **一个内衬里的一个圆角家族**：弹窗圆角 `xl`（12），它托着的每个表面在其 4px 边衬内圆角 `lg`（8）——就是输入卡自己 16 → 12 的那一步，下阶梯一级。规则就这一条：只有一个内衬时，两个子角不可能对弧线起点有分歧，而那正是读成「这些角和输入卡不匹配」的原因。搜索框曾是唯一 12px 内衬的子项（在边衬之上又加 8px margin）却仍按 8 圆角，所以它的弧线起点与正下方的行不同。表头、行与快捷键页脚也只共用**一条** 8px 文字基线——三种不同内衬（10 / 8 / 12）把说明、模型名与提示放到了三条竖线上。
- **供应商组内一行一个模型，供应商未知时两行**：供应商组的一行是 `品牌图标 · 名称 · 能力图标 · 上下文 · 钉/星标/对勾`，34px 高、7px 圆角，列表在自己的盒子里绘制（`contain: paint`）。快捷区（收藏、最近）**混合**供应商，所以它的行多一行低饱和的供应商名（10.5px/12px，`--color-text-faint`）并长到 42px：两个供应商可能同名同品牌标记（`agnes` / `agnes-global`），光看标记分不开。供应商组里重复表头的供应商芯片已去掉（标记与激活的 rail 行已经说了），「文本输入」图标已去掉（每个聊天模型都有），星标/靶心各是一个雪碧图标而不是两层填充擦除。列表的滚动条是主题 faint/muted 色里的细圆滑块，不是系统箭头加轨道——磨砂卡旁一段脚本化的沟槽读成第二块面板。
- **模型品牌图标（`@lobehub/icons`，MIT）**：胶囊左段与菜单行按 `provider` 渲染品牌 logo（Mono 单色变体，`size 14`；`model-brand-icon.tsx` 内联 24 项供应商→图标映射 + modelId 子串回退）；未知供应商回退到 oc-icons 的 `ai-agent`；深层导入（`@lobehub/icons/es/<Brand>`）保证 tree-shaking 只打包用到的品牌。
- **角色思考档位是动态的**：角色行的思考选择渲染 `resolvedRoleModels[role].efforts`（daemon `getSupportedEfforts`；不支持思考的模型为空）——绝不是固定的七档；每次角色模型变更都走 `applyRoleModels`（成功后重新拉 resolvedRoleModels），所以「自动选择」推导出的行与档位列表立刻刷新。
- **供应商设置动作跟随真实鉴权方式**：浏览器/设备授权的供应商提供 Login，仅支持 API key 的供应商只给一个 Import API key 动作，而不是通往同一个提示的两条路径。设置与首次引导共用这条规则。导入失败仍留在对话框里可见。

## 为自定义供应商拉取可用模型

- **配置界面的形状**：添加自定义供应商是一个**经过设计的对话框**（DialogFrame，`gui-dialog--settings`），从「自定义供应商」标签内的「添加自定义供应商」打开——**不是一个独立标签**（用户反馈：添加自定义供应商属于一个设计好的对话框；旧的添加标签已移除）。填好 Base URL 与 API 协议（openai-completions / openai-responses）后按「拉取可用模型」——**只有 OpenAI 兼容协议能查询**：anthropic-messages / google-generative-ai 不暴露可读的模型列表；错误会引导手动录入（discover-models 理念：配置期对草稿做一次性查询，不往任何地方写入）。**引导页（OnboardingOverlay ProviderSetup）的自定义表单提供同样的「拉取可用模型」**——不用手打模型 id。
- **查询即草稿**：RPC 参数 = 表单当前值（baseUrl/api/apiKey/供应商名）；**apiKey 只服务这一次查询——daemon 从不持久化它**；没有 baseUrl 时按钮禁用并带悬停提示「先填 Base URL」。
- **候选对话框**（DialogFrame，常驻挂载，由 `candidates !== null` 驱动，嵌套在配置对话框内）：复选列表（id + 名称，按端点顺序）+ 全选/取消全选（全选时显示「取消全选」）+ 「添加所选」；采纳的候选并入表单的模型列表（`adopted`），每行可删；错误（协议不支持/401/404/端点没有模型）显示在按钮下方行内，绝不用对话框。
- **提交语义**：`models.add` 的 models 数组 = 采纳列表与手动输入的单条合并（modelId/modelName/compactionModel）；校验改为「供应商名、Base URL、至少一个模型必填」——单条与采纳列表满足其一即可。
- **成功反馈**：保存后关闭对话框回到「自定义供应商」标签，在添加按钮原位置短暂显示「供应商已添加」（2.5s 后消失）；引导页显示已添加的卡。
