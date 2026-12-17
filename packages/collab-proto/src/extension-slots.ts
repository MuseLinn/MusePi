/**
 * 内核↔渲染端槽位契约(单一权威;daemon 校验 + GUI 挂载诊断共用)。
 *
 * exact = 精确槽位名;prefixes = 前缀槽位族(任意 <prefix><id> 均合法)。
 * 新增槽位先在此声明,daemon 的 extensions.list 自动下发,GUI 诊断随之可见。
 *
 * ## 根层插槽
 *
 * `main` 是根级 keyed 插槽族（对齐参考实现的 root `main` 槽）：保留键
 * `conversation` 挂完整会话页，`capability` 挂能力中心页。一个键只有一个
 * 占据者；无贡献或编译失败时宿主渲染内建实现。
 *
 * | 插槽 | 容量 | 位置 |
 * |---|---|---|
 * | `main` | **keyed** | 根页：entryKey=conversation 挂完整会话页，capability 挂能力中心页，notifications 挂通知收件箱页；无命中渲染内建回退 |
 * | `shell.overlay` | **chain** | 窗口级覆盖层（滚动进度轨），select 选举第一命中、无命中走宿主回退 |
 * | `panel.shell` | **single** | 右侧面板外壳，与会话页独立替换 |
 * | `browser.host` | **single** | 常驻的受管浏览器宿主（webview 存活层） |
 * | `header.notifications` | **single** | 顶栏末尾的通知铃铛与其侧栏 |
 * | `error.fallback` | **single** | 区域/条目级崩溃脸：贡献者收到 `matched`（error/scope/slotKey/extensionId/label/reset），自绘错误面；无贡献时宿主渲染内建 InlineError。根级整页崩溃脸不经此槽（崩溃时插件未必可达） |
 *
 * ## 会话层级
 *
 * `conversation.chat.node` —— 「聊天节点 slot」槽，按节点 kind（entryKey）
 * 分发；turn-tail / tool / user / assistant 都是该 slot 的节点 kind，而非
 * 独立槽。宿主按 kind 派发到注册的渲染器，无注册时回退到内建渲染。
 *
 * 工具卡片的**按工具名**插槽是 `tool.call.toolview.<wire tool name>`：
 * 它由 `registerToolView` 贡献、由客户端的 keyed 渲染器注册表挂载，
 * 不经过 DOM 槽位宿主。声明在这里是为了让命名与扩展文档同源；不要用
 * `registerComponent` 往这个前缀注册——那条路不会渲染。
 *
 * `chat.session-info.<id>` —— 会话信息卡的分区插槽：收起的面板右缘那张卡片
 * 逐区贡献（当前是「插件」分区）。分区无占据者时宿主渲染内建实现。
 *
 * | 插槽 | 容量 | 位置 |
 * |---|---|---|
 * | `conversation.composer.bar` | **single** | 整个输入卡（hero/session 两种模式）；两个默认并存：默认占据者为 chat-view 插件条目（unified Composer 入口），宿主另有一份内建 Composer 副本作 fallback——条目接管时副本仅隐藏不卸载（保住草稿/DOM 状态），无可用贡献或编译失败时显示该副本。与参考实现不同：其同名席位为 chain，fallback 本身就是默认输入卡、没有第二份默认 |
 * | `conversation.composer.dock` | list | 输入卡下方的整行条目（读数类内容，自居中） |
 * | `conversation.input.dock` | list | 输入卡上方的整行条目（队列、待办） |
 * | `conversation.input.left` | list | 工具栏左端 |
 * | `conversation.input.right` | list | 提交键之前的紧凑控件 |
 * | `conversation.input.overlay` | list | 输入卡内的浮层 |
 * | `conversation.input.model` | **single** | 模型选择器旁 |
 * | `conversation.input.attachments` | **single** | 附件栏 |
 * | `conversation.input.permission` | **single** | 权限控件 |
 * | `conversation.input.plan` | **single** | 计划控件 |
 * | `conversation.input.activity` | **single** | 模型选择器之后的动作 |
 * | `conversation.input.requestDraft` | list | 草稿初始化 |
 * | `conversation.input.for` | list | 「为…生成的输入」上下文 |
 * | `conversation.hero.frame` | **hoc** | 欢迎区外框：贡献组件接收 `children`（宿主内容），可包一层装饰/背景（贡献组件可在这层背景里画动画或装饰）；无贡献时宿主直接渲染 children |
 * | `conversation.hero.brand.mark` | **single** | 空态品牌标记 |
 * | `conversation.hero.workspace` | **single** | 空态工作区/项目选择 |
 * | `conversation.hero.agentPreset` | **single** | 空态工作模式选择 |
 * | `conversation.hero.options` | list | 空态输入卡下方的快捷选项 |
 * | `conversation.chat.node` | keyed | transcript 节点插槽，按 kind(entryKey) 派发 |
 *
 * ## `single` 与 `list` 的区别(不是可选的细节)
 *
 * - `list`:多个贡献者**同时**渲染,按 `order` 排。
 * - `single`:该位置**只有一个**占据者。第二个贡献者注册时**取代**前一个
 *   (不是并排显示)——这是 single 的语义。`conversation.input.model` 上并排出现两个
 *   模型读数会让用户不知道该信哪个。
 *
 * 声明了但宿主还没有挂载点的插槽仍然合法:daemon 侧校验通过,组件只是不会被
 * 渲染。这让「插件先占住插槽、宿主随后实现挂载」成为可能。
 */

