import type { MarketplaceKey } from "../zh-CN/marketplace.js";

export const marketplace = {
	"marketplace.versions": "Versions",
	"marketplace.versionCurrent": "Current",
	"marketplace.versionDowngradeBlocked": "The installed version is newer — downgrades are not supported",
	"marketplace.upgradeToVersion": "Upgrade to v{version}",
	"marketplace.replaceConfirm":
		"{name} now reads from “{source}”, a different source than the installed copy. Reinstall v{version} from there?",
	"marketplace.collections": "Collections",
	"marketplace.collectionsHint":
		"Sets of plugins that only make sense together — install the set, get the whole workflow.",
	"marketplace.collectionEyebrow": "Collection",
	"marketplace.collectionMembers": "{count} plugins",
	"marketplace.collectionInstalled": "{count}/{total} installed",
	"marketplace.collectionInstallAll": "Install all",
	"marketplace.collectionInstalling": "Installing…",
	"marketplace.collectionOpen": "Open collection",
	"marketplace.collectionMemberMissing": "Not in any source",
	"marketplace.featured": "Featured",
	"marketplace.detailLoading": "Loading details…",
} as const satisfies Record<MarketplaceKey, string>;
