/**
 * Settings search index, local deterministic intent matcher, and configurable
 * AI settings-assistant model presets for HarmonyOS `MuseSettings`.
 */

export type SettingsCategoryId = 'experience' | 'models_usage' | 'capabilities' | 'workspace' | 'system';

export interface SettingsSearchEntry {
	id: string;
	category: SettingsCategoryId;
	titleZh: string;
	titleEn: string;
	subZh: string;
	subEn: string;
	keywords: string[];
}

export type LocalSettingActionKind = 'pref' | 'navigate' | 'replay_onboarding' | 'clear_cache';

export interface LocalSettingIntent {
	id: string;
	action: LocalSettingActionKind;
	prefKey: string;
	prefValue: string;
	targetPage: string;
	titleZh: string;
	titleEn: string;
	summaryZh: string;
	summaryEn: string;
}

export interface SearchAgentModelPreset {
	id: string;
	labelZh: string;
	labelEn: string;
	descZh: string;
	descEn: string;
}

export interface SettingsQuickSuggestion {
	id: string;
	targetPage: string;
	titleZh: string;
	titleEn: string;
	subZh: string;
	subEn: string;
	color: string;
	iconKey: string;
}

/** 2-column "Guess you're looking for / 猜你想找" quick cards in the dedicated Search view. */
export const SETTINGS_QUICK_SUGGESTIONS: SettingsQuickSuggestion[] = [
	{
		id: 'default_models',
		targetPage: 'models',
		titleZh: '默认模型',
		titleEn: 'Default Models',
		subZh: '模型与用量 · 角色模型与思考强度',
		subEn: 'Models · Roles & thinking effort',
		color: '#D97706',
		iconKey: 'models',
	},
	{
		id: 'model_providers',
		targetPage: 'providers',
		titleZh: '服务商管理',
		titleEn: 'Providers',
		subZh: '模型与用量 · API 密钥与更新模型库',
		subEn: 'Models · API keys & catalog sync',
		color: '#4F46E5',
		iconKey: 'providers',
	},
	{
		id: 'usage_stats',
		targetPage: 'usage',
		titleZh: '使用统计',
		titleEn: 'Usage & Quota',
		subZh: '模型与用量 · Token、缓存与配额',
		subEn: 'Models · Tokens, cache & quota',
		color: '#0891B2',
		iconKey: 'usage',
	},
	{
		id: 'display_mode',
		targetPage: 'appearance',
		titleZh: '显示模式',
		titleEn: 'Display Mode',
		subZh: '外观与语言 · 深浅色与强调色',
		subEn: 'Appearance · Dark, light & accent',
		color: '#F0574B',
		iconKey: 'appearance',
	},
	{
		id: 'local_linux',
		targetPage: 'workbench',
		titleZh: '本机 Linux',
		titleEn: 'Local Linux',
		subZh: '代码工作台 · 127.0.0.1 回环与镜像',
		subEn: 'Workbench · 127.0.0.1 & mirrors',
		color: '#16A34A',
		iconKey: 'workbench',
	},
	{
		id: 'voice_playback',
		targetPage: 'voice',
		titleZh: '语音播报',
		titleEn: 'Voice & ASR',
		subZh: '语音 · 音色、语速与系统听写',
		subEn: 'Voice · Timbre, speed & dictation',
		color: '#8B5CF6',
		iconKey: 'voice',
	},
];

export const AI_SETTINGS_QUICK_PROMPTS_ZH: string[] = [
	'默认模型',
	'服务商管理',
	'使用统计',
	'更新模型库',
	'深色模式',
	'字体调大',
];

export const AI_SETTINGS_QUICK_PROMPTS_EN: string[] = [
	'Default models',
	'Manage providers',
	'Usage stats',
	'Refresh models',
	'Dark mode',
	'Larger font',
];

export const DEFAULT_SEARCH_AGENT_MODEL: string = 'auto';

export const SEARCH_AGENT_MODEL_PRESETS: SearchAgentModelPreset[] = [
	{
		id: 'auto',
		labelZh: '跟随当前会话',
		labelEn: 'Follow session',
		descZh: '自动沿用当前工作台选定模型',
		descEn: 'Reuse the active workspace model',
	},
	{
		id: 'fast',
		labelZh: '轻量极速',
		labelEn: 'Fast helper',
		descZh: '优先低延迟小模型快速解析设置',
		descEn: 'Low-latency lightweight model for settings',
	},
	{
		id: 'balanced',
		labelZh: '均衡智能',
		labelEn: 'Balanced',
		descZh: '兼顾复杂自然语言理解与响应速度',
		descEn: 'Balanced reasoning and speed',
	},
];

/**
 * Categorized settings catalog (11 sections across 4 groups, including
 * Wave-15 Models & Usage and Language folded into Appearance & Language).
 */