/** 一个插槽的容量语义（cardinality 轴）。
 *
 * - `single`：一个单元。后注册者按 order 取胜取代（不是并排）。
 * - `list`：多个贡献者**同时**渲染，按 `order` 排；条目以 `id` 寻址。
 * - `keyed`：宿主按 entryKey 派发到匹配单元（`key` 或 `entryKinds`），
 *   命中者渲染、未命中走回退。`conversation.chat.node` 即此形（按节点 kind）。
 * - `chain`：每个贡献提供纯函数 `select(owner)`，按 order 第一非空命中者
 *   渲染并收到 `matched`，否则回退。当前无席位声明为 chain——kind 与宿主
 *   选举链路先行就位，席位按需迁移（无消费者的声明不预支）。
 * - `hoc`：包装语义。贡献组件收到宿主内容作为 `children`，必须原样渲染它
 *   （fragment 不产生盒子，布局不变），可在外层叠加自己的装饰/背景层。
 *   无贡献时宿主直接渲染 children；贡献组件把画布放在 children 之下即可，
 *   布局不受影响。 */
export type SlotKind = "single" | "list" | "keyed" | "chain" | "hoc";

/** 插槽的作用域（scope 轴）：决定宿主向贡献者保证什么绑定。
 *  - `root`：窗口级单例，与会话无关。
 *  - `session`：需要当前会话绑定，贡献者收到的会话值确定存在。
 *  - `session-maybe`：可无会话渲染，会话值为可选。
 *  这是声明契约（谁保证、缺失时给什么），不是运行时硬闸——宿主按挂载点
 *  实际传入的值仍全可选，贡献者按 scope 决定能否假设其存在。 */
export type SlotScope = "root" | "session" | "session-maybe";

/** 一个插槽的声明。 */
export interface SlotDeclaration {
	/** 容量语义（见 SlotKind）。 */
	kind: SlotKind;
	/** 作用域（见 SlotScope）；未标注的精确插槽由 `slotScopeOf` 按前缀回退。 */
	scope?: SlotScope;
}

/**
 * 精确槽位 → 声明。
 *
 * ⚠️ 键序即 UI 顺序,但消费方应当按**名字**取用(见 GUI 的 `slot()`),
 *    不要按下标——加一个插槽会让所有下标静默错位。
 */
