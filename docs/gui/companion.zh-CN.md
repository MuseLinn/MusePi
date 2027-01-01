---
layout: default
title: 伙伴契约
status: living
summary: 伙伴的形象身份、尺寸、渲染、交互轴、两个窗口、气泡与快捷胶囊。
scope:
  - packages/client/ui-composer/src/composer/CompanionArt.tsx
  - apps/desktop/src/pet-main.tsx
  - apps/desktop/src/bubbles-main.tsx
  - packages/client-core/src/lib/companion.ts
  - packages/client-core/src/lib/companion-face.ts
  - packages/client-core/src/lib/companion-decor.ts
  - packages/client-core/src/lib/companion-motion.ts
  - packages/client-core/src/lib/companion-palette.ts
  - apps/desktop/src/styles/pet-window.css
  - apps/desktop/electron/pet-package.cjs
lang: zh-CN
---

# 伙伴契约

[English](companion.md) | 中文

> 本文拥有伙伴：画什么、怎么定尺寸、什么能装饰它、它怎么反应，以及它住的那两个窗口。全部用现在时陈述当前行为。决定与被否决的备选方案在 `docs/adr/`；用户可见的变化在 `CHANGELOG.musepi.md`。
>
> 本文不拥有它停靠的输入卡周边与语音输入（`docs/gui/design.md`）、组件与 token 目录（`docs/gui/components.md`）、复现这些契约的 Electron 进程陷阱（`docs/gui/implementation.md` §5），以及伙伴以外表面的应用内通知栈（`docs/gui/notifications.md`）。

## 1. 身份与默认形象

**默认形象是内置球体品牌伙伴。** `DEFAULT_COMPANION_ART_ID = BUILTIN_VECTOR_ART_ID`（`musepi-note-bot`），即 `CompanionArt.tsx` 内置分支里手绘的那个球体——`.gui-pet-svg__shell` 加上 `lib/companion-face.ts` 的各层（眼动、眨眼、31 种状态情绪）、`lib/companion-decor.ts` 的配饰，以及 `companion-gesture` 按压/拖拽装置。那张脸 `happy` 状态的光环同时也是应用与站点标识的图形。设置页与引导页把它列在第一位，其后是所有 Petdex 精灵表预设；显式保存过的选择永远优先，无法识别的 id 回落到球体。

`ThinkingOrb` **不是**伙伴。它保持为智能体头像与顶栏活动指示器。

## 2. 三种绘制模式

伙伴始终只保存一个当前选择 id，`CompanionArtFormat = "vector" | "pixel" | "sprite"` 由它推导——`artFormatForPackage` 把 `pixel:` id 映射到 pixel（经 RLE SVG 编译为 `format:"svgset"` 并禁用平滑，由 `AnimatedPixelPet` 在整数像素网格上驱动多帧动画），把 `format:"svg"` 映射到 vector，把 sheet/atlas 映射到 sprite，内置球体是 vector。设置页与引导页先选模式，网格只显示该模式下的形象；pixel 默认选中 MusePi 品牌像素精灵 `pixel:musepi`（缪灵，呼应应用标志的暖金极简双色精灵，工作与开心时飘出琥珀金 `♪` 音符），并提供包括 `pixel:deepy`（钴蓝白肚像素小鲸，概念源自 `wp3171216237/dsh-TUI`，MIT 协议）在内的 6 个内置形象与保存在 `musepi-gui-pixel-pets` 的用户自定义宠物（支持在线绘制、本地参考图经 `quantizeRgbaGridToPixelPet` 提炼为 16×14 极简草稿，或通过内置同源双色 `1×2` 竖瞳规范与可选参考图重绘说明的 `buildPixelPetDesignPrompt` / `parsePixelPetFromText` 在 MusePi 会话中创建并粘贴 JSON 导入）。设置 → 伙伴顶部提供实时动态预览舞台（`待机` / `工作中` / `开心` / `休眠` 状态切换），并保持 `1%` 尺寸滑块步进。精灵表导入只在 sprite 下出现，vector 下列出内置球体与 SVG 导入。切换模式会恢复该模式上一次的选择（`musepi-gui-pet-vector-id` / `musepi-gui-pet-pixel-id` / `musepi-gui-pet-sprite-id`），而 `musepi-gui-pet-id` 始终是唯一的当前选择。非持久化手势轴微反应（`punct` / `send` / `complete` / `copy`，由 `musepi-gui-pet-micro-reactions` 控制）通过 `data-micro-reaction` 驱动，不写入情绪状态，也不增加任何底部阴影或地面发光；`musepi-gui-pet-subagent-minis` 控制可选的动态 `SubagentMiniPets` 子代理迷你伴随组件。

## 3. 预置

十个内置 Petdex 预置在 `BUILTIN_SPRITE_PRESETS`（`src/lib/companion.ts`），sprite 在 `public/pets/`：768×936 的图集是 8×9 网格、每帧 96×104，源自 BitFun MIT。设置页网格按 **导入 → 预置** 分组；一张卡是静止帧缩略图（`zoom: 0.66`，不会裁掉形变动画）加名称与截断到两行的描述。选中的卡有 accent 描边与 14px 对勾——`gui-pet-card__check` 必须显式给宽高，因为 `Icon` 组件没有默认尺寸，省略时会渲染成 219px。

**选择行。** `.gui-pet-trigger` 显示当前伙伴缩略图、名称与展开时翻转的箭头；预览缩略图用 `zoom: 0.55`。删除按钮只出现在导入卡上、hover 时显示，`stopPropagation` 阻止它触发选中。