export const SETTINGS_SEARCH_INDEX: SettingsSearchEntry[] = [
	{
		id: 'appearance',
		category: 'experience',
		titleZh: '外观与语言',
		titleEn: 'Appearance & Language',
		subZh: '主题、强调色、字号、材质与语言',
		subEn: 'Theme, accent, text size, material & language',
		keywords: [
			'外观', '通用', '主题', '深色', '浅色', '暗黑', '日间', '跟随系统',
			'强调色', '配色', '颜色', '品牌', '单色', '海洋', '翡翠', '自定义',
			'字号', '字体', '缩放', '材质', '光感', '玻璃', '语言', '中文', '英文', '简体中文',
			'appearance', 'general', 'theme', 'dark', 'light', 'system', 'accent', 'color',
			'brand', 'mono', 'ocean', 'jade', 'font', 'size', 'scale', 'material', 'glass',
			'language', 'locale', 'chinese', 'english',
		],
	},
	{
		id: 'notifications',
		category: 'experience',
		titleZh: '通知',
		titleEn: 'Notifications',
		subZh: '系统授权、完成提醒与免打扰',
		subEn: 'Permission, turn alerts & do not disturb',
		keywords: [
			'通知', '推送', '提醒', '免打扰', '横幅', '权限', '测试通知', '后台',
			'notifications', 'alerts', 'push', 'dnd', 'do not disturb', 'banner', 'permission',
		],
	},
	{
		id: 'voice',
		category: 'experience',
		titleZh: '语音',
		titleEn: 'Voice',
		subZh: '播报音色、语速与系统听写',
		subEn: 'Voice playback, speed & system dictation',
		keywords: [
			'语音', '播报', '音色', '语速', '音调', '试听', '朗读', '听写', '识别', '麦克风',
			'助手模型', '搜索模型',
			'voice', 'speech', 'tts', 'asr', 'dictation', 'recognition', 'microphone',
			'speaker', 'speed', 'pitch', 'textreader',
		],
	},
	{
		id: 'providers',
		category: 'models_usage',
		titleZh: '服务商管理',
		titleEn: 'Providers',
		subZh: 'API 密钥、自定义端点与更新模型库',
		subEn: 'API keys, custom endpoints & catalog sync',
		keywords: [
			'服务商', '服务商管理', '供应商', '密钥', 'api', 'key', 'apikey', '端点', '自定义端点',
			'更新模型库', '刷新模型库', '模型库', '同步模型', 'openai', 'anthropic', 'gemini', 'deepseek',
			'providers', 'provider', 'endpoint', 'base url', 'refresh', 'catalog', 'sync', 'models',
		],
	},
	{
		id: 'models',
		category: 'models_usage',
		titleZh: '默认模型',
		titleEn: 'Default Models',
		subZh: '默认 / 轻量 / 深度角色模型与思考强度',
		subEn: 'Default, smol & slow role models & thinking effort',
		keywords: [
			'默认模型', '模型', '角色模型', '思考', '思考强度', '推理', '深度', '轻量', '极速',
			'default', 'smol', 'slow', 'model', 'models', 'role', 'roles', 'thinking', 'effort',
			'provider/id', 'reasoning', 'modelroles',
		],
	},
	{
		id: 'usage',
		category: 'models_usage',
		titleZh: '使用统计',
		titleEn: 'Usage & Quota',
		subZh: 'Token 消耗、缓存命中、费用与配额',
		subEn: 'Tokens, cache hit rate, cost & quotas',
		keywords: [
			'使用统计', '用量', '统计', '配额', '费用', '成本', '缓存', '缓存命中', '占比',
			'token', 'tokens', '7天', '30天', '全部',
			'usage', 'quota', 'quotas', 'stats', 'statistics', 'cost', 'cache', 'billing',
		],
	},
	{
		id: 'permissions',
		category: 'capabilities',
		titleZh: '权限与审批',
		titleEn: 'Permissions & Approvals',
		subZh: '审批模式与工具允许/拒绝规则',
		subEn: 'Approval mode and per-tool rules',
		keywords: [
			'权限', '审批', '自动', '完全权限', '规则', '工具', '允许', '拒绝', '询问', '审查',
			'permission', 'permissions', 'approval', 'approve', 'yolo', 'review', 'allow', 'deny', 'rules',
		],
	},
	{
		id: 'presets',
		category: 'capabilities',
		titleZh: '预设与记忆',
		titleEn: 'Presets & Memory',
		subZh: '默认 Agent 预设与记忆条目',
		subEn: 'Default agent preset and memory entries',
		keywords: [
			'预设', '记忆', '人格', '默认预设', '置顶记忆', '清空记忆', '长期记忆',
			'preset', 'presets', 'mode', 'agent', 'memory', 'facts', 'pin', 'forget',
		],
	},
	{
		id: 'extensions',
		category: 'capabilities',
		titleZh: '扩展与连接器',
		titleEn: 'Extensions & Connectors',
		subZh: '插件启停、连接器与 MCP 服务',
		subEn: 'Plugins, connectors, and MCP servers',
		keywords: [
			'扩展', '插件', '连接器', 'mcp', '只读', '探测', '服务', '技能',
			'extension', 'extensions', 'plugin', 'plugins', 'connector', 'connectors', 'probe', 'skills',
		],
	},
	{
		id: 'workbench',
		category: 'workspace',
		titleZh: '代码工作台',
		titleEn: 'Code Workbench',
		subZh: '本地 Linux 运行环境 (127.0.0.1)',
		subEn: 'Local Linux runtime (127.0.0.1)',
		keywords: [
			'代码', '工作台', '本地', 'linux', '回环', '127.0.0.1', '端口', '镜像',
			'容器', '启动命令', 'openeuler', 'alpine', 'uml', 'hishell', 'hvm', 'arm64', 'node',
			'workbench', 'code', 'local', 'loopback', 'port', 'rootfs', 'daemon', 'bootstrap',
		],
	},
	{
		id: 'computers',
		category: 'workspace',
		titleZh: '电脑与安全',
		titleEn: 'Computers & Security',
		subZh: '已保存电脑、多实例与生物认证',
		subEn: 'Saved computers, multi-instance & biometrics',
		keywords: [
			'电脑', '主机', '连接', '配对', '局域网', '多实例', '会话', '安全',
			'身份验证', '生物认证', '人脸', '指纹', '锁屏', '密码',
			'computers', 'hosts', 'connect', 'pair', 'lan', 'security', 'auth',
			'biometric', 'face', 'fingerprint', 'pin', 'lock',
		],
	},
	{
		id: 'sync',
		category: 'workspace',
		titleZh: '跨端加密同步',
		titleEn: 'Encrypted Sync',
		subZh: '独立口令同步供应商与默认配置',
		subEn: 'E2E encrypted provider & settings sync',
		keywords: [
			'同步', '加密', 'github', 'webdav', 'drive', '口令', '备份', '预览', '撤销', '多端',
			'sync', 'encrypted', 'passphrase', 'backup', 'preview', 'undo', 'private repo',
		],
	},
	{
		id: 'storage',
		category: 'system',
		titleZh: '存储与隐私',
		titleEn: 'Storage & Privacy',
		subZh: '本地数据、缓存与运行时镜像占用',
		subEn: 'Local data, cache & runtime image storage',
		keywords: [
			'存储', '隐私', '缓存', '清理', '清除', '清理缓存', '清除缓存', '网页数据', 'cookie', '空间', '占用', '重新计算',
			'storage', 'privacy', 'cache', 'clear', 'clean', 'footprint', 'data',
		],
	},
	{
		id: 'diagnostics',
		category: 'system',
		titleZh: '帮助与诊断',
		titleEn: 'Help & Diagnostics',
		subZh: '设备遥测摘要、复制诊断与使用指南',
		subEn: 'Device telemetry, copy diagnostics & guide',
		keywords: [
			'帮助', '诊断', '遥测', '复制', '设备', '型号', 'api', '窗口', '使用指南', '引导', '教程',
			'help', 'diagnostics', 'telemetry', 'copy', 'device', 'debug', 'guide', 'onboarding',
		],
	},
	{
		id: 'about',
		category: 'system',
		titleZh: '关于',
		titleEn: 'About',
		subZh: '版本信息、界面引擎与使用指南',
		subEn: 'Version info, UI engine & guide',
		keywords: [
			'关于', '版本', '更新', '引擎', '全场景', '使用指南', '引导', 'musepi',
			'about', 'version', 'arkui', 'engine', 'guide', 'onboarding',
		],
	},
];

