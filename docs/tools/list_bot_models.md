---
title: list_bot_models
status: living
summary: List the models a bot can run on, as `provider/id` references for `create_bot` and `update_bot`.
scope:
  - packages/coding-agent/src/tools/bot-team.ts
---

# list_bot_models

> List the models a bot can run on, as `provider/id` references for `create_bot` and `update_bot`.

## Source

- Model-facing prompt: `packages/coding-agent/src/prompts/tools/list-bot-models.md`

## Behavior

List the models a bot can run on, as `provider/id` references for `create_bot` and `update_bot`.

Each row carries the reference to pass as `model`, its display name, provider label, and the `efforts` (thinking levels) it serves — append `:level` to the reference to pin one, e.g. `provider/id:high`. An empty `efforts` list means the model takes no level suffix. Leave `model` unset instead of guessing when the person has not named one: the bot then follows the app default.