## 4. 渲染形态

`.gui-petdex-sprite` 必须 `image-rendering: pixelated`。帧循环与每种情绪一个形变动画同时跑在同一个元素上（不同属性不冲突）：`SPRITE_MOOD_ANIM` 给出 rest 2.4s + 呼吸、working 1.16s + 工作摆动、hover 1.44s + 抬升、dragging 0.96s + 扭动。情绪行映射为 rest=0/hover=1/dragging=2/error=5/waiting=6/working=7/analyzing=8。

内置球体**不用** Petdex 的 hover 与 dragging 行，也不做方向镜像：指针速度驱动另一套连续手势装置，负责倾斜、拉伸、抬升与阻尼落地。这套装置与会话授权的动效、交互表情与眼动组合在一起。

## 5. 显式状态图集

导入的 `format:"atlas"` 包声明自己的帧几何与命名行，不再被硬套进旧版 8×9 网格。标准行是 `idle`、`running_left`、`running_right`、`working`、`waiting`、`failed`、`idle_random_1` 与 `idle_random_2`；额外的命名行是桌面双击播放的一次性动作，不替换任何标准状态。拖拽采用包内授权的方向而不是再镜像一次，闲时动作播完回到当前会话行，指针、睡眠与会话状态保持优先。包还可以提供一套低饱和气泡色板；只有在三个六位十六进制颜色、且前景/背景对比度至少 4.5:1 时才使用，而 error 与 question 的语义和默认玻璃几何仍归应用所有。

**用户 SVG 导入就是一个单帧 petdex 包**（`PetdexPackage.format: "svg"`）：渲染端选文件（≤512KB）先过共享白名单消毒器（`@musepi/pi-utils/svg-sanitize`：严格 XML；拒绝 script/foreignObject/事件属性/外链 href/url()/style/DOCTYPE；尺寸 1–2048 与元素/路径预算），存为 `format:"svg"`、`rows:[1]`、`contentH = height`（宽高来自属性或 viewBox）；预设网格、触发行、输入卡与桌面伙伴仍走既有 `SpriteSheetArt` 路径，`backgroundPosition` 固定 `0 0`。被拒绝时显示本地化错误且不碰当前伙伴；`saveSpritePackages` 传播配额错误，失败不切换选择。状态轴与形状无关，导入的 SVG 伙伴继承 31 态运动、特效与点阵/字形散形。

### 5.1 多状态 SVG 集与 Agent 设计（W556）

`format:"svgset"`带消毒后的`svgStates` data URL（`idle`必需；可选`working/waiting/failed/running_left/running_right/idle_random_1/idle_random_2`，最多 8 个）。`resolveSvgSetState`沿用图集回退并让 31 态轴优先于 mood；`CompanionCapsule`/`PetCapsule`透传`state`，让桌面伙伴、胶囊与输入卡选同一张脸。`artFormatForPackage`归为 vector；`spritesheet`存 idle。

Agent 设计是不可信提案：内置`companion-design`技能（`pack-companion-design.mjs`）只把可编辑 SVG 与校验过的`pet.json`写到`<agentDir>/companion-designs/<slug>/`，绝不写 localStorage 或当前伙伴。daemon `CompanionDesignService`（`companion.designList`/`designRead`）拒绝非法 slug/Windows 保留名、符号链接/路径逃逸与超限文件（32KB/256KB/1MB），重新消毒 SVG 并按 slug 报错。设置 → 迷你界面和伙伴 → Agent 设计提供逐状态试穿、可复制提示词、替换前一次确认、可见错误与撤销；应用时宿主写入`provenance.source:"agent"`并保留上一份快照。

**吸收字面值，不靠神似。** 运动表、dash 飞行公式与 settle 时序都携带源站的字面值，逐字对照反解出的引擎（注释完整）核对，并由测试钉住。语义相似的摆动并排比较时就是另一种运动；只有相同的数字才让伙伴属于同一个运动物种。

## 6. 尺寸

**一个盒子，两种尺寸来源，而关键的那个数永远由宿主提供**（`gui-pet.css`）：

- `width` 主导 → `.gui-composer-pet`（容器 clamp），高度由 `aspect-ratio`（`--gui-pet-ratio`，即 SVG 自身的 `VIEW_W / VIEW_H`）推导。
- `--gui-pet-height` 让高度主导 → `.gui-pet--h` 宿主，即 `.gui-avatar-pet`（调用点传 `--gui-pet-size`：工具栏与顶栏 20、聊天 64）与 `.pet-window__pet`（由大小偏好传入 `scale`）。
- `--gui-pet-fallback`（旧的 `size` prop，改为自定义属性透传）是宿主既不给宽也不给高时的兜底，所以吉祥物永远不会塌成 0。

**调用点绝不可以在 `.gui-pet` 上写真实的 `width`**，因为内联样式压过所有样式表规则，会静默废掉容器 clamp。当某条样式规则看上去没生效时，先查内联声明，再回头调规则。

`CompanionAvatar`（聊天头像）采用高度主导还有第二个原因：转录网格为助手头像预留了 **40px 槽**，一个游移的内联 64px 会溢出布局为它留出的那一列。固定尺寸的槽就由槽来定尺寸。

