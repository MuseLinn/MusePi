# Feishu CLI

Contributes the `feishu-cli` usage guide for working with Feishu through the managed `lark-cli` connector account.

## Key Capabilities

- **Registered Skill** (`feishu-cli`): instructs sessions to run the connector-managed `lark-cli` binary by absolute path and use built-in domain guides (`lark-cli skills read <name>` for docs, wiki, drive, base, sheets, slides, IM, mail, calendar, meeting, task, and approval).
- **No Side Effects on Mount**: loading this plugin never installs software or initiates sign-in automatically.

## Usage

This plugin has no plugin-specific configuration fields. Prepare, link an app, and sign in on the Connectors page (`feishu-cli` row).