/** Return settings entries belonging to a specific sidebar category. */
export function settingsEntriesForCategory(
	entries: SettingsSearchEntry[],
	category: SettingsCategoryId,
): SettingsSearchEntry[] {
	return entries.filter((item: SettingsSearchEntry): boolean => item.category === category);
}

/** Normalize a stored or user-entered search helper model identifier. */
export function normalizeSearchAgentModel(raw: string): string {
	const trimmed = raw.trim();
	if (trimmed === '') {
		return DEFAULT_SEARCH_AGENT_MODEL;
	}
	return trimmed.length > 80 ? trimmed.slice(0, 80) : trimmed;
}

/** Display label for the currently selected search helper model. */
export function formatSearchAgentModelLabel(model: string, isZh: boolean): string {
	const normalized = normalizeSearchAgentModel(model);
	for (const preset of SEARCH_AGENT_MODEL_PRESETS) {
		if (preset.id === normalized) {
			return isZh ? preset.labelZh : preset.labelEn;
		}
	}
	return normalized;
}

interface ScoredSettingsEntry {
	entry: SettingsSearchEntry;
	score: number;
	order: number;
}

/**
 * Filter and rank settings sections for a bilingual search query.
 * Empty queries return the full catalog in canonical categorized order.
 */
export function searchSettingsCatalog(query: string): SettingsSearchEntry[] {
	const trimmed = query.trim().toLowerCase();
	if (trimmed === '') {
		return SETTINGS_SEARCH_INDEX.slice();
	}
	const tokens = trimmed.split(/\s+/).filter((t: string): boolean => t.length > 0);
	const scored: ScoredSettingsEntry[] = [];

	for (let i = 0; i < SETTINGS_SEARCH_INDEX.length; i++) {
		const entry = SETTINGS_SEARCH_INDEX[i]!;
		const haystack = `${entry.titleZh} ${entry.titleEn} ${entry.subZh} ${entry.subEn} ${entry.keywords.join(' ')}`.toLowerCase();
		let matchedAll = true;
		let score = 0;
		for (const token of tokens) {
			const directHit = haystack.includes(token);
			const compoundHit = !directHit && token.length >= 2 &&
				entry.keywords.some((kw: string): boolean => kw.length >= 2 && token.includes(kw.toLowerCase()));
			if (!directHit && !compoundHit) {
				matchedAll = false;
				break;
			}
			const tZh = entry.titleZh.toLowerCase();
			const tEn = entry.titleEn.toLowerCase();
			if (tZh === token || tEn === token) {
				score += 100;
			} else if (tZh.includes(token) || tEn.includes(token)) {
				score += 50;
			} else if (entry.keywords.some((kw: string): boolean => kw.toLowerCase() === token)) {
				score += 35;
			} else if (directHit) {
				score += 15;
			} else {
				score += 10;
			}
		}
		if (matchedAll) {
			scored.push({ entry: entry, score: score, order: i });
		}
	}

	scored.sort((a: ScoredSettingsEntry, b: ScoredSettingsEntry): number => {
		if (b.score !== a.score) {
			return b.score - a.score;
		}
		return a.order - b.order;
	});
	return scored.map((item: ScoredSettingsEntry): SettingsSearchEntry => item.entry);
}