**尺寸归一化**（`SPRITE_CONTENT_TARGET_H = 100`，`k = 100/contentH`）：所有 Petdex 伙伴按 rest 行内容高度统一渲染，因为导入包帧尺寸各不相同（哆啦A梦 192×208 对内置 96×104），不归一化就会整体放大一倍且投影溢出画布。`contentH` 的来源：内置用实测写死的 `BUILTIN_SPRITE_PRESETS.contentH`，导入包在导入时由 `measureSpriteSheet()` / `measureSpriteAtlas()` 量，旧包由 `migratePetdexContent()` 在 `useCompanionArt` 挂载时自动回填。

**大小滑杆**（设置 → 伙伴，`COMPANION_SCALE_KEY` = `musepi-gui-pet-scale`，60–150%，默认 100）在归一化之上相乘，步进为 **1%**，与 `petScale()`/`setPetScale()` 存取并夹取的整数百分比一致——5% 的步进会让标签与实际存储值错开。桌面伙伴窗口通过主窗口桥 `pet-activity {scale}` 收到缩放值，因为跨窗口 localStorage 不可靠；输入卡里的伙伴直接读配置。

**停靠球保留清晰的响应式盒子**：`--gui-composer-pet-size` 默认是 `clamp(48px, 5.2cqw + 30px, 64px)`，在 ≤380px 时保持 46px——即完整面部门槛——而不进入 `--micro` 变体。矢量形象填满那个盒子的 100% 而不是保留兜底尺寸，所以画面与可点击包裹层一起缩放。宿主仍然只覆盖 `--gui-composer-pet-size`，不从 JS 指派像素几何。

**`CompanionArtBox` 是共享包裹层**：`.gui-pet-svg` 自身没有尺寸规则，所以任何不带 `.gui-pet` 包裹就渲染 sprite 的调用点都会塌成 0。包裹层用导出的 `COMPANION_ART_BOX_RATIO` 发布 `--gui-pet-ratio`，样式表里的字面值只作水合前的兜底。

## 7. 装饰与配饰

**默认没有任何装饰在画。** 地平面、落地投影、悬浮辉光与头顶信标全都不存在，它们的 CSS 也一并删掉了：地面层描述的是一个悬浮在地平面之上的身体，而伙伴是停在输入框边缘的，那里没有地面，于是它们溢进缝隙里读成一道金色污迹；信标在任何输入卡尺寸下都落在不足一个像素里，读成一颗孤立的金点。不要以「默认关闭」的开关形式把它们加回来——它们在停靠语境下是错的，不只是可选项。

光泽是唯一在每种语境下都正确的装饰——它让一个平涂的深色圆读成一颗受光的球——所以它是**可关闭的开关**；关掉时 `.gui-pet-svg--flat` 只隐藏明暗（`__gloss`、`__gloss-dot`、`__sweep`），壳渐变、轨道环、边缘光与白脸全部保留。

**配饰是 pick-one 联合类型，不是标志位**（`CompanionAccessory = "none" | "note" | "headphones"`）：穿戴是互斥的，所以分段控件（`.gui-pet-accessory-picker`）不会漂成组合式衣柜——一个状态带一整套完整动画，而不是换贴图。它们作为**静态画面画在 rig 组内部**（`Silhouette`，在脸之后），因此随球缩放、免费跟随身体动效，并且都按 rig 留白授权（带顶点 y≈−4 对 `TOP 24`；音符杆 r≈112 对壳半径 R≈114），不会裁切。漂浮在头顶的挂坠会重演那颗已删除的孤立信标，所以音符是**贴在壳上的贴花**。存储仍是逐键记录，`asAccessory` 把超出联合类型的值降级为 `none`。

**rig 收紧为 `TOP 24 / SIDE 20 / BOTTOM 22`**（约 1.04× 球径，原为 `HEADROOM 40 / SIDE 26 / FLOOR 30` 约 1.28×）。球在同一个盒子里变大，也不再悬在自己边缘之外，因此不需要再用 `margin-bottom` 补偿那个预留却隐藏的天线槽。

**承载这些控件的设置壳层**——伙伴卡片网格、外观页的头像卡与配饰分段控件——其几何与状态在 `gui-settings.css`，并复用 `.gui-pet-card` 的卡片语言，让两个头像表面读成一套系统。

**耳机是 AirPods Max，也是身体的成员**：白色阳极氧化板配玫瑰金轨、臂与 Digital Crown 是**固定**身份——跟随 accent 的穿戴会溶进金色壳里，而石墨色过渡版看起来像秃头。附着在身体上的东西属于 body 组，所以整只耳机骑在 `bodyRef` 上：dash 飞行会带着耳机走，点阵散形会把它连球一起散掉。没有麦克风臂，因为 AirPods Max 本来就没有，Crown 才是签名。

**耳机作为整体绕球心缩放**（`HEADPHONE_SCALE` 1.08）。耳罩、canopy 与轨是按一个刚体授权的，所以放大是引擎逐帧配饰变换里的单次缩放，而不是重新授权；1.08 是保持所有极端点仍在 rig 留白内的最大系数。尺寸与眼动倾斜走同一个属性，因为那个属性归引擎所有。

**存储与实时更新。** 装饰是**标志记录**（`musepi-gui-pet-decor`），**逐键**解析，所以格式损坏的值或更新版本写入的键只单独降级，不会把吉祥物变空白（`test/companion-decor.test.ts`，12 条）。`COMPANION_DECOR_FLAGS` 是设置界面据此生成的表，因此新增一件配饰就是一个标志加两条 i18n 文案，绝不新增手写行。写入会广播 `musepi-pet-changed`，`useCompanionArt` 与 `useCompanionDecor` 本来就会据此重新解析，所以一次开关同时落在输入卡、聊天头像与桌面伙伴上。

