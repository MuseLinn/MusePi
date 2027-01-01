/** 新功能面板窄域 — what's-new 结构化亮点卡（AnnouncementOverlay）的固定文案。
 *  changelog 内容本身来自 daemon 的 markdown 载荷，不在此列；
 *  「知道了」等沿用 settings 域既有 key。 */
export const announcement = {
	"announcement.announcementUpdatedtoversionwithversion": "MusePi 更新到 v{version}",
	"announcement.announcementMorefixeswithcount": "本次还有 {count} 项修复与改进",
	"announcement.announcementOlderreleases": "更多版本",
	"announcement.announcementChangeswithcount": "{count} 项变更",
	"announcement.announcementViewfullchangelog": "查看完整日志",
	"announcement.scopeCurrent": "当前端",
	"announcement.scopeAll": "全部端",
	"announcement.otherSurfaceCount": "其他端另有 {count} 项变更",
	"announcement.noChangesForSurface": "本版本暂无当前端专属变更，可切换「全部端」查看其他平台更新。",
} as const;

export type AnnouncementKey = keyof typeof announcement;