/**
 * Deterministically resolve common local setting commands typed into the
 * Settings Search bar so users get instant 1-tap execution even offline.
 */
export function matchLocalSettingIntent(query: string): LocalSettingIntent | null {
	const raw = query.trim();
	if (raw.length < 2) {
		return null;
	}
	const q = raw.toLowerCase();

	// Theme switching
	if (q.includes('深色') || q.includes('暗黑') || q.includes('夜间') || q.includes('dark mode') || q === 'dark') {
		return {
			id: 'theme_dark',
			action: 'pref',
			prefKey: 'theme',
			prefValue: 'dark',
			targetPage: 'appearance',
			titleZh: '切换深色模式',
			titleEn: 'Switch to Dark Mode',
			summaryZh: '立即应用深色外观与柔和过渡动画',
			summaryEn: 'Apply dark theme immediately with smooth transition',
		};
	}
	if (q.includes('浅色') || q.includes('亮色') || q.includes('日间') || q.includes('light mode') || q === 'light') {
		return {
			id: 'theme_light',
			action: 'pref',
			prefKey: 'theme',
			prefValue: 'light',
			targetPage: 'appearance',
			titleZh: '切换浅色模式',
			titleEn: 'Switch to Light Mode',
			summaryZh: '立即应用浅色外观与柔和过渡动画',
			summaryEn: 'Apply light theme immediately with smooth transition',
		};
	}
	if (q.includes('跟随系统主题') || q.includes('自动主题') || q.includes('system theme')) {
		return {
			id: 'theme_system',
			action: 'pref',
			prefKey: 'theme',
			prefValue: 'system',
			targetPage: 'appearance',
			titleZh: '主题跟随系统',
			titleEn: 'Follow System Theme',
			summaryZh: '自动同步 HarmonyOS 系统深浅色模式',
			summaryEn: 'Sync appearance automatically with HarmonyOS',
		};
	}

	// Accent presets
	if (q.includes('海洋') || q.includes('ocean')) {
		return {
			id: 'accent_ocean',
			action: 'pref',
			prefKey: 'accent',
			prefValue: 'ocean',
			targetPage: 'appearance',
			titleZh: '切换海洋蓝强调色',
			titleEn: 'Switch Accent to Ocean',
			summaryZh: '将界面高亮与消息气泡切换为海洋蓝',
			summaryEn: 'Apply Ocean blue accent across surfaces',
		};
	}
	if (q.includes('翡翠') || q.includes('jade')) {
		return {
			id: 'accent_jade',
			action: 'pref',
			prefKey: 'accent',
			prefValue: 'jade',
			targetPage: 'appearance',
			titleZh: '切换翡翠绿强调色',
			titleEn: 'Switch Accent to Jade',
			summaryZh: '将界面高亮与消息气泡切换为翡翠绿',
			summaryEn: 'Apply Jade green accent across surfaces',
		};
	}
	if (q.includes('品牌金') || q.includes('金色') || q.includes('brand accent') || q === 'gold') {
		return {
			id: 'accent_brand',
			action: 'pref',
			prefKey: 'accent',
			prefValue: 'brand',
			targetPage: 'appearance',
			titleZh: '切换品牌金强调色',
			titleEn: 'Switch Accent to Brand Gold',
			summaryZh: '将界面高亮切换为 MusePi 品牌金',
			summaryEn: 'Apply MusePi Brand Gold accent',
		};
	}

	// Language switching
	if (q.includes('英文') || q.includes('英语') || q.includes('english') || q === 'en-us' || q === 'en') {
		return {
			id: 'locale_en',
			action: 'pref',
			prefKey: 'locale',
			prefValue: 'en-US',
			targetPage: 'appearance',
			titleZh: '切换界面为英文 (English)',
			titleEn: 'Switch Language to English',
			summaryZh: '即时刷新应用语言为 English，无需重启',
			summaryEn: 'Switch app display language to English immediately',
		};
	}
	if (q.includes('中文') || q.includes('汉语') || q.includes('chinese') || q === 'zh-cn' || q === 'zh') {
		return {
			id: 'locale_zh',
			action: 'pref',
			prefKey: 'locale',
			prefValue: 'zh-CN',
			targetPage: 'appearance',
			titleZh: '切换界面为简体中文',
			titleEn: 'Switch Language to Simplified Chinese',
			summaryZh: '即时刷新应用语言为简体中文，无需重启',
			summaryEn: 'Switch app display language to Simplified Chinese immediately',
		};
	}

	// Font size
	if (q.includes('调大') || q.includes('大字') || q.includes('加大') || q.includes('放大') || q.includes('larger font') || q.includes('bigger')) {
		return {
			id: 'font_large',
			action: 'pref',
			prefKey: 'fontScale',
			prefValue: '17',
			targetPage: 'appearance',
			titleZh: '将界面字体调大 (17vp)',
			titleEn: 'Increase Text Size (17vp)',
			summaryZh: '立即切换为「大」号界面字号，提升阅读舒适度',
			summaryEn: 'Set text size to Large (17vp) immediately',
		};
	}
	if (q.includes('调小') || q.includes('小字') || q.includes('缩小') || q.includes('smaller font')) {
		return {
			id: 'font_small',
			action: 'pref',
			prefKey: 'fontScale',
			prefValue: '13',
			targetPage: 'appearance',
			titleZh: '将界面字体调小 (13vp)',
			titleEn: 'Decrease Text Size (13vp)',
			summaryZh: '立即切换为「小」号紧凑界面字号',
			summaryEn: 'Set text size to Small (13vp) immediately',
		};
	}
	if (q.includes('标准字') || q.includes('默认字') || q.includes('default font')) {
		return {
			id: 'font_default',
			action: 'pref',
			prefKey: 'fontScale',
			prefValue: '15',
			targetPage: 'appearance',
			titleZh: '恢复标准字号 (15vp)',
			titleEn: 'Reset Text Size to Default (15vp)',
			summaryZh: '将界面字号恢复为标准 15vp',
			summaryEn: 'Restore default 15vp text size',
		};
	}

	// Biometric / Auth
	if ((q.includes('关闭') || q.includes('取消') || q.includes('disable') || q.includes('off')) &&
		(q.includes('验证') || q.includes('认证') || q.includes('人脸') || q.includes('指纹') || q.includes('auth') || q.includes('biometric'))) {
		return {
			id: 'auth_off',
			action: 'pref',
			prefKey: 'requireAuth',
			prefValue: '0',
			targetPage: 'computers',
			titleZh: '关闭连接身份验证',
			titleEn: 'Disable Connection Authentication',
			summaryZh: '连接远程电脑前不再要求生物识别验证',
			summaryEn: 'Skip biometric verification before connecting',
		};
	}
	if (q.includes('身份验证') || q.includes('生物认证') || q.includes('开启验证') || q.includes('人脸') || q.includes('指纹') || q.includes('require auth') || q.includes('enable auth') || q.includes('biometric')) {
		return {
			id: 'auth_on',
			action: 'pref',
			prefKey: 'requireAuth',
			prefValue: '1',
			targetPage: 'computers',
			titleZh: '开启连接身份验证',
			titleEn: 'Enable Connection Authentication',
			summaryZh: '连接电脑前启用人脸、指纹或锁屏密码保护',
			summaryEn: 'Require Face, Fingerprint, or PIN before connecting',
		};
	}

	// Do Not Disturb
	if ((q.includes('关闭') || q.includes('disable') || q.includes('off')) && (q.includes('免打扰') || q.includes('dnd'))) {
		return {
			id: 'dnd_off',
			action: 'pref',
			prefKey: 'notifyDnd',
			prefValue: '0',
			targetPage: 'notifications',
			titleZh: '关闭通知免打扰',
			titleEn: 'Disable Do Not Disturb',
			summaryZh: '恢复后台会话完成横幅提醒',
			summaryEn: 'Restore banner alerts when background turns finish',
		};
	}
	if (q.includes('免打扰') || q.includes('dnd') || q.includes('do not disturb')) {
		return {
			id: 'dnd_on',
			action: 'pref',
			prefKey: 'notifyDnd',
			prefValue: '1',
			targetPage: 'notifications',
			titleZh: '开启通知免打扰',
			titleEn: 'Enable Do Not Disturb',
			summaryZh: '静默保留通知中心记录，不弹出打断横幅',
			summaryEn: 'Keep alerts silently in notification center',
		};
	}

	// Models & Usage navigation intents
	if (q.includes('更新模型库') || q.includes('刷新模型库') || q.includes('refresh model') || q.includes('sync catalog')) {
		return {
			id: 'refresh_model_catalog',
			action: 'navigate',
			prefKey: '',
			prefValue: '',
			targetPage: 'providers',
			titleZh: '前往更新模型库',
			titleEn: 'Refresh Model Catalog',
			summaryZh: '打开服务商管理并一键同步最新可用模型库',
			summaryEn: 'Open Providers to sync the latest available model catalog',
		};
	}
	if (q.includes('服务商') || q.includes('供应商') || q.includes('api key') || q.includes('api密钥') || q.includes('provider')) {
		return {
			id: 'open_providers',
			action: 'navigate',
			prefKey: '',
			prefValue: '',
			targetPage: 'providers',
			titleZh: '打开服务商管理',
			titleEn: 'Open Providers',
			summaryZh: '配置服务商 API 密钥、自定义端点或刷新模型库',
			summaryEn: 'Configure provider API keys, custom endpoints, or refresh catalog',
		};
	}
	if (q.includes('默认模型') || q.includes('角色模型') || q.includes('思考强度') || q.includes('default model') || q.includes('role model')) {
		return {
			id: 'open_default_models',
			action: 'navigate',
			prefKey: '',
			prefValue: '',
			targetPage: 'models',
			titleZh: '配置默认与角色模型',
			titleEn: 'Configure Default & Role Models',
			summaryZh: '设置 default / smol / slow 角色模型与思考强度',
			summaryEn: 'Set default, smol, and slow role models with thinking effort',
		};
	}
	if (q.includes('使用统计') || q.includes('用量') || q.includes('配额') || q.includes('token') || q.includes('usage') || q.includes('quota')) {
		return {
			id: 'open_usage_stats',
			action: 'navigate',
			prefKey: '',
			prefValue: '',
			targetPage: 'usage',
			titleZh: '查看使用统计与配额',
			titleEn: 'View Usage & Quota',
			summaryZh: '查看 Token 消耗、缓存命中率、估算费用与订阅配额',
			summaryEn: 'Inspect tokens, cache hit rate, estimated cost, and quotas',
		};
	}

	// Clear cache
	if (q.includes('清理缓存') || q.includes('清除缓存') || q.includes('清除数据') || q.includes('clear cache')) {
		return {
			id: 'clear_cache',
			action: 'clear_cache',
			prefKey: '',
			prefValue: '',
			targetPage: 'storage',
			titleZh: '前往清理本地缓存',
			titleEn: 'Clear Local Cache',
			summaryZh: '打开存储与隐私确认清理网页缓存与本地数据',
			summaryEn: 'Open Storage & Privacy confirmation to clear cache',
		};
	}

	// Replay guide / onboarding
	if (q.includes('引导') || q.includes('使用指南') || q.includes('教程') || q.includes('onboarding') || q.includes('guide')) {
		return {
			id: 'replay_onboarding',
			action: 'replay_onboarding',
			prefKey: '',
			prefValue: '',
			targetPage: 'about',
			titleZh: '打开使用指南',
			titleEn: 'Open How MusePi Works Guide',
			summaryZh: '重播 3 步跨端续写与工作台交互引导',
			summaryEn: 'Replay the 3-step MusePi interactive walkthrough',
		};
	}

	return null;
}