export const EXTENSION_SLOT_DECLARATION = {
	exact: {
		/** Root keyed page slot (`main`): dispatch by entryKey
		 *  (conversation/capability/notifications); registrations carry
		 *  `key` (or entryKinds). The former exact names `main.<key>` no
		 *  longer resolve — breaking change, migrated in-tree. */
		main: { kind: "keyed", scope: "root" },

		/** Root-level overlay (floating scroll rail): one contributor owns the
		 *  whole window layer; the host keeps a built-in fallback. */
		"shell.overlay": { kind: "chain", scope: "root" },
		"panel.shell": { kind: "single", scope: "root" },
		/** Settings shell (nav column + section outlet): the panel.shell
		 *  counterpart for the settings surface; the host keeps no fallback. */
		"settings.shell": { kind: "single", scope: "root" },
		"browser.host": { kind: "single", scope: "root" },
		/** The notification bell and its sheet, mounted as the header's last
		 *  control. Single: one bell, whoever owns it. */
		"header.notifications": { kind: "single", scope: "root" },
		/** Region/entry crash face: the occupant receives `matched`
		 *  ({ error, scope, slotKey, extensionId, label, reset }) and renders
		 *  its own error surface with an in-place retry; the host's built-in
		 *  InlineError stands when no plugin occupies the seat (and when the
		 *  occupant itself crashes). Root page crashes never route here —
		 *  the plugin registry may be unreachable exactly then. */
		"error.fallback": { kind: "single", scope: "root" },
		"panel.right": { kind: "list", scope: "root" },
		"rail.right": { kind: "list", scope: "root" },
		"settings.extensions": { kind: "list", scope: "root" },
		/** One settings page entry. The registrant names the nav identity:
		 *  `id` (page id / alias), `label`, `icon`, `order`, `keywords`.
		 *  A page whose id names a built-in section takes it over; anything
		 *  else becomes its own nav row. */
		"settings.section": { kind: "list", scope: "root" },
		/** Row-level preference in the General settings page
		 *  (`settings.general.item`): a feature contributes one row without a page
		 *  of its own. One spelling — no legacy alias. */
		"settings.general.item": { kind: "list", scope: "root" },
		/** DeepSeek web-chat import block inside the import dialog
		 *  (`import.deepseek`): one contributor owns the export-import
		 *  section; the host picker renders nothing there without one. */
		"import.deepseek": { kind: "single", scope: "root" },
		/** Connected-devices list inside the remote-access dialog
		 *  (`remoteAccess.devices`): one contributor owns the device rows
		 *  and their revoke actions; the host share panel renders nothing
		 *  there without one. */
		"remoteAccess.devices": { kind: "single", scope: "root" },
		// 输入区(见上表)。list 组在前、single 组在后;全部 session 作用域。
		/** 整个输入卡本身(single):占住者渲染 hero/session 两种模式。
		 *  口径与上表 bar 行一致——两个默认并存:默认占住者是 chat-view
		 *  插件条目,宿主另留一份内建 Composer 副本,无可用贡献或编译
		 *  失败时显示副本,条目接管时副本只隐藏不卸载。与参考实现不同:
		 *  其同名席位是 chain,fallback 本身即默认输入卡,没有第二份默认。 */
		"conversation.composer.bar": { kind: "single", scope: "session-maybe" },
		"conversation.composer.dock": { kind: "list", scope: "session-maybe" },
		"conversation.input.dock": { kind: "list", scope: "session-maybe" },
		"conversation.input.overlay": { kind: "list", scope: "session-maybe" },
		"conversation.input.left": { kind: "list", scope: "session-maybe" },
		"conversation.input.right": { kind: "list", scope: "session-maybe" },
		"conversation.input.requestDraft": { kind: "list", scope: "session-maybe" },
		"conversation.input.for": { kind: "list", scope: "session-maybe" },
		"conversation.input.activity": { kind: "single", scope: "session-maybe" },
		"conversation.input.attachments": { kind: "single", scope: "session-maybe" },
		"conversation.input.plan": { kind: "single", scope: "session-maybe" },
		"conversation.input.permission": { kind: "single", scope: "session-maybe" },
		"conversation.input.model": { kind: "single", scope: "session-maybe" },
		"conversation.hero.frame": { kind: "hoc", scope: "session-maybe" },
		"conversation.hero.brand.mark": { kind: "single", scope: "session-maybe" },
		"conversation.hero.workspace": { kind: "single", scope: "session-maybe" },
		"conversation.hero.agentPreset": { kind: "single", scope: "session-maybe" },
		"conversation.hero.options": { kind: "list", scope: "session-maybe" },
		/** Keyed by transcript node kind (entryKey): the host dispatches each
		 *  node to the matching renderer (`conversation.chat.node` keyed
		 *  dispatch); no match falls back to the built-in node rendering. */
		"conversation.chat.node": { kind: "keyed", scope: "session" },
	} as const satisfies Record<string, SlotDeclaration>,
	prefixes: [
		"panel.tab.",
		"rail.",
		"settings.item.",
		/** One tab in a settings page's segmented subnav; suffix is the page id
		 *  (`settings.subnav.session-memory`). An entry appends a tab; an `id`
		 *  matching a built-in tab replaces that tab's content and label. */
		"settings.subnav.",
		"chat.session-info.",
		/** Second-tier sidebar panel: `sidebar.panel.<destination id>` (e.g.
		 *  `scheduled`, `capability`). The host mounts the contribution whose
		 *  id matches the active or hovered rail destination; destinations
		 *  without one keep a one-column surface. */
		"sidebar.panel.",
	] as const,
} as const;

