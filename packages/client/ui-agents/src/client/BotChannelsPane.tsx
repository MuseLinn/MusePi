import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { ImChannelsManager } from "@musepi/client-ui-connection/src/client/ImChannelsManager";
import type { ReactNode } from "react";

/**
 * Per-bot IM channel binding surface inside BotManagePane.
 *
 * Delegates directly to the shared master-detail `ImChannelsManager` with
 * `fixedBotId` locked to the active bot role so every channel configured or
 * scanned here routes inbound messages directly to this bot.
 */
export function BotChannelsPane({
	rpc,
	botId,
	botName,
}: {
	rpc: RpcClient;
	botId: string;
	botName: string;
}): ReactNode {
	return (
		<div className="flex flex-col gap-3 px-1 py-1" data-bot-channels-pane="">
			<p className="text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
				{t("agents.botChannelsDesc", { name: botName })}
			</p>
			<ImChannelsManager rpc={rpc} fixedBotId={botId} fixedBotName={botName} />
		</div>
	);
}