export type SettingsAgentKind = 'proposal' | 'answer' | 'navigate' | 'offline' | 'error';

export interface SettingsAgentProposal {
	key: string;
	value: string;
	reason: string;
}

export interface SettingsAgentResponse {
	kind: SettingsAgentKind;
	reply: string;
	proposals: SettingsAgentProposal[];
	section: string;
	model: string;
	errorCode: string;
}

export interface SettingsProposalOptionMeta {
	value: string;
	labelZh: string;
	labelEn: string;
}

export interface SettingsActionableMeta {
	key: string;
	titleZh: string;
	titleEn: string;
	targetPage: string;
	options: SettingsProposalOptionMeta[];
}

export interface SettingsCurrentSnapshot {
	theme: string;
	accent: string;
	locale: string;
	fontScale: string;
	requireAuth: string;
	notifyDnd: string;
}

export const ACTIONABLE_SETTINGS_META: SettingsActionableMeta[] = [
	{
		key: 'theme',
		titleZh: '外观主题',
		titleEn: 'Theme',
		targetPage: 'appearance',
		options: [
			{ value: 'light', labelZh: '浅色', labelEn: 'Light' },
			{ value: 'dark', labelZh: '深色', labelEn: 'Dark' },
			{ value: 'system', labelZh: '跟随系统', labelEn: 'System' },
		],
	},
	{
		key: 'accent',
		titleZh: '强调色',
		titleEn: 'Accent Color',
		targetPage: 'appearance',
		options: [
			{ value: 'theme', labelZh: '随主题', labelEn: 'Auto' },
			{ value: 'brand', labelZh: '品牌金', labelEn: 'Brand' },
			{ value: 'mono', labelZh: '单色', labelEn: 'Mono' },
			{ value: 'ocean', labelZh: '海洋蓝', labelEn: 'Ocean' },
			{ value: 'jade', labelZh: '翡翠绿', labelEn: 'Jade' },
		],
	},
	{
		key: 'locale',
		titleZh: '界面语言',
		titleEn: 'Language',
		targetPage: 'appearance',
		options: [
			{ value: 'zh-CN', labelZh: '简体中文', labelEn: '简体中文' },
			{ value: 'en-US', labelZh: 'English', labelEn: 'English' },
		],
	},
	{
		key: 'fontScale',
		titleZh: '界面字号',
		titleEn: 'Text Size',
		targetPage: 'appearance',
		options: [
			{ value: '13', labelZh: '13 小', labelEn: '13 S' },
			{ value: '14', labelZh: '14 较紧凑', labelEn: '14 SM' },
			{ value: '15', labelZh: '15 标准', labelEn: '15 M' },
			{ value: '16', labelZh: '16 舒适', labelEn: '16 ML' },
			{ value: '17', labelZh: '17 大', labelEn: '17 L' },
		],
	},
	{
		key: 'requireAuth',
		titleZh: '连接身份验证',
		titleEn: 'Connection Auth',
		targetPage: 'computers',
		options: [
			{ value: '1', labelZh: '开启', labelEn: 'On' },
			{ value: '0', labelZh: '关闭', labelEn: 'Off' },
		],
	},
	{
		key: 'notifyDnd',
		titleZh: '通知免打扰',
		titleEn: 'Do Not Disturb',
		targetPage: 'notifications',
		options: [
			{ value: '1', labelZh: '开启', labelEn: 'On' },
			{ value: '0', labelZh: '关闭', labelEn: 'Off' },
		],
	},
];

