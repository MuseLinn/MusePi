/**
 * Shared starter-prompt card for plugin detail dialogs (`PluginDetailDialog`,
 * `PluginPackageDialog`, `MarketplaceDetailDialog`). Reuses the connector
 * action selector contract (`.gui-connector-example-action`) with editorial
 * inset-card polish.
 */

import { t } from "@musepi/client-core";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { copyToClipboard } from "@musepi/client-core/src/lib/electron";
import { Copy, CornerDownLeft, Sparkles } from "lucide-react";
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
		<section className="gui-plugin-prompts-card" aria-label={t("tools.pluginSuggestedPrompts")}>
			<ul className="gui-plugin-prompts-list">
				{prompts.map(prompt => (
					<li key={prompt} className="gui-plugin-prompt-row">
						<Sparkles size={13} className="gui-plugin-prompt-icon" aria-hidden="true" />
						<span className="gui-plugin-prompt-text">{prompt}</span>
						<span className="gui-plugin-prompt-actions">
							{onApplyPrompt && (
								<button
									type="button"
									className="gui-connector-example-action gui-plugin-prompt-action"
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
								className="gui-connector-example-action gui-plugin-prompt-action"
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
		</section>
	);
}
