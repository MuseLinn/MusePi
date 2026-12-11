/**
 * Marketplace domain — 插件详情页的版本选择与跨仓重装确认。
 * 升级/全部升级/升级确认等既有键仍在 peer 域（多处在用，语义未变），
 * 此处只收本次新增文案。
 */
export const marketplace = {
	"marketplace.versions": "可用版本",
	"marketplace.versionCurrent": "当前",
	"marketplace.versionDowngradeBlocked": "已装版本更新，不支持降级",
	"marketplace.upgradeToVersion": "升级到 v{version}",
	"marketplace.replaceConfirm":
		"{name} 现在改为从 “{source}” 读取，与已装副本不是同一来源。要从那里重新安装 v{version} 吗？",
	"marketplace.collections": "合集",
	"marketplace.collectionsHint": "一组放在一起才成立的插件：装齐了才是那条完整的工作流。",
	"marketplace.collectionEyebrow": "合集",
	"marketplace.collectionMembers": "{count} 个插件",
	"marketplace.collectionInstalled": "已装 {count}/{total}",
	"marketplace.collectionInstallAll": "全部安装",
	"marketplace.collectionInstalling": "正在安装…",
	"marketplace.collectionOpen": "查看合集",
	"marketplace.collectionMemberMissing": "未收录",
	"marketplace.featured": "精选",
	"marketplace.detailLoading": "正在加载详情…",
} as const;

/** Key union for the marketplace domain (source of truth). */
export type MarketplaceKey = keyof typeof marketplace;