export function isValidSettingsSection(section: string): boolean {
	const target = section.trim();
	if (target === '') {
		return false;
	}
	for (const entry of SETTINGS_SEARCH_INDEX) {
		if (entry.id === target) {
			return true;
		}
	}
	return false;
}

export function getActionableSettingMeta(key: string): SettingsActionableMeta | null {
	for (const item of ACTIONABLE_SETTINGS_META) {
		if (item.key === key) {
			return item;
		}
	}
	return null;
}

export function validateProposalValue(key: string, value: string): string | null {
	const meta = getActionableSettingMeta(key);
	if (meta === null) {
		return null;
	}
	const trimmed = value.trim();
	const lower = trimmed.toLowerCase();
	if (key === 'requireAuth' || key === 'notifyDnd') {
		if (lower === '1' || lower === 'true' || lower === 'on') {
			return '1';
		}
		if (lower === '0' || lower === 'false' || lower === 'off') {
			return '0';
		}
		return null;
	}
	if (key === 'locale') {
		if (lower === 'zh-cn' || lower === 'zh' || lower === 'cn') {
			return 'zh-CN';
		}
		if (lower === 'en-us' || lower === 'en') {
			return 'en-US';
		}
		return null;
	}
	for (const opt of meta.options) {
		if (opt.value.toLowerCase() === lower) {
			return opt.value;
		}
	}
	return null;
}