**作用域：** 装饰只存在于**内置矢量**伙伴上。导入的 Petdex 精灵表是烘焙位图，所以该分组会明说并禁用开关，而不是静默无效。

**身体轮廓。** 内置伙伴的 r22 身体（共 25 个 id——圆球、胶囊与 23 个获批轮廓；音符家族与 `sphereWide` 不在内）是装饰记录里的一个键（`body`，默认金色圆球，未知 id 回退到球）。选择器住在伙伴页（可视化瓷砖网格），只在选中内置矢量形象时挂载；桌面伙伴通过与缩放相同的 `pet-activity` 推送收到它，因为 `file://` 下跨窗 localStorage 不可靠。它不治理 Bot 头像——Bot 身份自带身体风格。耳机无论选什么身体都只属于圆球。

**拼豆画法。** 一个可选画法（同一记录里的 `bead` + `beadSize`；默认关，格子 6，按 r22 预览夹取 6–28），把光滑外壳填充换成在适配后的身体轮廓上采样的网格：只保留中心在身体内的格子，落在休息眼环内的格子涂象牙白，身体格子按位置落在外壳色板坡道上（实时对照 `--gui-pet-shell-*` 解析），每颗豆是一个 `r = size × 0.42` 的圆，上面盖共享的玻璃高光。脸、耳机与配饰与平滑模式完全一样画在最上面，顶部光泽椭圆则退场（逐颗玻璃高光就是高光）。开关关闭时，渲染与平滑外壳字节级一致。它只作用于内置矢量形象（桌面伙伴、胶囊、输入框伙伴、设置与引导预览）；身体瓷砖保持平滑以便看清形状。Bot 聊天头像保持平滑外壳。

**特效层以兄弟身份夹住 rig**：后层轨迹被球正确遮挡，前层火花浮在上方，两层都不继承身体的 motion transform，因为轨迹要采样飞行路径，而不是乘在路径里。

## 8. 定制入口在哪

外观细节组（光泽开关与配饰选择器）住在设置「外观」页 Agent 头像样式分组里、头像卡正下方，因为那里的宠物头像卡就是一个活的 `BuiltinCompanionArt`，开关会直接回到上方网格里读出来。该分组只在宠物预设占据头像时挂载——这些层不存在于别处——而且它自带状态、按 `musepi-pet-changed` 重新解析，所以挂在哪里都能工作。伙伴页保留选择、大小与导入，并为内置形象提供身体轮廓选择器与拼豆画法开关。

头像选择器自己的卡片语言（`.gui-avatar-grid` / `.gui-avatar-card`）留在 `docs/gui/design.md` §4，因为它同时服务非伙伴预设。

## 9. 引导页个性化

引导页先列矢量形象，然后是内置 Petdex 预置，最后是导入包，每个选项渲染真实 `CompanionArt`；光泽与配饰控件只作用于矢量形象。右侧预览跟随所选伙伴与装饰。输入模式显示停靠的输入卡伙伴；桌面模式显示独立的伙伴加玻璃气泡。

## 10. 停靠在输入卡上的伙伴

停在输入卡上的小球是 `.gui-composer-pet`，由上面的容器 clamp 定尺寸。它是可交互的：这个座位历史上是一个 `pointer-events: none` 的装饰物，而当前契约给它命中区、hover 与按压反应，以及第 12 节的戳弄轴。

输入卡或欢迎页聚焦时，停靠伙伴隐藏，打字、附件和底栏操作保持畅通。像素形象填满该 clamp，并按自身网格的整数倍缩放（`image-rendering: pixelated`），由 `pixelFrameFromCompanion` 映射到 `idle` / `working` / `happy` / `sleep`：戳弄与悬停为 `happy`，进行中的工作为 `working`，困倦为 `sleep`，等待或出错保持清醒的 `idle`。欢迎页、会话、Bot 与工作台输入卡共用这一停靠位。停靠盒不带投影或悬停滤镜；动效只用 transform 与 opacity，并在 `gui-motion-off` 或 `prefers-reduced-motion` 下停止。

**显示位置（W551）。** `musepi-gui-pet-mode` 存储 `input`、`desktop` 或 `both`（输入框伙伴与悬浮伙伴同时在；旧值含义不变，未知值回退 `input`）。`companionPlacementShowsComposer`（`input` | `both`）决定输入框伙伴的可见性；`companionPlacementShowsDesktop`（`desktop` | `both`）决定桌面窗口、活动与关闭推送、拖拽/挂靠、胶囊样式与设置预览。缺少 Electron 伙伴桥时，`both` 经 `resolveCompanionPlacement` 退化为 `input`；`desktop` 保持既有行为。设置提供三值，形象类型选项为「矢量形象」/「雪碧图」。

## 11. 桌面伙伴窗口

**窗口归属**：`pet.html` 是透明窗口，装 sprite 与唯一的浮层模式/计数控件。经典样式使用 320×290 的 `PET_WINDOW_SIZE`；胶囊样式恢复上次持久化的 `{w,h}`，避免胶囊先闪成经典尺寸。伙伴锚定在 `bottom: 52px`，并留出投影空间。会话卡片住在另一个按内容定高的 `bubbles.html` 窗口里，它的底边在 sprite 上方 8px，夹在当前工作区内并跟随伙伴移动；工作区顶部放不下时，卡片改停在伙伴下方，而不是叠到伙伴上。空栈时隐藏该窗口。隐藏时气泡窗口等到伙伴溶解结束再收起。没有单击交互面板，两个窗口都不改变对方的尺寸。

