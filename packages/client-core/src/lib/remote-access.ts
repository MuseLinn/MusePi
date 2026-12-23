export function channelStateText(
	state: string,
	detail: string | undefined,
): "connected" | "connecting" | "waiting" | "detail" | "off" {
	if (state === "connected") return "connected";
	if (state === "connecting") return "connecting";
	if (state === "waiting_scan") return "waiting";
	return detail ? "detail" : "off";
}

const CHANNEL_DETAIL_KEYS = {
	"scanned — confirm on the phone": "settings.channelDetailScanned",
	"scan the QR with WeChat": "settings.channelDetailScanQr",
	"enter the PIN shown on the phone": "settings.channelDetailEnterPin",
	"QR expired — fetching a new one": "settings.channelDetailQrExpired",
	"PIN blocked — fetching a new QR": "settings.channelDetailPinBlocked",
	"fetching QR code…": "settings.channelDetailFetchingQr",
	"session expired — fetching QR code…": "settings.channelDetailSessionExpired",
	"connecting…": "settings.connecting",
	"reconnecting…": "settings.channelDetailReconnecting",
	connected: "settings.connected",
} as const;

export type ChannelDetailKey = (typeof CHANNEL_DETAIL_KEYS)[keyof typeof CHANNEL_DETAIL_KEYS];

/** Resolve a known English adapter detail string to a strongly-typed locale key. */
export function channelDetailKey(detail: string | undefined): ChannelDetailKey | undefined {
	if (!detail) return undefined;
	return CHANNEL_DETAIL_KEYS[detail.trim() as keyof typeof CHANNEL_DETAIL_KEYS];
}

/** Minimal Feishu / Lark permission scope JSON users can paste in one click. */
export const FEISHU_PERMISSIONS_JSON = JSON.stringify(
	{
		scopes: {
			tenant: [
				"im:message",
				"im:message:send_as_bot",
				"im:message.p2p_msg:readonly",
				"im:message.group_at_msg:readonly",
				"im:resource",
			],
		},
	},
	null,
	2,
);

/** Truncate long platform sender IDs for narrow sidebars while keeping full ID in title. */
export function shortSenderId(raw: string): string {
	const s = raw.trim();
	if (s.length <= 20) return s;
	return `${s.slice(0, 10)}…${s.slice(-6)}`;
}
