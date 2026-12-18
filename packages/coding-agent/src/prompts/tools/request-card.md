Ask the user to save a payment card for checkout, without ever seeing its number or security code.

Use this when a task needs to pay on a site and the vault has no usable card yet. The tool takes a NAME and a one-line PURPOSE, plus an optional `billing` contact name.

- A card appears in the conversation with a small form: card number, expiry month and year, optional security code (CVC), optional name on the card, and a billing contact picked from the saved contacts. The user fills it; you never see any of it.
- If a card with that NAME is already saved, readable and allowed in this workspace and for the bot you act for, the tool returns immediately without a card. A readable card blocked only by workspace scope or the bot grant opens an "allow" card instead.
- A saved card is only ever typed into a checkout page by `fill_card`; it never becomes an environment variable or a file. `list_secrets` shows only brand, last four digits, expiry and holder — never the number or CVC.
- Each `fill_card` asks the person to confirm that one use (origin, card summary, fields). There is no "always allow".
- Never ask the user to type a card number or security code into chat. If the user declines, stop and report the blocker.

NAMES use A-Z, 0-9 and _ and start with a letter, e.g. VISA_PERSONAL.
