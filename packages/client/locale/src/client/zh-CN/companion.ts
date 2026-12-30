export const companion = {
	// ── Builtin pet preset names/descriptions (English source = key) ──
	"companion.boxcat": "纸箱猫",
	"companion.capy": "卡皮巴拉",
	"companion.jiyi": "吉伊",
	"companion.hachiware": "小八",
	"companion.usagi": "乌萨奇",
	"companion.doraemon": "哆啦A梦",
	"companion.feixue": "绯雪",
	"companion.petRefresh": "刷新列表",
	"companion.petMarket": "Petdex 市场",
	"companion.petMarketSearchPlaceholder": "搜索宠物（名字、动漫、风格）…",
	"companion.petMarketInstall": "安装",
	"companion.petInstalled": "已安装",
	"companion.petMarketSearching": "搜索中…",
	"companion.petMarketEmpty": "没有找到匹配的宠物",
	"companion.petMarketError": "Petdex 搜索失败：{reason}",
	"companion.preview": "试听",
	"A tiny cat tucked inside a cardboard box for cozy coding sessions.": "蜷在纸箱里的小猫，适合悠闲的编码时光。",
	"An original emotionally stable capybara with a tiny orange on its head.": "情绪稳定的原创水豚，头顶一颗小橘子。",
	"A round white chibi bear with dark chocolate outlines, pink cheeks, tiny limbs, curled ears, and a small pink bear pouch.":
		"一只圆滚滚的白色 Q 版小熊，深巧克力色描边，粉脸颊，小短手小短脚，卷曲的耳朵，还有一个小粉熊斜挎包。",
	"A tiny Hachiware-inspired desktop pet with white and blue cat markings, bright eyes, and cheerful expressions.":
		"一只小小的八割风格桌宠，白蓝相间的猫咪花纹，眼睛明亮，表情欢快。",
	"A tiny cream rabbit companion based on the provided Usagi reference.": "奶油色的小兔子伙伴。",
	"Han Li": "韩立御剑飞行",
	"A calm, cautious Q-version of Han Li in a dark-cyan Daoist robe, quietly riding his sword.":
		"神情沉静的 Q 版韩立，身着深青色道袍，静静御剑而立。",
	"A compact blue robot-cat pet inspired by Doraemon.": "蓝色机器猫小伙伴。",
	"Noir Webling": "Noir Webling",
	"A tiny monochrome spider detective in a fedora and trench coat.": "戴着软呢帽和风衣的单色蜘蛛侦探。",
	"A white-haired, red-eyed character from Wuthering Waves, made into a pixel desktop pet.":
		"《鸣潮》里那位白发红瞳的角色，做成了像素桌宠。",
	"pet market error": "Petdex 搜索失败：{reason}",
	"first message, prompt enhanced": "发送首条消息、提示词优化完成",
	"session switch": "切换会话",
	"stop current turn": "停止当前任务",
	"tool result arrived": "工具执行结果返回",
	"companion.composerPetHover": "点一下打招呼",
	"companion.composerPetPoke": "嘿！",
} as const;

/** Key union for the companion (桌宠/伙伴) domain (source of truth). */
export type CompanionKey = keyof typeof companion;
