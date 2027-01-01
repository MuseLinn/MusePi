import type { AnnouncementKey } from "../zh-CN/announcement.js";

export const announcement = {
	"announcement.announcementUpdatedtoversionwithversion": "MusePi updated to v{version}",
	"announcement.announcementMorefixeswithcount": "{count} more fixes and improvements in this release",
	"announcement.announcementOlderreleases": "Older releases",
	"announcement.announcementChangeswithcount": "{count} changes",
	"announcement.announcementViewfullchangelog": "View full changelog",
	"announcement.scopeCurrent": "This app",
	"announcement.scopeAll": "All platforms",
	"announcement.otherSurfaceCount": "{count} more changes on other platforms",
	"announcement.noChangesForSurface":
		'No changes specific to this platform in this release. Switch to "All platforms" to view updates on other devices.',
} as const satisfies Record<AnnouncementKey, string>;