**拖拽与持久化**：`pet-drag-client` 在每次拖拽开始时锚定一次光标与窗口，之后所有位置都由那一个锚点推导。持久化的 `{x,y,w,h,dock}` 在恢复前要按显示器工作区校验；保存的位置若不能完整落在任何工作区内，会被拒绝并回落到默认位置，而不是恢复到屏幕外。

**胶囊桌面样式（W480/W568）**：`musepi-gui-pet-capsule-style`（`classic` | `pure` | `muse`，默认 `classic`）决定桌面形态，挂靠在输入框上的伙伴不受影响。`pure` 与 `muse` 在同一舞台绘制胶囊：纯胶囊只显示圆形伙伴形象，Muse 再显示关联 Bot 名称（优先推送的当前 Bot → 卡片/气泡 Bot → 预设名 → 本地化「伙伴」）。悬停、接近、输入框聚焦、窗口聚焦或拖拽会展开胶囊，出现圆形隐藏按钮（X 经 `hide-pet` 持久化关闭总开关）、未读徽标与既有快捷栏；这些状态全部结束后回到静止胶囊。胶囊样式下透明伙伴窗口保持单窗（快捷栏承载焦点、输入法、菜单与悬停桥接），按胶囊、固定 200px 快捷栏槽位、徽标及打开的菜单实测收缩，并留 36/32/44px 阴影安全内边距；主进程以底部中心为锚点调整并夹取到工作区，`classic` 恢复 320×290。静止时槽位透明且不进入命中区；悬停/输入框/附件只在槽内以 opacity/transform 动画，胶囊锚点与窗口高度不变（输入框单行短文本时为胶囊，文本折行或带附件时切换为圆角矩形（附件胶囊随正文排在文字上方，添加按钮在左下、发送在右下；输入框最多五行自动增高、Enter 提交、Shift+Enter 换行、超出内部滚动）；菜单向上扩展）。经典悬浮桌宠共用同一套输入框布局（没有胶囊槽位）：卡片沿快捷栏的固定锚点向上展开，卡片打开期间桌宠与徽标收起。尺寸量化亚像素 DPI 噪声，按输入框目标宽度与未变换菜单框测量，避免 1px 高度循环与逐弹簧帧重设窗口；只有胶囊宽度形变与徽标跟随 W550 锚点。展开仍是形变：胶囊宽度由`useMorphWidth`驱动，头像轻微放大，`classic` ↔ 胶囊是伙伴脸的共享元素视图过渡，出入场从静止位置绽开；减少动效（`gui-motion-off`/`prefers-reduced-motion`）下直接落到终态。绘制伙伴形象的 bot 头像为每个实例生成独立渐变 id，同一页面上的多个 pet 形象（Bot 管理、聊天、通知）各用各的配色；图片头像加载中或加载失败时退回首字母圆盘，设置页传入每个 Bot 的形象与配色。静止时命中区只等于胶囊本身，其余区域保持点击穿透。设置页与导航项名为「迷你界面和伙伴」。

## 12. 交互与状态轴

伙伴有**两条独立的轴**，它们从不合并。

**`CompanionMood` 是会话轴**——由 store 写入的契约，覆盖 rest、working、analyzing、waiting、error 以及 31 张脸中的其余状态。`thinkingOrbStateFromSession`（`lib/companion.ts`）是推导它的**唯一来源**，因为当顶栏与聊天视图各自用自己的三元表达式推导时，两者会不一致，而且都忽略了待审批。待处理的工具审批钉住第七种球体状态 `waiting`（钉住的波浪动画，读作"为你暂停"），桌面伙伴的 waiting 脸与之镜像；宠物球头像预设（`avatar-presets.tsx` 的 `CompanionAvatar`）退出闲时特效轮播，其表情通过 `THINKING_ORB_TO_SPRITE_MOOD` 绑定（composing→working，searching/solving/shaping→analyzing，listening→rest）。

**`CompanionInteraction` 是手势轴**——`startled` / `delighted` / `curious` / `dozing` / `peek`，刻意不并入 `CompanionMood`。情绪是被持久化的会话状态；一次戳弄绝不能被持久化，必须按自己的时钟结束，并且必须回落到当前智能体情绪。所以反应是**叠加在**情绪之上：引擎按键控方向，SVG 同时携带两个 class，于是情绪那套纯 CSS 材质（error 的红眼、hover 的增亮辉光）能在反应期间存活。`COMPANION_INTERACTION_MOTION` 是全系统唯一响亮的身体动效所在（戳弄反应的 `enter` 过冲），因为那些由用户手势触发、并在一秒左右结束。

- **输入卡伙伴**：戳一下是 startled，900ms 内快速补一下变成 delighted——`ComposerPetState.pokes` 携带连击数。Hover 保持为情绪，因为它是环境状态而不是反应。
- **桌面伙伴**：戳弄类反应保持 `POKE_HOLD_MS` 1400，外加两个闲时桥段——进入 60s 睡眠闩锁前 40s 的 `dozing`（让入睡是一个渐弱过程而不是切断），以及每 12–26s 一次的 `peek`/`curious`"被看到"桥段。反应会让位于实时手势与睡眠。

