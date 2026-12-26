/**
 * Shared starter-prompt list for plugin detail dialogs (`PluginDetailDialog`,
 * `PluginPackageDialog`, `MarketplaceDetailDialog`), reusing the connector
 * examples styling and clipboard/composer hand-off contract.
 */

import { t } from "@musepi/client-core";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { copyToClipboard } from "@musepi/client-core/src/lib/electron";
import { Copy, CornerDownLeft } from "lucide-react";
import type { ReactNode } from "react";

export function SuggestedPromptsList({
	prompts,
	onApplyPrompt,
	onApplied,
}: {
	prompts: readonly string[] | undefined;
	onApplyPrompt?: (text: string) => void;
	onApplied?: () => void;
}): ReactNode {
	if (!prompts || prompts.length === 0) return null;

	const handleCopy = (prompt: string): void => {
		void copyToClipboard(prompt).then(copied => {
			if (copied) {
				pushActionToast({ kind: "success", message: t("settings.copied"), dedupeKey: "plugin:prompt" });
			}
		});
	};

	return (
		<div className="gui-ext-detail-section">
			<div className="gui-ext-detail-label">{t("tools.pluginSuggestedPrompts")}</div>
			<ul className="gui-connector-examples">
				{prompts.map(prompt => (
					<li key={prompt} className="gui-connector-example">
						<span className="gui-connector-example-text">{prompt}</span>
						<span className="gui-connector-example-actions">
							{onApplyPrompt && (
								<button
									type="button"
									className="gui-connector-example-action"
									title={t("settings.connectorsUseExample")}
									aria-label={t("settings.connectorsUseExample")}
									onClick={() => {
										onApplyPrompt(prompt);
										onApplied?.();
									}}
								>
									<CornerDownLeft size={13} />
								</button>
							)}
							<button
								type="button"
								className="gui-connector-example-action"
								title={t("settings.connectorsCopyExample")}
								aria-label={t("settings.connectorsCopyExample")}
								onClick={() => handleCopy(prompt)}
							>
								<Copy size={13} />
							</button>
						</span>
					</li>
				))}
			</ul>
		</div>
	);
}