/** Every exact slot name, in UI order. */
export const EXTENSION_SLOT_NAMES = Object.keys(EXTENSION_SLOT_DECLARATION.exact) as ReadonlyArray<
	keyof typeof EXTENSION_SLOT_DECLARATION.exact
>;

/** The composer (input area) slot names, in the order they appear in the UI. */
export const COMPOSER_SLOTS = [
	"conversation.input.dock",
	"conversation.input.left",
	"conversation.input.right",
	"conversation.composer.dock",
	"conversation.input.activity",
	"conversation.input.attachments",
	"conversation.input.plan",
	"conversation.input.permission",
	"conversation.input.model",
	"conversation.input.overlay",
	"conversation.input.requestDraft",
	"conversation.input.for",
] as const;

/** The empty-state (hero) slot names, in the order they appear in the UI. */
export const CONVERSATION_HERO_SLOTS = [
	"conversation.hero.frame",
	"conversation.hero.brand.mark",
	"conversation.hero.workspace",
	"conversation.hero.agentPreset",
	"conversation.hero.options",
] as const;

/**
 * The capacity semantics of one exact slot; `undefined` for a name outside the
 * declaration (the daemon rejects those).
 */
export function slotKindOf(slot: string): SlotKind | undefined {
	const declaration = (EXTENSION_SLOT_DECLARATION.exact as Record<string, SlotDeclaration | undefined>)[slot];
	return declaration?.kind;
}

/** Prefix families' scopes (exact declarations carry their own). */
export const EXTENSION_SLOT_PREFIX_SCOPES = {
	"panel.tab.": "session-maybe",
	"rail.": "root",
	"settings.item.": "root",
	"settings.subnav.": "root",
	"chat.session-info.": "session",
	"sidebar.panel.": "root",
} as const satisfies Record<string, SlotScope>;

/**
 * Wire seat key of one slot contribution: the bare `slot` for an unkeyed
 * seat, `slot#entryKey` for a keyed seat (`key`, or each `entryKinds` entry).
 * Shared by the daemon's light `slotKeys` projection and the client's
 * availability check so the two encodings cannot drift.
 */
export function slotSeatKey(slot: string, entryKey?: string): string {
	return entryKey === undefined || entryKey.length === 0 ? slot : `${slot}#${entryKey}`;
}

/** Whether a `slotKeys` projection claims the requested seat. Without an
 *  `entryKey` any contribution to the slot counts (including keyed ones). */
export function slotSeatClaimed(keys: readonly string[], slot: string, entryKey?: string): boolean {
	if (entryKey !== undefined && entryKey.length > 0) return keys.includes(slotSeatKey(slot, entryKey));
	return keys.some(key => key === slot || key.startsWith(`${slot}#`));
}

/** The scope of one slot: its exact declaration, else the longest matching
 *  prefix family's; `undefined` outside the declaration (daemon rejects). */
export function slotScopeOf(slot: string): SlotScope | undefined {
	const declaration = (EXTENSION_SLOT_DECLARATION.exact as Record<string, SlotDeclaration | undefined>)[slot];
	if (declaration?.scope !== undefined) return declaration.scope;
	const prefixes = Object.keys(EXTENSION_SLOT_PREFIX_SCOPES).sort((a, b) => b.length - a.length);
	for (const prefix of prefixes) {
		if (slot.startsWith(prefix)) {
			return EXTENSION_SLOT_PREFIX_SCOPES[prefix as keyof typeof EXTENSION_SLOT_PREFIX_SCOPES];
		}
	}
	return undefined;
}