**手势与睡眠**：单击播放问候动画并呼出**指向对话**（默认开启；关闭 `musepi-gui-pet-click-point` 后恢复将主窗口置前）；双击随机播放一种交互，且不重复上一次选择。全局快捷键（默认 `Alt+Space`，可在「设置 → 迷你界面和伙伴」中切换 `Control+Alt+Space` / `Alt+Shift+Space` 或关闭）会在光标所在屏幕呼出同一个全屏指向对话叠层（`point.html`）：悬停任意系统窗口高亮并点击采集、拖拽框选区域、按住 `Ctrl`/`Cmd` 多选，通过头像按钮 / `Tab` / `@` 实时切换目标 Bot 并联动高亮色，发送后直达对应 Bot 会话（`bot.open`）或新工作台会话。右键菜单可打开指向对话、主窗口或迷你聊天、挂靠、隐藏或进入免打扰。会话卡片提供回复、停止、确认和打开操作；审批卡片提供批准/拒绝，并在待审批期间保留全局 `Ctrl/Cmd+Shift+Y/N` 热键。AskCard 提问出现在同一栈上：选择模式可就地作答，其余模式打开所属会话，拒绝会取消该提问。60s 无手势或任务活动后，sprite 变暗并浮出"z z z"（`.pet-window__pet--sleeping`），任何手势或情绪变化都会唤醒它。

## 13. 色板与白脸

球体的壳、环、眼、边缘与辉光都从**实时** `--accent` 推导：chroma.js 解析 accent token，推导是纯 oklch 通道运算，结果以 `oklch()` 字符串发出，让 Chromium 对超色域色调做映射并保留色相。`companion-palette.ts` 写八个变量（`--gui-pet-shell-a/b/c`、`--gui-pet-gold-a/b/c`、`--gui-pet-rim`、`--gui-pet-glow`），在启动时、`data-theme`/`data-accent` 翻转时，以及伙伴窗口推送 `petActivity {theme, accent}` 时。默认品牌 accent 下结果与先前的写死金色几乎一致，而 mono 的近中性 accent 仍靠色度下限着色。固定配色会在其他每个 accent 下崩掉——金环金眼配冷蓝球就是三种互不相干的颜色。

**脸在任何主题下都是白的。** 跟随主题的眼睛在偏蓝的球上会变蓝，从而与壳失去分离感；白色守住吉祥物唯一需要的可读规则——球上最亮的东西永远是脸——而环负责承载 accent。两个变量（`--gui-pet-face`、`--gui-pet-face-glow`）加一圈中性光晕，后者永不给白色染色。error 那张脸保留 `--color-danger`，即吉祥物上唯一的红。

**推送管线在接收端必须有正确的默认值。** 伙伴窗口从不加载 `tokens.css`，根上不存在 `--accent`；所以 `pet-window.css :root` 携带品牌金 `--accent` 字面值，主窗口的主题推送会覆盖它。`applyCompanionPalette` 推导并写入那八个变量，它在挂载时运行一次，也由 `MutationObserver` 触发——观察器在首次加载时从不触发，否则伙伴窗口会在用户切换主题前一直无色。壳渐变自己的兜底是推导实际产出的暖石墨色，而不是冷板岩色——后者会在色板应用前画出一颗黑球。同一条 `pet-activity` 推送还携带 `agentSignals`、`accent`、`motion` 和守护进程 `connection`。伙伴窗口与气泡窗口据此应用 accent 与 `gui-motion-off`。守护进程未连接或正在连接时，伙伴上显示状态条；链路关闭时 Aora 进入 alerting，除非睡眠或拖拽已经占住表情。`lastPetActivity` 合并持久字段，并去掉一次性的气泡、审批和提问，避免重载时重放。

**眼动**：内置球的眼睛跟着光标走，这正是它丰富的情绪设计值得拥有的原因。桌面伙伴由**主进程**在既有的 120ms 点击穿透轮询上顺带算光标与窗口中心的差（零新计时器），推送归一化向量（`pet:gaze`，在 `PET_GAZE_RANGE_CSS` = 260css-px 内夹到 ±1，0.02 阈值节流）。引擎通过注意力缓动（220ms 起、380ms 落，120ms 滑行）把实时目标与它自己的闲时漂移混合，于是伙伴"注意到"你而不会猛甩，并保留自己性情的残余；镜像 sprite（dock-left、行走翻转）在写入时取反 x，所以伙伴永远看向真实光标。

**注视行程是一个混合值，而 rest 端用的是兼容值。** `faceTravelForAttention(attention, isSphere, radius)` 在注意力上升时把两个轴从 rest 行程插值到 follow 行程：注意力 0 时停在 `GAZE_TRAVEL_ABSORB = {x: 42, y: 42}` face 单位——这是 r16–r21 的兼容行程，idle、happy 等 rest 表情都是按它授权的，不是解剖学数值——注意力 1 时落到 `gazeAbsorbForShape()` 给出的解剖学微位移（`GAZE_PX_SHAPE` / `GAZE_PY_SHAPE` × 半径，球体另用它自己的 yaw/pitch 形状常量）。`companion-gaze-follow.ts` 里那条注释是常驻警告：**不要把 follow 的 X 轴留在 42。** 头像预设自己的 `GAZE_RANGE_PX` 是 150。

## 14. 气泡

