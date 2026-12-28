/**
 * Creation surface domain — M3.7a design 模式页文案
 * （docs/review/0.5.0-m3-mode-page-redesign.md §2；六 tab 表单已整体退役，
 * 其字段级文案随表单一并删除）。
 * 面板复用 shell/settings 域既有通用键（如确认/删除按钮语义走
 * DialogFrame 既有键），此处只收创作面新增文案。
 */
export const creation = {
	// 模式页骨架（§2.1:overlay 骨架沿用 M3.1,内容物是模式页空态）
	"creation.creationTitle": "创建",
	"creation.creationClose": "关闭创作面板",
	// 起点选择（opendesign StartFromPicker 形态）：选形状,不立即创建
	"creation.creationStart": "起点",
	"creation.creationStartBlank": "空白起步",
	"creation.creationStartBlankHint": "不选形状,直接开始",
	// 类型 chip 排（§2.3:六面分类法 + 模板 rail + 其他，单选）
	"creation.creationTabPrototype": "原型",
	"creation.creationTabLiveArtifact": "实况产物",
	"creation.creationTabDeck": "演示稿",
	"creation.creationTabTemplate": "模板",
	// 历史模板文件的 tab 可以是 "media"(daemon 不枚举校验),行徽标需要它
	"creation.creationTabMedia": "媒体",
	"creation.creationTabOther": "其他",
	"creation.creationMediaImage": "图片",
	"creation.creationMediaVideo": "视频",
	"creation.creationMediaAudio": "音频",
	// 输入框 placeholder（§2.4:随选中的类型 chip 变化）
	"creation.creationPlaceholderPrototype": "描述你想设计的界面、风格与情绪…",
	"creation.creationPlaceholderLiveArtifact": "描述这个实况产物要持续呈现的内容…",
	"creation.creationPlaceholderDeck": "描述演示稿的主题、篇幅与受众…",
	"creation.creationPlaceholderImage": "描述画面主体、风格与光线…",
	"creation.creationPlaceholderVideo": "描述镜头、节奏与风格…",
	"creation.creationPlaceholderAudio": "描述声音的情绪、节奏与用途…",
	"creation.creationPlaceholderTemplate": "挑一个模板开始，或切到其他类型直接描述…",
	"creation.creationPlaceholderOther": "描述你想做的东西…",
	// 模板 rail（template chip 的内容区,§3.4 机制不变；composer 下方常驻展开）
	"creation.creationTemplatesTitle": "会话模板",
	"creation.creationTemplatesEmpty": "还没有模板。创建原型或演示稿后，可在创建成功的提示里保存为模板。",
	// 空态的「空白起步」等价路径（opendesign StartFromPicker 的 Blank 第一项）：
	// 聚焦 composer，直接输入发送即可建会话，空态不卡住用户。
	"creation.creationTemplatesBlankStart": "从空白开始：在上方输入需求并发送",
	"creation.creationTemplateDelete": "删除",
	"creation.creationTemplateConfirmDelete": "删除模板「{name}」？此操作不可撤销。",
	"creation.creationTemplateUnnamed": "未命名模板",
	// 创建成功 toast 上的保存入口（§3.4）
	"creation.creationSavedToast": "会话已创建",
	"creation.creationTemplateSaveAction": "保存为模板",
	"creation.creationTemplateSaved": "已保存为模板",
	// 素材策略 + 「高级 ▸」折叠（M3.7c §4：素材策略单选对齐 WorkBuddy
	// 「素材不足时的处理策略」语义；高级折叠承载类型特有字段，键与默认值
	// 沿用 M3.1 §3 逐字段对表 / M3.2 表单文案）
	"creation.creationAssetPolicyLabel": "素材",
	"creation.creationAssetPolicyAi": "AI 生图",
	"creation.creationAssetPolicyPlaceholder": "色块占位",
	"creation.creationAdvanced": "高级",
	"creation.creationPlatformLabel": "平台",
	"creation.creationPlatformResponsive": "响应式",
	"creation.creationPlatformWebDesktop": "桌面 Web",
	"creation.creationPlatformMobileIos": "iOS",
	"creation.creationPlatformMobileAndroid": "Android",
	"creation.creationPlatformTablet": "平板",
	"creation.creationPlatformDesktopApp": "桌面应用",
	"creation.creationFidelityLabel": "保真度",
	"creation.creationFidelityWireframe": "线框",
	"creation.creationFidelityHighFidelity": "高保真",
	"creation.creationSurfaceLanding": "包含落地页",
	"creation.creationSurfaceOsWidgets": "包含 OS 控件",
	"creation.creationSpeakerNotes": "演讲者备注",
	"creation.creationMediaModelLabel": "模型",
	"creation.creationMediaAspectLabel": "画幅",
	"creation.creationMediaDurationLabel": "时长",
	"creation.creationMediaDurationSec": "{sec} 秒",
	"creation.creationMediaAudioKind": "类型",
	"creation.creationMediaKindSpeech": "语音",
	"creation.creationMediaKindSfx": "音效",
	"creation.creationMediaVoiceLabel": "音色",
	"creation.creationMediaVoicePlaceholder": "音色名，如 warm-female",
	"creation.creationMediaNoProviders": "暂无可用 provider，请在 设置 → 媒体生成 中配置。",
	"creation.creationMediaNotConfigured": "未配置",
	"creation.creationMediaConfigured": "已配置",
	"creation title": "创建",
	"creation templates title": "会话模板",
	"creation asset policy label": "素材",
	"creation platform label": "平台",
	"creation fidelity label": "保真度",
	"creation media model label": "模型",
	"creation media aspect label": "画幅",
	"creation media duration label": "时长",
	"creation media audio kind label": "类型",
	"creation media voice label": "音色",
} as const;

/** Key union for the creation domain (source of truth). */
export type CreationKey = keyof typeof creation;
