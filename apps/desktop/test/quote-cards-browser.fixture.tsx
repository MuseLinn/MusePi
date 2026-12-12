import { composeDisplayContextPrompt, type DisplayContext } from "@musepi/client-core/src/messages/display-context";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { QuoteCards } from "@musepi/client-ui-composer/src/composer/quote-cards";

function Fixture() {
	const [contexts, setContexts] = useState<DisplayContext[]>([
		{
			kind: "browser-annotation",
			pageUrl: "https://example.com",
			prompt: "Page: https://example.com\nElement 1: button\nComment: old comment",
		},
		{ kind: "chat-quote", quote: "quoted answer", comment: "toolbar comment" },
	]);
	return (
		<>
			<QuoteCards
				contexts={contexts}
				onRemove={index => setContexts(current => current.filter((_, candidate) => candidate !== index))}
				onChange={(index, context) =>
					setContexts(current =>
						current.map((candidate, candidateIndex) => (candidateIndex === index ? context : candidate)),
					)
				}
			/>
			<pre data-testid="prompt">{composeDisplayContextPrompt(contexts, "")}</pre>
		</>
	);
}

const root = document.getElementById("root");
if (!root) throw new Error("QuoteCards fixture root is missing");
createRoot(root).render(<Fixture />);