**伙伴卡片上的 bot 形象（W445）。** 属于 bot 车道的会话卡片与气泡会带上该 bot 的形象与显示名：主窗口解析 `CompanionBotIdentity`（`agentRole.ownerId` → `bot.list` 名单，需要时附上取回的照片）并把它放进会话卡片／气泡载荷。气泡窗口在卡片正文里画一行发送方（18px `AgentAvatar`，名字用该 bot 的配置配色），位于会话标题或事件正文上方；工作台与房间卡片保持原样、不加发送方行。带会话 id 的提问与子任务气泡因此也会在伙伴上标明对应的 bot。

**栈与模式。** 临时通知最多 5 条（`MAX_VISIBLE_BUBBLES`），非问题通知 8 秒后自动消失。审批与 AskCard 提问会一直留到作出决定或关闭。卡片使用 20px 圆角、自绘玻璃材质和宽高双轴形变。三种模式为 `stacked`（优先卡片加一个"N 条更多"小条）、`expanded`（完整列表）与 `hidden`（只留伙伴侧的计数控件）。点收起的卡片正文展开它；点展开的卡片正文打开其会话并保持列表展开，而点通知则打开主窗口。单独的 ↗ 操作打开会话或主窗口。回复、打开、批准、拒绝、停止、关闭与清空都不会激活卡片正文。伙伴侧控件是唯一的模式开关，循环 `expanded → stacked → hidden → stacked`。

**生命周期。** 真正的新完成／出错活动或可操作请求只置顶一次；重复快照保留当前优先项，也不会重新打开计数模式。关闭记忆按会话活动版本或请求 id 隔离，所以相同活动保持关闭，而后面的新回合仍可再次出现。完成会话卡片上的 ✓ 会把该会话在主窗口标记为已读，同步提醒、侧栏与伙伴角标。用 × 关掉一张卡或清空列表只影响本地气泡：不标记会话已读，也绝不批准或拒绝任何请求。**每一次审批都需要明确的决定。**

**材质、主题隔离与动效。** 悬浮叠层（`pet.html`、`bubbles.html`、`point.html`）通过无副作用的 `apps/desktop/src/lib/overlay-theme.ts` 应用主题（先清除残留的内联插件主题 `--fg`/`--bg*`/`--glass-*` 变量与 `gui-glass-adaptive`，再原子写入 `data-theme` 与 `data-color-scheme`），并保证 `tokens.css` 在 `pet-window.css` 之前加载。卡片、装饰背层、清除胶囊、快捷操作、回复框与计数表面改用高不透明度的磨砂墨色令牌（`--pet-bubble-bg`、`--pet-bubble-fg`、`--pet-control-bg`、`--pet-bubble-border`）并叠加 `backdrop-filter: blur(18px) saturate(1.35)`，在透明 Electron 窗口无法模糊底层系统窗口的前提下确保深浅壁纸上都有清晰对比度。胶囊模式静息快捷栏槽位收敛为紧凑的 `32px`（`--pet-quickbar-slot-height: 32px`，安全边距 `32/24/34px`），仅在展开输入态（`.pet-window--capsule-composing`）时切换为 `height: auto`，消除胶囊下方大面积空白。尺寸与热区测量合并为单个 `requestAnimationFrame` 节流观察器并按取整结果去重上报 IPC，打字机仅在有待揭露文本期间维持单一 `setInterval`，主进程 60ms 光标轮询在光标与热区未变化时直接跳过。收起态渲染不参与交互的近层与远层背卡，布局尺寸与 320px 优先卡片一致。344px 的外层栈每边留 12px 投影余量，使固定宽度的窗口与控件不被裁切。宽高形变保留 `--spring-liquid`，因为那是在形变一个已经存在的元素；出入场走贝塞尔阶梯 `--ease-appear-snappy` / `--ease-dismiss` 配 `--duration-calm` / `--duration-settle`，因为内容抵达必须精确落在 0 与 1，而弹簧的残余过冲会把卡片顶出窗口已经定好的高度。同时抵达的卡片以 32ms 起始间隔、48ms 步进入场，最多四张。卡片绝不在被关闭的那一拍就从状态里移除：`data-exiting` 让它多留 220ms 以便播完退场，六条移除路径共用这一个 helper。既无会话也无所待审批请求的单行通知是 `pet-bubble--caption`，走 `--ease-caption` 淡出且不带位移。短促的控件反馈保留 `--spring-snappy`。减弱动效会完全去掉延迟并跳过所有入场与形变。

**快捷操作与 kind。** 鼠标悬停或键盘焦点进入卡片时，操作按钮按横向单行显示，操作行按实际按钮数量确定宽度，包括未读卡片常驻的操作，而气泡窗口仍保持固定宽度。`bubble.kind`（`completed` / `error` / `question` / `subtask`，`lib/companion.ts`）通过 `--pet-kind` 给大写的类别标签（`.pet-bubble__kind`，i18n `pet bubble kind *`）设色。卡片没有左侧 accent 条，也不为它预留内边距；`error` 与 `question` 额外给边框加 55% 混色，无法识别的 kind 不产生标签，而不是给一个错误标签。

**范围。** 伙伴气泡、托盘会话项与欢迎页提醒只列**主会话**；顾问会话与子智能体会话不显示。跳过辅助会话树节点不会隐藏它的主会话后代，而审批收集仍覆盖辅助会话。