export function formatSettingTitle(key: string, isZh: boolean): string {
	const meta = getActionableSettingMeta(key);
	if (meta === null) {
		return key;
	}
	return isZh ? meta.titleZh : meta.titleEn;
}

export function formatSettingOptionLabel(key: string, value: string, isZh: boolean): string {
	const meta = getActionableSettingMeta(key);
	if (meta === null) {
		return value;
	}
	const normalized = validateProposalValue(key, value) ?? value;
	for (const opt of meta.options) {
		if (opt.value === normalized) {
			return isZh ? opt.labelZh : opt.labelEn;
		}
	}
	return value;
}

/** Build the structured JSON instruction sent to the connected settings agent. */
export function buildSettingsAgentPrompt(
	query: string,
	current: SettingsCurrentSnapshot,
	isZh: boolean,
): string {
	const catalog: string[] = [
		`theme (current=${current.theme}): light | dark | system`,
		`accent (current=${current.accent}): theme | brand | mono | ocean | jade`,
		`locale (current=${current.locale}): zh-CN | en-US`,
		`fontScale (current=${current.fontScale}): 13 | 14 | 15 | 16 | 17`,
		`requireAuth (current=${current.requireAuth}): 1 | 0`,
		`notifyDnd (current=${current.notifyDnd}): 1 | 0`,
	];
	const sections = SETTINGS_SEARCH_INDEX.map((item: SettingsSearchEntry): string => item.id).join(', ');
	const langHint = isZh ? 'Reply concisely in Simplified Chinese.' : 'Reply concisely in English.';
	return [
		'You are the MusePi HarmonyOS Settings Assistant.',
		'Respond ONLY with a single JSON object (no prose or markdown fences):',
		'{"kind":"proposal"|"answer"|"navigate","reply":"...","proposals":[{"key":"...","value":"...","reason":"..."}],"section":""}',
		`Actionable settings:\n- ${catalog.join('\n- ')}`,
		`Navigable sections: ${sections}`,
		langHint,
		`User request: ${query.trim()}`,
	].join('\n');
}

