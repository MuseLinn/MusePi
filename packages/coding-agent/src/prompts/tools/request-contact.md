Ask the user to save a contact / address for filling web forms, without the stored values ever reaching you.

Use this when a form needs a name, address, phone or email the vault does not already hold. The tool takes a NAME and a one-line PURPOSE.

- A card appears with nine optional fields: name, address line 1, address line 2, city, region/state, postal code, country, phone and email. At least one is required. The user fills it; you never see the values.
- A contact is treated as private data: `list_secrets` shows only whether it has a name, address, phone or email — never the values. Use `fill_contact` to type them into a page; each use asks the person to confirm first.
- If a contact with that NAME is already saved, readable and allowed here and for the bot you act for, the tool returns immediately. A readable contact blocked only by scope or the bot grant opens an "allow" card instead.
- A card may reference a saved contact by name as its billing contact; `fill_card` uses that contact's postal code and refuses if the contact is missing or has no postal code.
- Never ask the user to type these details into chat. If the user declines, continue without that step or report the blocker.

NAMES use A-Z, 0-9 and _ and start with a letter, e.g. HOME_ADDRESS.