**托盘最近的 Bot。** 自绘托盘菜单的「最近的 Bot」区（Linux 原生菜单同款）是 daemon 在 `tray.state` 里下发的投影（`daemon/tray-bots.ts` 的 `projectTrayBots`）：等待（任一会话有待批准或待回答的问题）优先于进行中，其次未读、空闲，同级按最近活动排序；隐藏与已归档的 bot 不列（主 bot 除外）。点一行打开该 bot 的当前对话——从未说过话的 bot 先建好它的车道会话再打开。脚部的「重新载入界面」只重载主窗口的渲染页面：daemon、活动会话与进行中的回合都不动，正是 DS Bot 托盘项对团队界面的恢复动作。

## 15. 快捷胶囊

是否显示由主进程的光标轮询决定，而不是 CSS hover，因为窗口是点击穿透的、收不到指针事件。进入 40px / 离开 56px 都以**精灵矩形**为基准，而不是窗口（窗口大部分是透明留白）；离开路径不加额外宽限，因为光标已经离开控件的邻域。

**这一行与它的输入框是同一个表面**，照 Codex 的做法：点"新聊天"不是打开第二个面板，而是把同一个胶囊通过形变 `width`、`height`、`border-radius` 展成文本框，按钮与分隔线在同一曲线上淡出、输入区淡入，所以胶囊永远不会读成半成品或旁边另开的一块面板。形变由 **JS 弹簧**（`client-core/lib/spring-motion`）驱动，而不是 CSS transition：贝塞尔曲线只能是时间的函数，无法同时说出"越过目标多远"与"多久才算稳下来"——而这正是弹簧的两个参数，同一对参数随即同时驱动宽、高、圆角与不透明度，不需要各自手调曲线。该弹簧是阻尼谐振子的闭式解（欠阻尼、临界阻尼、过阻尼），所以任意时刻取值精确，没有积分误差也没有固定步长漂移；它是**可复用的设计资源**，任何改变形状的表面都可以采用。

输入框沿用 Codex quick-chat 的排布：左侧语音钮、中间输入区、右侧发送钮，发送钮在没有文本时禁用。焦点离开伙伴时输入框还原成胶囊——一个用户已经看不见的输入框比没有输入框更糟。输入框是绝对定位而不是 flex 项：不可见的输入框照样占布局空间，作为 flex 项时它会把胶囊撑成输入框的宽度，而表面看上去仍只有三个按钮。

伙伴窗口以 `focusable: false` 创建，因为伙伴绝不能从用户正在用的应用那里抢键盘；输入框通过 `pet-composer-focus` 让窗口临时接收焦点，光标在形变开始后 120ms 落下，此时输入区已经可见。收起时这一行 opacity 为 0 且 `pointer-events: none`；展开时是三个 24px 圆钮（新聊天／语音输入／打开主窗口）间隔 8px。这一行**放在 sprite 下方**是有意为之：气泡窗口占据上方空间，行若出现在那里，会在用户伸手去够伙伴的那一刻正好盖住最新消息。分隔线是带负内联 margin 的 flex 项，所以发丝线在任何控件尺寸下都居中于间隙，并且在相邻按钮 hover 或聚焦时消失。所有操作都是经 `pet:command` 转发的主窗口命令；输入框发的是 `new-chat-send`（一个**新**会话），而不是落进已打开会话的气泡回复路径；听写走输入框自己的 `voiceSetup.onToggle()`，所以首次使用仍会拿到下载引导。展开的胶囊会加入上报的交互联合区，因此点击穿透轮询会让它的按钮收到点击。

## 16. 窗口层级、全屏与恢复

伙伴是桌面伙伴，所以常驻置顶层，而"行为得体"由三条规范定义。三条都用户可见。

1. **不能下沉。** 置顶断言在可见期每 5s 重施一次，因为 Windows 会在边缘吸附、睡眠/唤醒后降级该层级且从不自行恢复。层级是 `pop-up-menu`（高于任务栏级 UI），不是 `floating`。
2. **不能和全屏对抗。** 当另一个应用独占屏幕——游戏、视频、演示——伙伴在期间退出置顶层，等该应用退出再回来。这必须对**别人的**应用生效，不只对 ours。桌面本身永不算全屏：点壁纸或 Alt-Tab 不得把伙伴赶走。
3. **必须能回来。** 拔掉显示器、改 DPI 或笔电唤醒都不能把伙伴留在屏幕外、隐形或被套上错误尺寸——一只每次睡眠都长大一点的伙伴，就是用户报的"它坏了"。发生这些之后伙伴回到合理位置，但**不会**在用户曾刻意把它停在某个可达位置时挪动它，因为一次 DPI 事件不是把用户亲手放好的伙伴重新居中的许可。

## 17. 契约测试

- `test/companion-interaction.test.ts` 钉住这条轴的边界：注册数据成对完整、两轴名字不冲突、没有情绪偷偷获得 `enter`、startled 期间不眨眼（戳到一半眨眼会读成抛媚眼）、`dozing` 是系统里最慢的脉冲。
- `test/companion-decor.test.ts`（12 条）钉住逐键标志记录与它的降级行为。
- `test/aora-state.test.ts` 钉住 Aora 宿主信号合并、assistant 面上的拖拽/搜索、手势叠加优先级，以及守护进程断开时的 alerting 叠加。
- `test/companion-bubbles.test.tsx` 覆盖 AskCard 选项作答、dismissAsk，以及 accent/motion 推送。
- `test/pet-capsule-frame.test.ts` 钉住气泡栈停在伙伴上方，以及顶部放不下时改停下方。
- 头像预设的状态映射与气泡 kind 色板在各自组件旁覆盖。