function unwrapJsonStringIfNeeded(raw: string): string {
	const trimmed = raw.trim();
	if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
		try {
			const unwrapped = JSON.parse(trimmed) as string;
			if (typeof unwrapped === 'string') {
				return unwrapped.trim();
			}
		} catch (_e) {
			// keep original
		}
	}
	return trimmed;
}

function extractJsonObjectCandidate(text: string): string {
	const trimmed = text.trim();
	const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
	const body = fenceMatch !== null && fenceMatch[1] !== undefined ? fenceMatch[1].trim() : trimmed;
	const firstBrace = body.indexOf('{');
	const lastBrace = body.lastIndexOf('}');
	if (firstBrace >= 0 && lastBrace > firstBrace) {
		return body.slice(firstBrace, lastBrace + 1);
	}
	return '';
}

/**
 * Parse a structured response returned by `window.__musepiSettingsAgent`
 * (or ArkWeb `runJavaScript`) into a safe UI-ready `SettingsAgentResponse`.
 */
export function parseSettingsAgentResponse(raw: string, fallbackModel: string): SettingsAgentResponse {
	const defaultModel = normalizeSearchAgentModel(fallbackModel);
	const unwrapped = unwrapJsonStringIfNeeded(raw);
	if (unwrapped === '' || unwrapped === 'null' || unwrapped === 'undefined') {
		return {
			kind: 'error',
			reply: '',
			proposals: [],
			section: '',
			model: defaultModel,
			errorCode: 'empty_response',
		};
	}

	const jsonCandidate = extractJsonObjectCandidate(unwrapped);
	if (jsonCandidate !== '') {
		try {
			const parsed = JSON.parse(jsonCandidate) as Record<string, Object>;
			if (parsed !== null && typeof parsed === 'object') {
				const rawKind = typeof parsed.kind === 'string' ? parsed.kind.trim().toLowerCase() : '';
				const rawReply = typeof parsed.reply === 'string' ? parsed.reply.trim() : '';
				const rawSection = typeof parsed.section === 'string' ? parsed.section.trim() : '';
				const rawModel = typeof parsed.model === 'string' && parsed.model.trim() !== ''
					? normalizeSearchAgentModel(parsed.model)
					: defaultModel;
				const rawErrorCode = typeof parsed.errorCode === 'string' ? parsed.errorCode.trim() : '';

				if (rawKind === 'offline') {
					return {
						kind: 'offline',
						reply: rawReply,
						proposals: [],
						section: '',
						model: rawModel,
						errorCode: rawErrorCode !== '' ? rawErrorCode : 'offline',
					};
				}
				if (rawKind === 'error') {
					return {
						kind: 'error',
						reply: rawReply,
						proposals: [],
						section: '',
						model: rawModel,
						errorCode: rawErrorCode !== '' ? rawErrorCode : 'runtime_error',
					};
				}

				const validProposals: SettingsAgentProposal[] = [];
				const seenKeys: string[] = [];
				if (Array.isArray(parsed.proposals)) {
					const rawList = parsed.proposals as Array<Record<string, Object>>;
					for (const item of rawList) {
						if (item === null || typeof item !== 'object') {
							continue;
						}
						const pKey = typeof item.key === 'string' ? item.key.trim() : '';
						const pValRaw = typeof item.value === 'string'
							? item.value
							: (typeof item.value === 'number' || typeof item.value === 'boolean'
								? `${item.value}`
								: '');
						const pReason = typeof item.reason === 'string' ? item.reason.trim() : '';
						const validated = validateProposalValue(pKey, pValRaw);
						if (validated !== null && seenKeys.indexOf(pKey) < 0) {
							seenKeys.push(pKey);
							validProposals.push({
								key: pKey,
								value: validated,
								reason: pReason,
							});
						}
					}
				}

				if (validProposals.length > 0) {
					return {
						kind: 'proposal',
						reply: rawReply,
						proposals: validProposals,
						section: isValidSettingsSection(rawSection) ? rawSection : '',
						model: rawModel,
						errorCode: '',
					};
				}

				if (rawKind === 'navigate' && isValidSettingsSection(rawSection)) {
					return {
						kind: 'navigate',
						reply: rawReply,
						proposals: [],
						section: rawSection,
						model: rawModel,
						errorCode: '',
					};
				}

				if (rawReply !== '') {
					return {
						kind: 'answer',
						reply: rawReply,
						proposals: [],
						section: isValidSettingsSection(rawSection) ? rawSection : '',
						model: rawModel,
						errorCode: '',
					};
				}

				if (isValidSettingsSection(rawSection)) {
					return {
						kind: 'navigate',
						reply: '',
						proposals: [],
						section: rawSection,
						model: rawModel,
						errorCode: '',
					};
				}
			}
		} catch (_e) {
			// Fall through to plain-text answer degradation.
		}
	}

	return {
		kind: 'answer',
		reply: unwrapped,
		proposals: [],
		section: '',
		model: defaultModel,
		errorCode: '',
	};
}
